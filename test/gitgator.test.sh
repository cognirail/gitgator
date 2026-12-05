#!/bin/bash
# =============================================================================
# gitgator.test.sh —— 同一用户、不用 sudo 的网关实测：GitHub 用本地裸仓代替，私有判定用假 curl。
#   覆盖：转推、可见性门（公开拦关键字 / 私有豁免 / 密钥全拦）、绕过客户端 hook（send-pack）、身份、
#   部件缺失、原子性、缓存落后、workflow 文件、fork 豁免、registry 白名单、config 严格解析、refuse_remote_hosts、
#   update / activate 的哈希门，remove --all 回退，以及本机执行链校验（真实系统路径）。
#   不覆盖：真实 GitHub HTTPS 转推、PAT、sudoers、建用户、撤权（install 1 / 3 实跑）。
# 用法   bash test/gitgator.test.sh
# =============================================================================
set -u
here="$(cd "$(dirname "$0")" && pwd -P)"
cli="${here}/../bin/gitgator"
GIT=/Library/Developer/CommandLineTools/usr/bin/git
T="$(mktemp -d "${TMPDIR:-/tmp}/gg-test.XXXXXX")" || { echo "建临时目录失败" >&2; exit 1; }
T="$(cd "${T}" && pwd -P)" || exit 1
export GITGATOR_TEST_ROOT="${T}" TMPDIR="${T}/tmp"
mkdir -p "${TMPDIR}" "${T}/github" "${T}/config"
ME='alice <alice@users.noreply.github.com>'
cat > "${T}/config/config" << EOF
# 测试配置
owners = alice acme-org beta-org
login = alice
identity = ${ME}
refuse_remote_hosts = code.example.com
EOF
printf '# 测试关键字\nsecretcorp\nword:widg\n' > "${T}/config/keywords"
printf '# 测试放行清单\n' > "${T}/config/allow"
pass=0 fail=0
ok() { pass=$((pass + 1)); echo "PASS: $1"; }
ko() { fail=$((fail + 1)); echo "FAIL: $1"; }
expect() { local name="$1"; shift; if "$@"; then ok "${name}"; else ko "${name}"; fi; }

# 假 curl：仓名含 canary 但不带 -public 的、或 priv- 开头的，匿名访问 404（私有）
cat > "${T}/fake-curl" << 'EOF'
#!/bin/bash
url="${@: -1}"
case "${url}" in *-public) printf 200 ;; */gitgator-canary|*/priv-*) printf 404 ;; *) printf 200 ;; esac
EOF
chmod +x "${T}/fake-curl"
send() { # send <客户端> <refspec…>：等价于 --no-verify 的推送
  local d="$1"; shift
  "${GIT}" -C "${d}" send-pack --receive-pack="${T}/libexec/gitgator-serve receive" \
    "$("${GIT}" -C "${d}" config --get remote.origin.url | sed 's#^file://##')" "$@"
}
up() { "${GIT}" --git-dir="${T}/github/$1.git" rev-parse --verify -q "$2"; }
gw() { "${GIT}" --git-dir="${T}/home/repos/$1.git" rev-parse --verify -q "$2"; }
commit() { # commit <目录> <文件> <内容> [作者]
  printf '%s\n' "$3" > "$1/$2"
  "${GIT}" -C "$1" add -A
  if [[ -n ${4:-} ]]; then
    a="${4#*<}"; GIT_COMMITTER_NAME="${4% <*}" GIT_COMMITTER_EMAIL="${a%>}" "${GIT}" -C "$1" commit --quiet --author="$4" -m "$2"
  else
    "${GIT}" -C "$1" commit --quiet -m "$2"
  fi
}
client() { # client <slug> → 接入网关的新客户端
  local d="${T}/c-${1//\//-}-${RANDOM}"
  [[ -d ${T}/github/$1.git ]] || "${GIT}" init --quiet --bare "${T}/github/$1.git"
  "${GIT}" -c init.defaultBranch=main init --quiet "${d}"
  "${GIT}" -C "${d}" remote add origin "git@github.com:$1.git"
  "${cli}" add "${d}" 2> /dev/null || return 1
  echo "${d}"
}

echo "== 阶段 1（测试模式：部署 libexec、建 canary、每个所有者真实转推、可见性门 / workflow 门）"
if "${cli}" install 1 2> "${T}/install.log"; then ok "install 1"; else ko "install 1"; sed 's/^/    /' "${T}/install.log"; fi
for o in alice acme-org beta-org; do
  expect "canary ${o} 转推到上游" grep -q 'gitgator probe README.md' <("${GIT}" --git-dir="${T}/github/${o}/gitgator-canary.git" cat-file --batch-all-objects --batch)
done
expect "workflow 文件到了公开上游" grep -rq 'gitgator probe .github/workflows/probe.yml' <("${GIT}" --git-dir="${T}/github/alice/gitgator-canary-public.git" cat-file --batch-all-objects --batch)
expect "check ok" "${cli}" check
expect "probe 推完删掉一次性分支" test -z "$("${GIT}" --git-dir="${T}/github/alice/gitgator-canary.git" for-each-ref 'refs/heads/gg-probe-*')"

echo "== 公开仓：关键字与密钥、身份、白名单"
kw=secretcorp
c="$(client alice/pub-repo)" || ko "add pub-repo"
commit "${c}" a.txt hello
expect "干净提交转推" send "${c}" HEAD:refs/heads/main
expect "上游与网关同为该提交" test "$(up alice/pub-repo main)" = "$("${GIT}" -C "${c}" rev-parse HEAD)" -a "$(gw alice/pub-repo main)" = "$("${GIT}" -C "${c}" rev-parse HEAD)"
before="$(up alice/pub-repo main)"
commit "${c}" kw.txt "${kw}"
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "公开仓关键字被放行" || { grep -q 'kw:' <<< "${out}" && ok "公开仓关键字被网关拒（客户端未跑 hook）" || ko "拒因不对：${out}"; }
expect "被拒后上游与网关都没动" test "$(up alice/pub-repo main)" = "${before}" -a "$(gw alice/pub-repo main)" = "${before}"
"${GIT}" -C "${c}" reset --quiet --hard HEAD~1
commit "${c}" kw2.txt "${kw} # push-scan:allow"
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "服务端认了行内 push-scan:allow" || { grep -q 'kw:' <<< "${out}" && ok "服务端不认行内 push-scan:allow" || ko "行内标记拒因不对：${out}"; }
"${GIT}" -C "${c}" reset --quiet --hard HEAD~1
commit "${c}" b.txt bad "mallory <mallory@example.com>"
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "错误身份被放行" || { grep -q 'author / committer' <<< "${out}" && ok "错误身份被拒并给修正命令" || ko "拒因不对：${out}"; }
"${GIT}" -C "${c}" reset --quiet --hard HEAD~1
out="$("${GIT}" -C "${c}" send-pack --receive-pack="${T}/libexec/gitgator-serve receive" "${T}/home/repos/../repos/alice/pub-repo.git" HEAD:refs/heads/x 2>&1)" &&
  ko "非规范路径被接受" || { grep -q '未接入网关' <<< "${out}" && ok "registry 只认精确路径" || ko "非规范路径拒因不对：${out}"; }

echo "== 私有仓：关键字豁免、密钥照拦"
p="$(client beta-org/priv-repo)" || ko "add priv-repo"
commit "${p}" kw.txt "${kw}"
expect "私有仓关键字放行" send "${p}" HEAD:refs/heads/main
commit "${p}" key.txt "AKIA$(printf 'Q%.0s' {1..16})"
out="$(send "${p}" HEAD:refs/heads/main 2>&1)" && ko "私有仓密钥被放行" || { grep -q 'secret:aws' <<< "${out}" && ok "私有仓密钥被拒" || ko "密钥拒因不对：${out}"; }
"${GIT}" -C "${p}" reset --quiet --hard HEAD~1

echo "== 网关缓存落后于 GitHub"
o="${T}/other"
"${GIT}" clone --quiet "${T}/github/alice/pub-repo.git" "${o}"
"${GIT}" -C "${o}" config user.name alice && "${GIT}" -C "${o}" config user.email alice@users.noreply.github.com
commit "${o}" other.txt "${kw}" && "${GIT}" -C "${o}" send-pack --quiet "${T}/github/alice/pub-repo.git" HEAD:refs/heads/main # 模拟网页直改 GitHub，不经客户端 hook
commit "${c}" mine.txt y
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "落后时被放行" || { grep -q 'git pull --rebase' <<< "${out}" && ok "推送不刷新缓存，按快照拒并提示 pull" || ko "拒因不对：${out}"; }
"${GIT}" -C "${c}" fetch --quiet origin && "${GIT}" -C "${c}" rebase --quiet origin/main
expect "fetch + rebase 后可推（GitHub 已有的关键字提交按快照排除，不重扫）" send "${c}" HEAD:refs/heads/main
expect "GitHub 上是 rebase 后的提交" test "$(up alice/pub-repo main)" = "$("${GIT}" -C "${c}" rev-parse HEAD)"

echo "== 原子：GitHub 拒其中一个 ref，两个都不更新"
cat > "${T}/github/alice/pub-repo.git/hooks/pre-receive" << 'EOF'
#!/bin/bash
grep -q ' refs/heads/protected$' && { echo "protected branch" >&2; exit 1; }
exit 0
EOF
chmod +x "${T}/github/alice/pub-repo.git/hooks/pre-receive"
before="$(up alice/pub-repo main)"
commit "${c}" atomic.txt z
send "${c}" HEAD:refs/heads/main HEAD:refs/heads/protected > /dev/null 2>&1 && ko "被拒仍成功" || ok "整次推送失败"
expect "main 未更新（上游）" test "$(up alice/pub-repo main)" = "${before}"
expect "main 未更新（网关）" test "$(gw alice/pub-repo main)" = "${before}"
rm -f "${T}/github/alice/pub-repo.git/hooks/pre-receive"

echo "== fork：上游已有提交豁免身份，本人新提交照校验"
fu="${T}/github/upstreamorg/proj.git"
"${GIT}" init --quiet --bare "${fu}"
s="${T}/seed"
"${GIT}" -c init.defaultBranch=main init --quiet "${s}"
commit "${s}" up.txt upstream "Someone Else <else@example.com>"
"${GIT}" -C "${s}" push --quiet "${fu}" HEAD:main
"${GIT}" init --quiet --bare "${T}/github/alice/proj.git"
f="${T}/c-fork"
"${GIT}" -c init.defaultBranch=main init --quiet "${f}"
"${GIT}" -C "${f}" remote add origin git@github.com:alice/proj.git
"${GIT}" -C "${f}" remote add upstream https://github.com/upstreamorg/proj.git
"${cli}" add "${f}" 2> /dev/null && ok "fork 仓接入" || ko "fork 仓接入"
expect "registry 记了 fork 上游" grep -q "alice/proj file://${T}/github/upstreamorg/proj.git" "${T}/libexec/policy/registry"
"${GIT}" -C "${f}" fetch --quiet "${fu}" main && "${GIT}" -C "${f}" reset --quiet --hard FETCH_HEAD
commit "${f}" mine.txt mine
expect "fork：上游提交 + 本人提交放行" send "${f}" HEAD:refs/heads/main
commit "${f}" bad.txt bad "Someone Else <else@example.com>"
send "${f}" HEAD:refs/heads/main > /dev/null 2>&1 && ko "fork：本人名下的他人身份新提交被放行" || ok "fork：不在上游的他人身份提交被拒"

echo "== 部件缺失即拒"
for part in policy/keywords policy/identity hooks/pre-receive push-scan.pl; do
  mv "${T}/libexec/${part}" "${T}/libexec/${part}.bak"
  out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "缺 ${part} 仍放行" || { grep -q "网关部件缺失：${part}" <<< "${out}" && ok "缺 ${part} 拒收" || ko "缺 ${part} 拒因不对：${out}"; }
  mv "${T}/libexec/${part}.bak" "${T}/libexec/${part}"
done
"${GIT}" --git-dir="${T}/home/repos/alice/pub-repo.git" config --unset core.hooksPath
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "hooksPath 未钉仍放行" || { grep -q 'hooksPath 未钉' <<< "${out}" && ok "网关仓 hooksPath 未钉住即拒" || ko "hooksPath 拒因不对：${out}"; }
"${GIT}" --git-dir="${T}/home/repos/alice/pub-repo.git" config core.hooksPath "${T}/libexec/hooks"

echo "== config 严格解析、refuse_remote_hosts"
m="${T}/c-mixed"
"${GIT}" -c init.defaultBranch=main init --quiet "${m}"
"${GIT}" -C "${m}" remote add origin git@github.com:alice/mixed.git
"${GIT}" -C "${m}" remote add work git@code.example.com:team/mixed.git
out="$("${cli}" add "${m}" 2>&1)" && ko "混合仓被接入" || { grep -q 'refuse_remote_hosts' <<< "${out}" && ok "有 refuse_remote_hosts 主机 remote 的仓不接入" || ko "混合仓拒因不对：${out}"; }
cp "${T}/config/config" "${T}/config/config.bak"
printf 'identity = x <a@b>; touch %s/pwned\n' "${T}" >> "${T}/config/config"
out="$("${cli}" add "${m}" 2>&1)" && ko "注入式 identity 被接受" || { grep -q 'identity 取值不合法' <<< "${out}" && ok "identity 取值按白名单校验" || ko "identity 拒因不对：${out}"; }
printf 'owners = alice\n$(touch %s/pwned) = 1\n' "${T}" > "${T}/config/config"
out="$("${cli}" add "${m}" 2>&1)" && ko "非法行被接受" || { grep -q '解析不了' <<< "${out}" && ok "非 key = value 行直接拒" || ko "非法行拒因不对：${out}"; }
expect "config 内容从不被执行" test ! -e "${T}/pwned"
printf 'owners = alice\nlogin = alice\nidentity = a | b <a@b.c>\n' > "${T}/config/config"
out="$("${cli}" add "${m}" 2>&1)" && ko "含 | 的 identity 被接受" || { grep -q 'identity 取值不合法' <<< "${out}" && ok "identity 拒绝服务端分隔符 |" || ko "| 拒因不对：${out}"; }
printf 'owners = alice\nlogin = alice\nidentity = %s\nscan_root = ~other\n' "${ME}" > "${T}/config/config"
out="$("${cli}" add "${m}" 2>&1)" && ko "~other 被接受" || { grep -q 'scan_root 取值不合法' <<< "${out}" && ok "scan_root 只认 ~、~/… 或绝对路径" || ko "~other 拒因不对：${out}"; }
printf 'owners = alice\nlogin = alice\nidentity = %s\nrefuse_remote_hosts = CODE.EXAMPLE.COM\n' "${ME}" > "${T}/config/config"
out="$("${cli}" add "${m}" 2>&1)" && ko "大写主机名漏拦混合仓" || ok "refuse_remote_hosts 不分大小写"
mv "${T}/config/config.bak" "${T}/config/config"

echo "== update / activate 的哈希门"
h="$("${cli}" update WORKTREE 2>&1 | sed -n 's/.*activate \([0-9a-f]*\)$/\1/p')"
[[ -n ${h} ]] && ok "update 给出清单哈希" || ko "update 没给出哈希"
echo '# tampered' >> "/tmp/gitgator-stage.${h}/policy/keywords"
"${cli}" activate "${h}" 2> /dev/null && ko "导出后被改仍激活" || ok "导出后被改：哈希不符拒绝激活"
rm -rf "/tmp/gitgator-stage.${h}"
h="$("${cli}" update WORKTREE 2>&1 | sed -n 's/.*activate \([0-9a-f]*\)$/\1/p')"
ln -s "${T}/evil" "/tmp/gitgator-stage.${h}/hooks/post-receive"
out="$("${cli}" activate "${h}" 2>&1)" && ko "暂存区加链接后仍激活" || { grep -q '链接或特殊文件' <<< "${out}" && ok "暂存区加链接（哈希不覆盖）：拒绝激活" || ko "链接拒因不对：${out}"; }
expect "libexec 里没有被塞进的 hook" test ! -e "${T}/libexec/hooks/post-receive" -a ! -L "${T}/libexec/hooks/post-receive"
rm -rf "/tmp/gitgator-stage.${h}"
"${cli}" update WORKTREE > /dev/null 2>&1
h="$("${cli}" update WORKTREE 2>&1 | sed -n 's/.*activate \([0-9a-f]*\)$/\1/p')"
expect "同一版本重跑 update：暂存区里没有嵌套的上一次目录" test -z "$(find "/tmp/gitgator-stage.${h}" -mindepth 1 -maxdepth 1 -name 'gitgator-stage.*')"
"${cli}" activate "${h}" > /dev/null 2>&1 && ok "重跑 update 后的哈希能激活" || ko "重跑 update 后激活失败"

echo "== 执行链校验（本机真实系统路径）"
mkdir -p "${T}/chainlib/hooks" "${T}/chainlib/policy"
printf 'GG_GIT=%s\n' "${GIT}" > "${T}/chainlib/conf"
out="$(/bin/bash "${here}/../libexec/gitgator-chain" "${T}/chainlib" 2>&1)"
grep -Eq '/Library/Developer|/usr/bin|/bin/bash' <<< "$(grep -v "${T}" <<< "${out}")" && ko "系统执行链有可写路径：${out}" || ok "CommandLineTools git、helper、curl、perl、bash 整链 root 所有不可写"
grep -q "${T}" <<< "${out}" && ok "非 root 账号可写的 libexec 被判不合格" || ko "非 root 可写目录未被发现"

echo "== remove --all 回退"
"${cli}" remove --all 2> /dev/null
expect "pub-repo 恢复原 origin" test "$("${GIT}" -C "${c}" config --get remote.origin.url)" = git@github.com:alice/pub-repo.git
expect "pub-repo 的 receivepack 已清" test -z "$("${GIT}" -C "${c}" config --get remote.origin.receivepack)"
expect "fork 仓 user.name 恢复为未设置" test -z "$("${GIT}" -C "${f}" config --local --get user.name)"

echo "== install --init 一键流程（全新测试根，缺 config 时问三项，再连跑四阶段）"
I="${T}/init-root"
mkdir -p "${I}/github" "${I}/config" "${I}/tmp"
cp "${T}/fake-curl" "${I}/fake-curl"
cp "${T}/config/keywords" "${T}/config/allow" "${I}/config/"
touch "${I}/.gitgator-probe-allow" "${I}/.gitgator-probe-deny" # probe 要真 GitHub；这里只测编排
out="$(printf 'alice\n\n\ny\n\n' | GITGATOR_TEST_ROOT="${I}" TMPDIR="${I}/tmp" HOME="${I}" "${cli}" install --init 2>&1)" &&
  ok "install --init 跑完" || ko "install --init 失败：$(tail -5 <<< "${out}")"
expect "init 写出的 config 带默认身份" grep -qx 'identity = alice <alice@users.noreply.github.com>' "${I}/config/config"
expect "init 跑完四阶段" test -f "${I}/state/stage4"
out="$(GITGATOR_TEST_ROOT="${I}" HOME="${I}" "${cli}" install --init 2>&1 < /dev/null)" && grep -q '安装完成' <<< "${out}" &&
  ok "重跑 install --init：各阶段已完成，直接收尾" || ko "重跑 init 不幂等：$(tail -3 <<< "${out}")"

echo
echo "pass=${pass} fail=${fail}"
[[ ${fail} == 0 ]] && rm -rf "${T}"
[[ ${fail} == 0 ]]
