#!/bin/bash
# =============================================================================
# gitgator.test.sh —— 同一用户、不用 sudo 的网关实测：GitHub 用本地裸仓代替，私有判定用假 curl。
#   覆盖：全局 pushInsteadOf 接管（没接入的新仓直接 push 经网关）、三路分流（github.com 经网关 / pass_hosts 原样 /
#   其余拒）、owners 外拒、refuse_remote_hosts、可见性门（公开拦关键字 / 私有豁免 / 密钥全拦）、身份、部件缺失、
#   原子性、GitHub 领先、workflow 文件、私有 canary 与换名、只读令牌发放门与按 owner 取令牌的 credential helper、
#   helper 链接归属、config 严格解析、update / activate 的哈希门、check、uninstall 一键恢复与 --dry-run，
#   以及本机执行链校验（真实系统路径）。
#   不覆盖：真实 GitHub、PAT、sudoers、建用户、probe（要真 GitHub）、Keychain（用假 security）。
# 用法   bash test/gitgator.test.sh
# =============================================================================
set -u
here="$(cd "$(dirname "$0")" && pwd -P)"
cli="${here}/../bin/gitgator"
GIT=/Library/Developer/CommandLineTools/usr/bin/git
GG_PATH=/Library/Developer/CommandLineTools/usr/bin:/usr/bin:/bin
T="$(mktemp -d "${TMPDIR:-/tmp}/gg-test.XXXXXX")" || { echo "建临时目录失败" >&2; exit 1; }
T="$(cd "${T}" && pwd -P)" || exit 1
# 家目录也落在测试根：全局 gitconfig 是 ${T}/.gitconfig，真实 ~/.gitconfig 不碰
export GITGATOR_TEST_ROOT="${T}" TMPDIR="${T}/tmp" HOME="${T}"
unset XDG_CONFIG_HOME
# 界面语言：GG_TEST_LANG=en 时整套用英文跑（夹具 config 写 lang、init 选 2）；断言按 key 取当前语言的文案
export GG_LANG="${GG_TEST_LANG:-zh}"
. "${here}/../libexec/i18n.sh" || exit 1
LANGNUM=1 && [[ ${GG_LANG} == en ]] && LANGNUM=2
M() { msg "$@"; } # M <key> [参数…]：按当前语言渲染一条文案（参数个数要与 %s 个数相同）
R() { # R <key> [参数…]：文案转 ERE，字面部分转义、%s 依次换成参数（参数本身是正则；缺的按空串）
  local raw out='' seg
  raw="$(/usr/bin/awk -v k="$1=" 'index($0, k) == 1 { print substr($0, length(k) + 1); exit }' "${GG_I18N_DIR}/i18n/${GG_LANG}")"
  shift
  while [[ ${raw} == '\n'* ]]; do raw="${raw#'\n'}"; done
  while [[ ${raw} == *'\n' ]]; do raw="${raw%'\n'}"; done
  while [[ ${raw} == *%s* ]]; do
    seg="${raw%%"%s"*}" && raw="${raw#*"%s"}"
    out+="$(printf '%s' "${seg}" | sed 's/[][\.*^$(){}?+|/]/\\&/g')${1-}"
    (($#)) && shift
  done
  printf '%s' "${out}$(printf '%s' "${raw}" | sed 's/[][\.*^$(){}?+|/]/\\&/g')"
}
L() { local f; f="$(R "$1" $'\001')"; printf '%s' "${f%%$'\001'*}"; } # L <key>：第一个 %s 之前的部分（ERE）
# 整套测试出不了网：ssh 一律走必败的替身（个别用例显式换成 sshbin/ssh），http(s) 一律走连不上的本地代理。
# 两个替身都叫 ssh（helper 只认 ssh 族命令）；-G（只解析配置、不连网）交给真 ssh，没带 -F 时用测试根的 ssh_config
mkdir -p "${T}/bin" "${T}/nonet" "${T}/sshbin"
G_PASS='for a in "$@"; do [ "$a" = -G ] && { for b in "$@"; do [ "$b" = -F ] && exec /usr/bin/ssh "$@"; done; exec /usr/bin/ssh -F "'"${T}"'/ssh_config" "$@"; }; done'
printf '#!/bin/sh\n%s\necho "$*" >> "%s/no-net-ssh.log"\necho "[test] 测试环境禁止出网：ssh $*" >&2\nexit 255\n' "${G_PASS}" "${T}" > "${T}/nonet/ssh" && chmod +x "${T}/nonet/ssh"
export GIT_SSH_COMMAND="${T}/nonet/ssh" http_proxy=http://127.0.0.1:9 https_proxy=http://127.0.0.1:9 \
  HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 ALL_PROXY=http://127.0.0.1:9 all_proxy=http://127.0.0.1:9
unset NO_PROXY no_proxy
mkdir -p "${TMPDIR}" "${T}/github" "${T}/config"
ME='alice <alice@users.noreply.github.com>'
printf '[user]\n\tname = alice\n\temail = alice@users.noreply.github.com\n[credential "https://github.com"]\n\tusername = alice\n' > "${T}/.gitconfig" # 你自己的键，有一条和 gitGator 写的同节
cp "${T}/.gitconfig" "${T}/gitconfig.orig"
cat > "${T}/config/config" << EOF
# 测试配置
owners = alice acme-org beta-org
login = alice
identity = ${ME}
refuse_remote_hosts = code.example.com
pass_hosts = 127.0.0.1 *.example.com
lang = ${GG_LANG}
EOF
printf '# 测试关键字\nsecretcorp\nword:widg\n' > "${T}/config/keywords"
printf 'Host gh.example.com\n  HostName GitHub.com\n' > "${T}/ssh_config" # helper 用 ssh -G 解析放行 host 的实际目的地：这个别名指到 GitHub
printf '# 测试放行清单\n' > "${T}/config/allow"
pass=0 fail=0
ok() { pass=$((pass + 1)); echo "PASS: $1"; }
ko() { fail=$((fail + 1)); echo "FAIL: $1"; }
expect() { local name="$1"; shift; if "$@"; then ok "${name}"; else ko "${name}"; fi; }
not() { ! "$@" > /dev/null 2>&1; } # not <命令…>：命令失败为真，吞掉输出

# 假 GitHub API：带网关令牌头（-H @<家目录>/.gh-auth-header）时，canary 不带 -public 的与 priv- 开头的回 private:true；
# flaky- 开头的超时；其余 private:false。不带令牌头的私有仓回 404。
# GET /user：认证头文件在且不含 revoked 回 200（-D - 时带 x-oauth-scopes 头），否则 401。
# fork：alice/fork-proj 是 upstreamorg/proj 的 fork（200）；alice/fork-down 正文同样带 parent，但状态 500
cat > "${T}/fake-curl" << 'EOF'
#!/bin/bash
url="${@: -1}" hdr='' dump='' w=''
a=("$@")
for ((i = 0; i < ${#a[@]}; i++)); do case "${a[i]}" in -H) [[ ${a[i + 1]} == @* ]] && hdr="${a[i + 1]#@}" ;; -D) dump="${a[i + 1]}" ;; -w) w="${a[i + 1]}" ;; esac; done
case "${url}" in
  */user) code=200; { [[ -f ${hdr} ]] && ! grep -q revoked "${hdr}"; } || code=401
    [[ ${dump} != - ]] || printf 'HTTP/2 %s\r\nx-oauth-scopes: repo, workflow\r\n\r\n' "${code}"
    [[ -z ${w} ]] || printf '%s' "${code}"
    exit 0 ;;
  */repos/alice/fork-proj) printf '{"fork": true, "parent": {"full_name": "upstreamorg/proj"}}'; [[ -z ${w} ]] || printf '\n200'; exit 0 ;;
  */repos/alice/fork-down) printf '{"fork": true, "parent": {"full_name": "upstreamorg/proj"}}'; [[ -z ${w} ]] || printf '\n500'; exit 0 ;;
esac
case "${url}" in
  */repos/*-public) printf '{"private": false}\n200' ;;
  */repos/*/gitgator-canary | */repos/*/priv-*) [[ " $* " == *" -H @"*"/.gh-auth-header "* ]] && printf '{"private": true}\n200' || printf '{}\n404' ;;
  */repos/*/flaky-*) exit 28 ;;
  */repos/*) printf '{"private": false}\n200' ;;
  *) printf 200 ;;
esac
EOF
chmod +x "${T}/fake-curl"
# 假 sudo：只记调用（sudo.log）、不提权；跳过选项（-u/-g 带一个值）后原样执行余下命令，没有命令（如 sudo -k）直接成功
cat > "${T}/fake-sudo" << 'EOF'
#!/bin/bash
echo "$*" >> "${GITGATOR_TEST_ROOT}/sudo.log"
while (($#)); do case "$1" in -u | -g) shift 2 ;; -*) shift ;; *) break ;; esac; done
(($#)) || exit 0
exec "$@"
EOF
chmod +x "${T}/fake-sudo"
# 假 Keychain：${HOME}/keychain/<服务>/<账号>；add 的值来自 -w，或（交互模式 -i）stdin 读一行命令；不给 -a 时 find/delete 取该服务下第一条
cat > "${T}/fake-security" << 'EOF'
#!/bin/bash
if [[ $1 == -i ]]; then IFS= read -r line; set -- ${line}; fi
op="$1"; shift; s='' a='' w='' pw=0
echo "${op}" >> "${GITGATOR_TEST_ROOT}/security.log"
while (($#)); do
  case "$1" in -s) s="$2"; shift ;; -a) a="$2"; shift ;; -U) ;;
    -w) pw=1; [[ ${op} != add-generic-password ]] || { w="$2"; shift; } ;; esac
  shift
done
d="${GITGATOR_TEST_ROOT}/keychain/${s}"
[[ -n ${a} || ${op} == add-generic-password ]] || a="$(ls "${d}" 2> /dev/null | head -1)"
f="${d}/${a}"
case "${op}" in
  find-generic-password) [[ -n ${a} && -f ${f} ]] || exit 44
    if ((pw)); then cat "${f}"; else printf 'keychain: "test"\n    "acct"<blob>="%s"\n    "svce"<blob>="%s"\n' "${a}" "${s}"; fi ;;
  add-generic-password) mkdir -p "${d}" && { [[ -n ${w} ]] || IFS= read -r w; } && printf '%s\n' "${w}" > "${f}" ;;
  delete-generic-password) [[ -n ${a} && -f ${f} ]] || exit 44; rm -f "${f}" ;;
  *) exit 2 ;;
esac
EOF
# 假 GitHub API（只读令牌那一侧）：令牌 [github_pat_]ro-<owner> 能读该 owner 的仓、写 403；rw-<owner> 写 201；其他 404。
# 令牌后缀定到期头：-exp<N> 剩 N 天（UTC）、-off<N> 剩 N 天但写成 -1400 偏移且头名大写、-expired 已过期、
# -noexp 没有到期头、-badexp 到期头值认不出；否则 365 天。-D - 时头写到 stdout、空行后接正文
cat > "${T}/fake-user-curl" << 'EOF'
#!/bin/bash
m=GET hdr='' out='' w='' url='' dump=''
while (($#)); do
  case "$1" in -X) m="$2"; shift ;; -H) [[ $2 == @* ]] && hdr="${2#@}"; shift ;; -o) out="$2"; shift ;; -w) w="$2"; shift ;;
    --data | --max-time) shift ;; -D) dump="$2"; shift ;; -*) ;; *) url="$1" ;; esac
  shift
done
tok="$(sed -n 's/^Authorization: token //p' "${hdr}" 2> /dev/null)"
tok="${tok#github_pat_}" hn=github-authentication-token-expiration val=''
case "${tok}" in
  *-exp[0-9]*) val="$(date -u -v+"${tok##*-exp}"d -v+1H '+%F %T UTC')" tok="${tok%-exp*}" ;;
  *-off[0-9]*) val="$(date -u -v+"${tok##*-off}"d -v+1H -v-14H '+%F %T -1400')" tok="${tok%-off*}" hn=GitHub-Authentication-Token-Expiration ;;
  *-expired) val="$(date -u -v-1d -v+1H '+%F %T UTC')" tok="${tok%-expired}" ;;
  *-noexp) tok="${tok%-noexp}" ;;
  *-badexp) val='next year' tok="${tok%-badexp}" ;;
  *) val="$(date -u -v+365d -v+1H '+%F %T UTC')" ;;
esac
hdrs() { printf 'HTTP/2 200\r\n'; [[ -z ${val} ]] || printf '%s: %s\r\n' "${hn}" "${val}"; printf '\r\n'; }
if [[ ${dump} == - ]]; then hdrs; elif [[ -n ${dump} ]]; then hdrs > "${dump}"; fi
r="${url#*/repos/}" o="${r%%/*}"
ok=0; [[ ${tok} == "ro-${o}" || ${tok} == "rw-${o}" ]] && ok=1
if [[ ${m} == PUT ]]; then code=404; ((ok)) && { [[ ${tok} == rw-* ]] && code=201 || code=403; }; body='{}'
elif ((ok)); then code=200 body='{"private": true}'
else code=404 body='{"message":"Not Found"}'; fi
[[ ${out} == /dev/null ]] || printf '%s' "${body}"
printf "${w//%\{http_code\}/${code}}"
EOF
# 假 ssh：放行 host 的 ssh 推送落到 ${T}/sshroot/<路径>；远端命令照 shell 规则解析（路径按 git 的 sq_quote 引过）
{ printf '#!/bin/bash\n%s\n' "${G_PASS}"; cat << 'EOF'
echo "$*" >> "${GITGATOR_TEST_ROOT}/ssh.log"
eval "set -- ${@: -1}"
p="${2#/}"
exec git "${1#git-}" "${GITGATOR_TEST_ROOT}/sshroot/${p}"
EOF
} > "${T}/sshbin/ssh"
# 假 dscl：记录在 ${T}/dscl/Users/<名>（「键: 值」行），每次调用记进 dscl.log；有 dscl-fail 文件时 -delete 失败
cat > "${T}/fake-dscl" << 'EOF'
#!/bin/bash
echo "$*" >> "${GITGATOR_TEST_ROOT}/dscl.log"
rec="${GITGATOR_TEST_ROOT}/dscl$3"
case "$2" in
  -read) [[ -f ${rec} ]] || { echo "<dscl_cmd> DS Error: -14136 (eDSRecordNotFound)" >&2; exit 56; }
    shift 3; for k in "$@"; do grep "^${k}:" "${rec}" | sed 's/^IsHidden:/dsAttrTypeNative:IsHidden:/' || echo "No such key: ${k}"; done ;; # 真机 IsHidden 带 dsAttrTypeNative: 前缀
  -list) for r in "${GITGATOR_TEST_ROOT}/dscl/Users"/*; do [[ -f ${r} ]] && printf '%s %s\n' "${r##*/}" "$(sed -n 's/^UniqueID: //p' "${r}")"; done; exit 0 ;;
  -delete) [[ ! -e ${GITGATOR_TEST_ROOT}/dscl-fail ]] || { echo "<dscl_cmd> DS Error: -14120 (eDSPermissionError)" >&2; exit 40; }
    rm -f "${rec}" ;;
  *) exit 2 ;;
esac
EOF
# dscl_set 单测：抽出函数，配一个写得进、读回内容对但 -read 退出码非 0 的 dscl，必须判失败
dscl_set_case() { # dscl_set_case [键 值]
  ( die() { echo "DIE $*"; exit 1; }
    DSCL="${T}/half-dscl"
    eval "$(sed -n '/^dscl_norm() {/,/^}/p; /^dscl_set() {/,/^}/p' "${cli}")"
    dscl_set "${1:-RealName}" "${2:-gitGator}" && echo OK ) 2>&1
}
printf '#!/bin/bash\n[[ $2 == -read ]] && { [[ $4 == IsHidden ]] && echo "dsAttrTypeNative:IsHidden: 1" || echo "RealName: gitGator"; exit "$(cat %s/half-dscl.rc)"; }\nexit 0\n' "${T}" > "${T}/half-dscl" && chmod +x "${T}/half-dscl"
echo 0 > "${T}/half-dscl.rc"
expect "dscl_set：读回对、退出码 0 才算写成" test "$(dscl_set_case)" = OK
expect "dscl_set：真机格式 dsAttrTypeNative:IsHidden 读回认得" test "$(dscl_set_case IsHidden 1)" = OK
echo 1 > "${T}/half-dscl.rc"
out="$(dscl_set_case)"
grep -qF -- "DIE $(M gg.dscl_set.2 RealName)" <<< "${out}" && ok "dscl_set：-read 退出码非 0 即判失败（输出对也不算）" || ko "dscl_set 没核 -read 的退出码：${out}"
# gate_push 单测：git 写探针进程的 HOME 不是你的 HOME，是探针里新建的空目录（读不到全局 gitconfig）
mkdir -p "${T}/probe/.git" && printf '#!/bin/bash\necho "HOME=${HOME}"\necho "CFG=${GIT_CONFIG_GLOBAL-unset}|${GIT_CONFIG_COUNT-unset}|${GIT_CONFIG_PARAMETERS-unset}|${GIT_CONFIG_NOSYSTEM-unset}|${XDG_CONFIG_HOME-unset}"\nls -A "${HOME}" | sed "s/^/HOMEFILE=/"\necho "remote: Permission denied (403)"\nexit 128\n' > "${T}/home-git" && chmod +x "${T}/home-git"
out="$( as_user() { "$@"; }; GIT="${T}/home-git" USER_HOME="${T}"
  export GIT_CONFIG_GLOBAL="${T}/x" GIT_CONFIG_COUNT=1 GIT_CONFIG_PARAMETERS="'x.y=z'" XDG_CONFIG_HOME="${T}" # 只给替身看：探针必须把它们清掉
  eval "$(sed -n '/^gate_push() {/,/^}/p' "${cli}")"
  gate_push "${T}/probe" me/canary )"
grep -qx "HOME=${T}/probe/.git/gg-home" <<< "${out}" && ! grep -q '^HOMEFILE=' <<< "${out}" && ! grep -qx "HOME=${T}" <<< "${out}" &&
  ok "git 写探针用空的临时 HOME，不读你的全局 Git/HTTP 配置" || ko "git 写探针的 HOME 不对：${out}"
grep -qx 'CFG=unset|unset|unset|1|unset' <<< "${out}" && ok "git 写探针清掉 GIT_CONFIG_GLOBAL / COUNT / PARAMETERS 与 XDG_CONFIG_HOME，设 GIT_CONFIG_NOSYSTEM=1" || ko "git 写探针的 Git 配置环境不对：${out}"
rm -rf "${T}/probe"
gg_user() { # gg_user <测试根> [RealName]：按 create_user 写的属性放一个 gitgator 用户记录
  mkdir -p "$1/dscl/Users" && printf 'RealName: %s\nNFSHomeDirectory: %s\nUserShell: /usr/bin/false\nUniqueID: 401\nIsHidden: 1\n' "${2:-gitGator}" "$1/home" > "$1/dscl/Users/gitgator"
}
gg_sudoers() { mkdir -p "$1/sudoers.d" && printf '# gitGator：alice 只能免密调用网关的推送入口与只读自检（bin/gitgator install 生成）\nalice ALL=(gitgator) NOPASSWD: x\n' > "$1/sudoers.d/gitgator"; }
chmod +x "${T}/fake-security" "${T}/fake-user-curl" "${T}/sshbin/ssh" "${T}/fake-dscl"
for o in alice acme-org beta-org; do mkdir -p "${T}/keychain/gitgator-gh-read" && echo "github_pat_ro-${o}" > "${T}/keychain/gitgator-gh-read/${o}"; done
UP="${T}/bin:${GG_PATH}" # 你的账号的 PATH：带 helper 链接所在目录
send() { # send <客户端> <refspec…>：照常 git push origin，客户端 hook 不跑（--no-verify）
  local d="$1"; shift
  PATH="${UP}" "${GIT}" -C "${d}" push --no-verify origin "$@"
}
up() { "${GIT}" --git-dir="${T}/github/$1.git" rev-parse --verify -q "$2"; }
gw() { "${GIT}" --git-dir="${T}/home/repos/github.com/$1.git" rev-parse --verify -q "$2"; }
commit() { # commit <目录> <文件> <内容> [作者]
  printf '%s\n' "$3" > "$1/$2"
  "${GIT}" -C "$1" add -A
  if [[ -n ${4:-} ]]; then
    a="${4#*<}"; GIT_COMMITTER_NAME="${4% <*}" GIT_COMMITTER_EMAIL="${a%>}" "${GIT}" -C "$1" commit --quiet --author="$4" -m "$2"
  else
    "${GIT}" -C "$1" commit --quiet -m "$2"
  fi
}
client() { # client <slug> [推送地址] → 新建的本地仓，什么都不接入：origin 指 GitHub，推送靠全局改写
  local d="${T}/c-${1//\//-}-${RANDOM}"
  [[ -d ${T}/github/$1.git ]] || "${GIT}" init --quiet --bare "${T}/github/$1.git"
  "${GIT}" -c init.defaultBranch=main init --quiet "${d}"
  "${GIT}" -C "${d}" remote add origin "${2:-git@github.com:$1.git}"
  echo "${d}"
}
step() { # step <名字> <命令…>：失败时贴日志
  local n="$1"; shift
  if "$@" > "${T}/step.log" 2>&1; then ok "${n}"; else ko "${n}"; sed 's/^/    /' "${T}/step.log" | tail -15; fi
}

echo "== 测试环境出不了网"
nn="${T}/work/no-net" # 还没写任何改写：直接推 GitHub 两种地址，都必须在本地失败
"${GIT}" -c init.defaultBranch=main init --quiet "${nn}" && "${GIT}" -C "${nn}" commit --quiet --allow-empty -m x
: > "${T}/no-net-ssh.log"
out="$(GIT_TERMINAL_PROMPT=0 "${GIT}" -C "${nn}" push git@github.com:alice/x.git HEAD:refs/heads/x 2>&1)" && ko "ssh 推到了 GitHub" ||
  { grep -q '测试环境禁止出网' <<< "${out}" && grep -q 'git@github.com' "${T}/no-net-ssh.log" && ok "推 git@github.com：走了必败的假 ssh（有调用记录）" || ko "ssh 失败原因不对：${out}"; }
out="$(GIT_TERMINAL_PROMPT=0 "${GIT}" -C "${nn}" push https://github.com/alice/x.git HEAD:refs/heads/x 2>&1)" && ko "https 推到了 GitHub" ||
  { grep -q '127.0.0.1 port 9' <<< "${out}" && ok "推 https://github.com/：连的是本地 127.0.0.1:9 的死代理" || ko "https 失败原因不对：${out}"; }
rm -rf "${nn}"

echo "== 第 4–7 步（测试模式：libexec、私有 canary 经网关转推、只读令牌、撤权后实推、开全局改写）"
step "install 4" "${cli}" install 4
printf 'Authorization: token test-write\n' > "${T}/home/.gh-auth-header" && chmod 600 "${T}/home/.gh-auth-header" # 测试不签真写 PAT：放一个假认证头，GET /user 回 200
step "install 5" "${cli}" install 5
for o in alice acme-org beta-org; do
  expect "canary ${o} 私有、写进 config、经网关转推到上游" grep -q 'gitgator canary' <("${GIT}" --git-dir="${T}/github/${o}/gitgator-canary.git" cat-file --batch-all-objects --batch)
done
expect "config 的 canary 列了三个 owner" grep -qx 'canary = alice/gitgator-canary acme-org/gitgator-canary beta-org/gitgator-canary' "${T}/config/config"
expect "没有公开 canary" test ! -e "${T}/github/alice/gitgator-canary-public.git"
expect "workflow 文件经网关到了私有 canary" grep -q 'on: workflow_dispatch' <("${GIT}" --git-dir="${T}/github/alice/gitgator-canary.git" cat-file --batch-all-objects --batch)
out="$("${cli}" install 6 < /dev/null 2>&1)" && ko "没跑 probe allow 就撤权" || { grep -q 'probe allow' <<< "${out}" && ok "第 6 步要先 probe allow" || ko "第 6 步拒因不对：${out}"; }
touch "${T}/.gitgator-probe-allow" # probe 要真 GitHub；这里只测编排
out="$("${cli}" install 6 < /dev/null 2>&1)" && ko "没跑 read-token 就撤权" || { grep -q 'read-token' <<< "${out}" && ok "第 6 步要先 read-token" || ko "第 6 步拒因不对：${out}"; }
step "read-token（令牌已在：三个 owner 都过发放门）" "${cli}" read-token
expect "credential helper 只给 git-credential-gitgator" test "$("${GIT}" config --file "${T}/.gitconfig" --get-all credential.https://github.com.helper | tail -1)" = "${T}/libexec/git-credential-gitgator"
expect "git@github.com: 拉取改走 HTTPS" test "$("${GIT}" config --file "${T}/.gitconfig" --get url.https://github.com/.insteadOf)" = git@github.com:
step "install 6" sh -c "printf '\n' | '${cli}' install 6"
expect "probe 推完删掉一次性分支" test -z "$("${GIT}" --git-dir="${T}/github/alice/gitgator-canary.git" for-each-ref 'refs/heads/gg-probe-*')"
touch "${T}/.gitgator-probe-deny"
mkdir -p "${T}/bin" && ln -s /usr/bin/true "${T}/bin/git-remote-gitgator"
out="$("${cli}" install 7 2>&1)" && ko "别人的 helper 链接被覆盖" || { grep -Eq -- "$(R gg.link_helper.2 '.*' '.*' '.*')" <<< "${out}" && ok "helper 链接已被别人占用：不覆盖、停下" || ko "链接拒因不对：${out}"; }
expect "别人的链接原样" test "$(readlink "${T}/bin/git-remote-gitgator")" = /usr/bin/true
rm -f "${T}/bin/git-remote-gitgator"
step "install 7" "${cli}" install 7
# 第二道防线（第一道是开头的 nonet/ssh 与代理）：第 7 步没成，后面的用例都没意义
[[ -f ${T}/state/stage7 ]] || { echo "第 7 步没完成，停止"; echo "pass=${pass} fail=${fail}"; exit 1; }
expect "四条 pushInsteadOf 写进全局 gitconfig（前缀原样补回）" test "$("${GIT}" config --file "${T}/.gitconfig" --get-regexp '^url\.gitgator::.*\.pushinsteadof$' | LC_ALL=C sort | tr '\n' ' ')" = 'url.gitgator::git@.pushinsteadof git@ url.gitgator::http://.pushinsteadof http:// url.gitgator::https://.pushinsteadof https:// url.gitgator::ssh://.pushinsteadof ssh:// '
expect "helper 链接指向 libexec" test "$(readlink "${T}/bin/git-remote-gitgator")" = "${T}/libexec/git-remote-gitgator"
expect "改前备份在" cmp -s "${T}/.gitconfig.gitgator-backup" "${T}/gitconfig.orig"
expect "check ok" "${cli}" doctor
expect "check 全过：最后一行是按语言出的通过文案" test "$("${cli}" doctor 2> /dev/null | tail -1)" = "$(M gg.cmd_doctor.13)"

echo "== 只读令牌：credential helper 按路径的 owner 取令牌"
cred() { printf 'protocol=https\nhost=%s\npath=%s\n\n' "$1" "$2" | "${T}/libexec/git-credential-gitgator" "${3:-get}"; }
expect "acme-org 的仓给 acme-org 的令牌" test "$(cred github.com acme-org/x.git)" = $'username=x-access-token\npassword=github_pat_ro-acme-org'
expect "owner 不分大小写" test "$(cred GitHub.com ACME-org/x.git)" = $'username=x-access-token\npassword=github_pat_ro-acme-org'
expect "owners 外的仓什么都不给" test -z "$(cred github.com mallory/x.git)"
expect "别的 host 什么都不给" test -z "$(cred gitlab.com acme-org/x.git)"
expect "store 什么都不做" test -z "$(cred github.com acme-org/x.git store)"

echo "== gh-read：按 owner 精确取只读令牌，只给 gh 子进程"
mkdir -p "${T}/ghbin" && printf '#!/bin/bash\necho "token=${GH_TOKEN:-}"\n' > "${T}/ghbin/gh" && chmod +x "${T}/ghbin/gh"
ghr() { (cd "${1}" && shift && PATH="${T}/ghbin:${GG_PATH}" "${here}/../bin/gh-read" "$@" 2>&1); }
expect "--owner（不分大小写）取该 owner 的令牌" test "$(ghr "${T}" --owner ACME-org repo view)" = token=github_pat_ro-acme-org
gr="$(client beta-org/gh-read-x)"
expect "不给 --owner：按当前仓 origin 的 owner 取" test "$(ghr "${gr}" repo view)" = token=github_pat_ro-beta-org
out="$(ghr "${T}" --owner mallory repo view)" && ko "owners 外的 owner 拿到了令牌：${out}" || { grep -Eq -- "$(R ghr.main.6 mallory '.*')" <<< "${out}" && ok "owners 外的 owner：拒" || ko "gh-read 拒因不对：${out}"; }
out="$(ghr "${T}" repo view)" && ko "不在仓里也没给 --owner 却拿到了令牌：${out}" || { grep -qF -- "$(M ghr.main.4)" <<< "${out}" && ok "推不出 owner：要求 --owner" || ko "gh-read 拒因不对：${out}"; }
out="$("${T}/libexec/git-remote-gitgator" --route https://u:tok123@nothere.org/x.git 2>&1)"
grep -q tok123 <<< "${out}" && ko "helper 的说明带出了 URL 里的 userinfo：${out}" || ok "helper 打印的地址去掉 userinfo"
kc="${T}/keychain/gitgator-gh-read/beta-org"
echo github_pat_rw-beta-org > "${kc}"
out="$("${cli}" doctor 2>&1)" && ko "能写的令牌过了 check" || { grep -qF -- "$(M gg.cmd_doctor.6 beta-org '')" <<< "${out}" && ok "令牌能 API 写：check 报出" || ko "check 没报写令牌：${out}"; }
rm -f "${kc}"
out="$(printf 'github_pat_ro-beta-org\n' | "${cli}" read-token 2>&1)" && ok "缺令牌的 owner：read-token 过发放门后存进 Keychain" || ko "read-token 补令牌失败：${out}"
expect "补进的令牌在" test "$(cat "${kc}")" = github_pat_ro-beta-org
expect "存 Keychain 走 security -i（令牌不进 argv）" grep -qx add-generic-password "${T}/security.log"

echo "== 只读令牌发放门：候选先验后存，没过 Keychain 原条目不动；有效期不限（有到期日就要认得出、没过期）"
gate() { # gate <yes|no> <名字> <候选> [拒因正则]：Keychain 先放一枚快到期的旧令牌，逼 read-token 重签
  echo github_pat_ro-beta-org-exp20 > "${kc}"
  local rc
  out="$(printf '%s\n' "$3" | "${cli}" read-token 2>&1)"; rc=$? # 先存退出码：if 之后的 $? 是分支条件的
  if [[ $1 == yes ]]; then
    [[ ${rc} == 0 && "$(cat "${kc}")" == "$3" ]] && ok "$2" || ko "$2：${out}"
  else
    [[ ${rc} != 0 ]] && grep -Eq "$4" <<< "${out}" && [[ "$(cat "${kc}")" == github_pat_ro-beta-org-exp20 ]] && ok "$2" || ko "$2：${out}"
  fi
}
gate no "classic 令牌（不是 github_pat_ 开头）被拒，旧条目不动" ro-beta-org "$(R gg.read_gate.2 '.*')"
gate no "能写的候选被拒，旧条目不动" github_pat_rw-beta-org "$(R gg.read_gate.8 '.*' '.*' '.*')"
gate yes "没有到期日（No expiration）的候选通过" github_pat_ro-beta-org-noexp
gate no "到期头认不出的候选被拒（报格式错）" github_pat_ro-beta-org-badexp "$(R gg.read_gate.5 '.*')"
gate yes "剩 7 天的候选通过（不限有效期长短）" github_pat_ro-beta-org-exp7
gate yes "剩 400 天的候选通过" github_pat_ro-beta-org-exp400
gate yes "到期头名大写、带 -1400 偏移：换算成 UTC 后剩 330 天通过" github_pat_ro-beta-org-off330
echo github_pat_ro-beta-org-exp20 > "${kc}"
out="$("${cli}" doctor 2>&1)" && grep -Eq -- "$(R gg.cmd_doctor.7 beta-org '[0-9]{4}-[0-9]{2}-[0-9]{2}')" <<< "${out}" &&
  ok "check：剩 20 天提示续签（不算失败）" || ko "check 没提示续签：${out}"
echo github_pat_ro-beta-org-expired > "${kc}"
out="$("${cli}" doctor 2>&1)" && ko "过期令牌过了 check" || { grep -Eq -- "$(R gg.cmd_doctor.6 beta-org '')$(R gg.read_gate.6 beta-org '.*')" <<< "${out}" && ok "check：过期令牌 FAIL" || ko "check 过期拒因不对：${out}"; }
echo github_pat_ro-beta-org-noexp > "${kc}"
out="$("${cli}" doctor 2>&1)" && ! grep -Eq -- "$(R gg.cmd_doctor.7 beta-org '.*')" <<< "${out}" &&
  ok "check：不限期令牌通过、不提示续签" || ko "check 不限期令牌：${out}"
out="$("${cli}" read-token 2>&1 < /dev/null)" && grep -qF -- "$(M gg.cmd_read_token.4 beta-org)" <<< "${out}" &&
  ok "read-token：不限期令牌不重签" || ko "read-token 想重签不限期令牌：${out}"
echo github_pat_ro-beta-org-badexp > "${kc}"
out="$("${cli}" doctor 2>&1)" && ko "到期头认不出的令牌过了 check" || { grep -Eq -- "$(R gg.cmd_doctor.6 beta-org '')$(R gg.read_gate.5 '.*')" <<< "${out}" && ok "check：到期头认不出 FAIL" || ko "check 格式错拒因不对：${out}"; }
echo github_pat_ro-beta-org > "${kc}"

echo "== 没接入过的新仓：照常 push 就经网关"
n="$(client alice/new-repo)"
commit "${n}" a.txt hello
expect "新仓直接 push 成功" send "${n}" HEAD:refs/heads/main
expect "上游与网关缓存同为该提交" test "$(up alice/new-repo main)" = "$("${GIT}" -C "${n}" rev-parse HEAD)" -a "$(gw alice/new-repo main)" = "$("${GIT}" -C "${n}" rev-parse HEAD)"
expect "缓存仓 hooksPath 钉住" test "$("${GIT}" --git-dir="${T}/home/repos/github.com/alice/new-repo.git" config core.hooksPath)" = "${T}/libexec/hooks"
h="$(client acme-org/https-repo https://github.com/ACME-org/https-repo.git)"
commit "${h}" a.txt hi
expect "https 地址、大写 owner 也经网关" send "${h}" HEAD:refs/heads/main
expect "缓存仓路径小写" test -n "$(gw acme-org/https-repo main)"
x="$(client mallory/x)"
commit "${x}" a.txt hi
out="$(send "${x}" HEAD:refs/heads/main 2>&1)" && ko "owners 外的 GitHub 仓被放行" || { grep -Eq -- "$(R remote.route.4 '.*mallory.*')" <<< "${out}" && ok "owners 外的 GitHub 仓被拒" || ko "owners 外拒因不对：${out}"; }

echo "== 网关入口严格校验（不合格不建目录，报错只回显转义后的原值）"
snap() { find "${T}/home" | LC_ALL=C sort; }
long="$(printf 'a%.0s' {1..101})"
before="$(snap)"
while IFS='|' read -r id why; do
  id="${id//\\n/$'\n'}"
  out="$("${T}/libexec/gitgator-serve" receive "${id}" < /dev/null 2>&1)" && ko "网关收了${why}" ||
    { grep -Eq -- "$(R "${why#*:}" '.*')" <<< "${out}" && ok "网关拒${why%%:*}" || ko "网关拒${why%%:*} 的原因不对：${out}"; }
done << EOF
github.com/alice/..|..:serve.target.1
github.com/alice/../acme-org/x|../ 穿越:serve.target.1
github.com/../../etc/x|../ 开头:serve.target.1
/etc/passwd|绝对路径:serve.target.1
github.com/alice/x\nGITHUB.COM/alice/y|换行:serve.target.1
github.com/alice/a b|空格:serve.target.1
github.com/alice/.hidden|. 开头的仓名:serve.target.2
github.com/alice/.git|仓名只剩 .git:serve.target.2
github.com/mallory/x|owners 外:remote.route.4
github.com/alice/${long}|超长仓名:serve.target.1
github.com/$(printf 'o%.0s' {1..40})/x|超长 owner:serve.target.1
EOF
expect "被拒的输入一个目录都没建" test "$(snap)" = "${before}"
out="$("${T}/libexec/gitgator-serve" receive $'github.com/alice/x\nevil' < /dev/null 2>&1)"
grep -q "\$'github.com/alice/x\\\\nevil'" <<< "${out}" && ok "报错里的原值经过转义（换行不原样回显）" || ko "原值没转义：${out}"
out="$("${T}/libexec/gitgator-serve" upload github.com/alice/x < /dev/null 2>&1)" && ko "upload 模式还在" || { grep -Eq -- "$(L serve.main.3)" <<< "${out}" && ok "模式白名单：没有 upload" || ko "upload 拒因不对：${out}"; }
mv "${T}/libexec/policy/lang" "${T}/lang.bak"
out="$("${T}/libexec/gitgator-serve" receive github.com/alice/.. < /dev/null 2>&1)" && ko "删掉 policy/lang 后网关收了" ||
  { grep -Eq -- "$(GG_LANG=zh R serve.target.1 '.*')" <<< "${out}" && ok "删掉 policy/lang：判定不变，提示是中文" || ko "删掉 policy/lang 后拒因不对：${out}"; }
mv "${T}/lang.bak" "${T}/libexec/policy/lang"
cp "${T}/libexec/conf" "${T}/conf.bak" && cp "${T}/libexec/i18n.sh" "${T}/i18n.sh.bak"
sed -i '' 's/^GG_CHAIN_CHECK=.*/GG_CHAIN_CHECK=1/' "${T}/libexec/conf" && printf 'touch %q\n' "${T}/serve-loaded" >> "${T}/libexec/i18n.sh"
out="$("${T}/libexec/gitgator-serve" receive github.com/alice/x < /dev/null 2>&1)" && ko "加载器可写时网关收了" ||
  { grep -qF '执行链校验未过 / execution chain check failed' <<< "${out}" && ok "加载器可写：网关用固定双语拒因拒" || ko "加载器可写时拒因不对：${out}"; }
expect "加载器可写：网关拒之前没加载它" test ! -e "${T}/serve-loaded"
mv "${T}/conf.bak" "${T}/libexec/conf" && mv "${T}/i18n.sh.bak" "${T}/libexec/i18n.sh"
mkdir -p "${T}/elsewhere/evil.git" "${T}/home/repos/github.com/beta-org" && ln -s "${T}/elsewhere/evil.git" "${T}/home/repos/github.com/beta-org/evil.git"
out="$("${T}/libexec/gitgator-serve" receive github.com/beta-org/evil < /dev/null 2>&1)" && ko "链接出 repos/github.com 的缓存仓被用" || { grep -Eq -- "$(L serve.target.5)" <<< "${out}" && ok "缓存仓路径解析后必须正是预期位置" || ko "链接拒因不对：${out}"; }
rm -f "${T}/home/repos/github.com/beta-org/evil.git" && rm -rf "${T}/elsewhere"
for a in "receive github.com/alice/x extra" "visibility github.com/alice/x extra" "check extra" "receive"; do
  out="$("${T}/libexec/gitgator-serve" ${a} < /dev/null 2>&1)" && ko "网关收了多余或缺少的参数：${a}" ||
    { grep -Eq -- "$(R serve.main.2 '.*')|$(R serve.main.1)" <<< "${out}" && ok "参数个数不对就拒：${a}" || ko "参数个数拒因不对（${a}）：${out}"; }
done
out="$("${T}/libexec/gitgator-serve" receive "github.com/alice/$(printf 'a%.0s' {1..97}).git" < /dev/null 2>&1)"
grep -Eq -- "$(L serve.target.1)" <<< "${out}" && ko "97 字符仓名带 .git 被当超长：${out}" || ok ".git 不计入仓名长度（97 字符 + .git 过校验）"
out="$("${T}/libexec/gitgator-serve" receive "github.com/alice/$(printf 'a%.0s' {1..97}).git.git" < /dev/null 2>&1)"
grep -Eq -- "$(L serve.target.1)" <<< "${out}" && ok "原始标识整体过正则：x.git.git 超长就拒" || ko "x.git.git 没按原始标识判：${out}"
mv "${T}/home/repos/github.com" "${T}/gh-real" && ln -s "${T}/gh-real" "${T}/home/repos/github.com"
out="$("${T}/libexec/gitgator-serve" receive github.com/alice/new-repo < /dev/null 2>&1)" && ko "缓存根是链接也收了" ||
  { grep -Eq -- "$(R serve.target.3 '.*')" <<< "${out}" && ok "缓存根 repos/github.com 是链接：拒" || ko "缓存根链接拒因不对：${out}"; }
rm "${T}/home/repos/github.com" && mv "${T}/gh-real" "${T}/home/repos/github.com"
nr="${T}/home/repos/github.com/alice/new-repo.git"
out="$(cd "${nr}" && GITGATOR_SLUG= "${T}/libexec/hooks/pre-receive" < /dev/null 2>&1)" && ko "pre-receive 没拿到 GITGATOR_SLUG 也跑了" ||
  { grep -qF -- "$(M recv.main.1)" <<< "${out}" && ok "pre-receive：没有 GITGATOR_SLUG 就拒" || ko "pre-receive 拒因不对：${out}"; }
out="$(cd "${nr}" && GITGATOR_SLUG=alice/other "${T}/libexec/hooks/pre-receive" < /dev/null 2>&1)" && ko "GITGATOR_SLUG 与 cwd 不符也跑了" ||
  { grep -qF -- "$(M recv.main.2 alice/other)" <<< "${out}" && ok "pre-receive：GITGATOR_SLUG 与所在缓存仓不符就拒" || ko "pre-receive 拒因不对：${out}"; }
out="$(cd "${nr}" && printf '%s %s refs/heads/x\n' 0000000000000000000000000000000000000000 1111111111111111111111111111111111111111 |
  GITGATOR_SLUG=alice/new-repo "${T}/libexec/hooks/pre-receive" 2>&1)" && ko "新提交查不到也放行" ||
  { grep -qF -- "$(M recv.main.7 refs/heads/x)" <<< "${out}" && ok "pre-receive：git log 失败就拒（不当成没有坏提交）" || ko "git log 失败拒因不对：${out}"; }
mx="$(client acme-org/mixed-case)"
commit "${mx}" a.txt hi
"${GIT}" -C "${mx}" remote set-url origin git@github.com:Acme-Org/Mixed-Case.git
expect "大小写混用的 owner / repo 经网关" send "${mx}" HEAD:refs/heads/main
expect "缓存仓按小写落盘" test -n "$(gw acme-org/mixed-case main)"

echo "== fork：上游已有的提交免身份校验，本人新提交照校验"
"${GIT}" init --quiet --bare "${T}/github/upstreamorg/proj.git"
sd="${T}/seed"
"${GIT}" -c init.defaultBranch=main init --quiet "${sd}"
commit "${sd}" up.txt upstream "Someone Else <else@example.com>"
"${GIT}" -C "${sd}" push --quiet "${T}/github/upstreamorg/proj.git" HEAD:main
f="$(client alice/fork-proj)"
"${GIT}" -C "${f}" fetch --quiet "${T}/github/upstreamorg/proj.git" main && "${GIT}" -C "${f}" reset --quiet --hard FETCH_HEAD
commit "${f}" mine.txt mine
expect "fork：上游提交 + 本人提交放行" send "${f}" HEAD:refs/heads/main
expect "上游分支拉到了网关缓存的 refs/upstream/main" test -n "$(gw alice/fork-proj refs/upstream/main)"
out="$(send "${f}" HEAD:refs/upstream/main 2>&1)" && ko "客户端写进了 refs/upstream" || { grep -q 'hidden ref' <<< "${out}" && ok "refs/upstream 对客户端隐藏且不可写" || ko "refs/upstream 拒因不对：${out}"; }
commit "${f}" bad.txt bad "Someone Else <else@example.com>"
out="$(send "${f}" HEAD:refs/heads/main 2>&1)" && ko "fork：他人身份的新提交被放行" || { grep -q 'author / committer' <<< "${out}" && ok "fork：不在上游的他人身份提交被拒" || ko "fork 拒因不对：${out}"; }
"${GIT}" -C "${f}" reset --quiet --hard HEAD~1
fd="$(client alice/fork-down)"
"${GIT}" -C "${fd}" fetch --quiet "${T}/github/upstreamorg/proj.git" main && "${GIT}" -C "${fd}" reset --quiet --hard FETCH_HEAD
out="$(send "${fd}" HEAD:refs/heads/main 2>&1)" && ko "fork 查询非 200 也用了正文里的 parent" ||
  { grep -q 'author / committer' <<< "${out}" && grep -Eq -- "$(R serve.main.12 '.*' 500)" <<< "${out}" && ok "fork 查询非 200：不用 parent，上游他人身份提交照拒" || ko "fork-down 拒因不对：${out}"; }
nf="$(client alice/not-fork)"
"${GIT}" -C "${nf}" fetch --quiet "${T}/github/upstreamorg/proj.git" main && "${GIT}" -C "${nf}" reset --quiet --hard FETCH_HEAD
out="$(send "${nf}" HEAD:refs/heads/main 2>&1)" && ko "API 不说是 fork 也豁免了" || { grep -q 'author / committer' <<< "${out}" && ok "不是 fork（API 查不到上游）：他人身份提交照拒" || ko "非 fork 拒因不对：${out}"; }

echo "== refs/upstream 清理：枚举失败就拒，不进 receive-pack；visibility 不建目录"
cp "${T}/libexec/conf" "${T}/conf.keep"
cat > "${T}/fer-fail-git" << EOF
#!/bin/bash
for a in "\$@"; do
  [[ \${a} == for-each-ref ]] && { echo "for-each-ref 坏了" >&2; exit 128; }
  [[ \${a} == receive-pack ]] && echo receive-pack >> "${T}/fer.log"
done
exec "${GIT}" "\$@"
EOF
chmod +x "${T}/fer-fail-git" && : > "${T}/fer.log"
sed -i '' "s#^GG_GIT=.*#GG_GIT=${T}/fer-fail-git#" "${T}/libexec/conf"
out="$(send "${h}" HEAD:refs/heads/main 2>&1)" && ko "列 refs/upstream 失败仍推送了" ||
  { grep -qF -- "$(M serve.main.11 acme-org/https-repo)" <<< "${out}" && test ! -s "${T}/fer.log" &&
    ok "列 refs/upstream 失败：拒推，没进 receive-pack" || ko "枚举失败处理不对：${out}"; }
cp "${T}/conf.keep" "${T}/libexec/conf" && rm -f "${T}/conf.keep"
mv "${T}/home/repos" "${T}/repos.keep"
"${T}/libexec/gitgator-serve" visibility github.com/alice/new-repo < /dev/null > /dev/null 2>&1
expect "visibility 只读：不建缓存目录" test ! -e "${T}/home/repos"
mv "${T}/repos.keep" "${T}/home/repos"

echo "== 放行与拒绝的 host"
mkdir -p "${T}/sshroot/team"
"${GIT}" init --quiet --bare "${T}/sshroot/team/s.git"
"${GIT}" init --quiet --bare "${T}/sshroot/team/scp.git"
s="$(client x/s ssh://git@git.example.com:2222/team/s.git)"
commit "${s}" a.txt "secretcorp"
expect "pass_hosts 的 ssh:// 原样推（不扫描）" env GIT_SSH_COMMAND="${T}/sshbin/ssh" PATH="${UP}" "${GIT}" -C "${s}" push --no-verify origin HEAD:refs/heads/main
expect "落到对方仓" test "$("${GIT}" --git-dir="${T}/sshroot/team/s.git" rev-parse main)" = "$("${GIT}" -C "${s}" rev-parse HEAD)"
expect "端口与用户原样交给 ssh" grep -q -- '-p 2222 git@git.example.com git-receive-pack' "${T}/ssh.log"
"${GIT}" -C "${s}" remote set-url origin git@code.example.com:team/scp.git
expect "pass_hosts 的 scp 写法原样推" env GIT_SSH_COMMAND="${T}/sshbin/ssh" PATH="${UP}" "${GIT}" -C "${s}" push --no-verify origin HEAD:refs/heads/main
expect "scp 写法落到对方仓" test -n "$("${GIT}" --git-dir="${T}/sshroot/team/scp.git" rev-parse --verify -q main)"
"${GIT}" init --quiet --bare "${T}/sshroot/team/it's!.git"
"${GIT}" -C "${s}" remote set-url origin "ssh://git@git.example.com:2222/team/it's!.git"
expect "放行的 ssh 路径带 ' 与 !：按 git 的 sq_quote 引好，落到对方仓" env GIT_SSH_COMMAND="${T}/sshbin/ssh" PATH="${UP}" "${GIT}" -C "${s}" push --no-verify origin HEAD:refs/heads/main
expect "带引号路径的仓收到提交" test -n "$("${GIT}" --git-dir="${T}/sshroot/team/it's!.git" rev-parse --verify -q main)"
out="$(cd "${s}" && printf 'capabilities\nconnect git-upload-pack\n' | GIT_SSH_COMMAND="${T}/sshbin/ssh" "${T}/libexec/git-remote-gitgator" origin ssh://git@git.example.com:2222/team/s.git 2>&1)" &&
  ko "放行分支接了 git-upload-pack" || { grep -qF -- "$(M remote.main.4 git-upload-pack)" <<< "${out}" && ok "放行分支只接 git-receive-pack" || ko "upload-pack 拒因不对：${out}"; }
"${GIT}" -C "${s}" remote set-url origin git@gh.example.com:alice/s.git
out="$(env GIT_SSH_COMMAND="${T}/sshbin/ssh" PATH="${UP}" "${GIT}" -C "${s}" push --no-verify origin HEAD:refs/heads/main 2>&1)" && ko "SSH 别名指到 GitHub 却走了放行" ||
  { grep -qF -- "$(M remote.route.8 gh.example.com github.com)" <<< "${out}" && ok "pass_hosts 的 SSH 别名实际连 github.com：拒" || ko "SSH 别名拒因不对：${out}"; }
# 校验与实际连接用 git 会用的同一条 ssh 命令：同一个地址，默认配置下放行，GIT_SSH_COMMAND 带的 -F 把它指到 GitHub 就拒
printf 'Host git.example.com\n  HostName github.com\n' > "${T}/ssh_config_gh"
"${GIT}" -C "${s}" remote set-url origin ssh://git@git.example.com:2222/team/s.git
expect "默认 ssh 配置：git.example.com 放行" test "$(cd "${s}" && "${T}/libexec/git-remote-gitgator" --route ssh://git@git.example.com:2222/team/s.git | cut -f1)" = pass
out="$(env GIT_SSH_COMMAND="${T}/sshbin/ssh -F ${T}/ssh_config_gh" PATH="${UP}" "${GIT}" -C "${s}" push --no-verify origin HEAD:refs/heads/main 2>&1)" && ko "GIT_SSH_COMMAND 的 -F 指到 GitHub 却放行了" ||
  { grep -qF -- "$(M remote.route.8 git.example.com github.com)" <<< "${out}" && ok "GIT_SSH_COMMAND -F 指到 GitHub：按实际连接的配置拒" || ko "-F 拒因不对：${out}"; }
out="$(env -u GIT_SSH_COMMAND PATH="${UP}" "${GIT}" -c core.sshCommand="${T}/sshbin/ssh -F ${T}/ssh_config_gh" -C "${s}" push --no-verify origin HEAD:refs/heads/main 2>&1)" && ko "core.sshCommand 的 -F 指到 GitHub 却放行了" ||
  { grep -qF -- "$(M remote.route.8 git.example.com github.com)" <<< "${out}" && ok "core.sshCommand -F 指到 GitHub：拒" || ko "core.sshCommand 拒因不对：${out}"; }
out="$(env GIT_SSH_COMMAND=/usr/bin/true PATH="${UP}" "${GIT}" -C "${s}" push --no-verify origin HEAD:refs/heads/main 2>&1)" && ko "非 ssh 命令也放行了" ||
  { grep -Eq -- "$(R remote.route.6 '.*' git.example.com)" <<< "${out}" && ok "git 用的 SSH 命令不是 ssh 族：拒" || ko "非 ssh 命令拒因不对：${out}"; }
# SSH 命令不经 shell：带引号 / 元字符的拒；拒因与 --route 只说来源，不回显值（值里放一枚假凭据）
for v in "${T}/sshbin/ssh -o 'ProxyCommand=nc fakesecret-A %h %p'" "${T}/sshbin/ssh -i x;echo fakesecret-A" "${T}/sshbin/ssh -o User=\$(echo fakesecret-A)"; do
  out="$(env GIT_SSH_COMMAND="${v}" PATH="${UP}" "${GIT}" -C "${s}" push --no-verify origin HEAD:refs/heads/main 2>&1)" && ko "带引号或元字符的 SSH 命令放行了：${v}" ||
    { grep -Eq -- "$(R remote.route.5 GIT_SSH_COMMAND '.*')" <<< "${out}" && ! grep -q fakesecret <<< "${out}" &&
      ok "SSH 命令带引号或元字符：拒，拒因不回显值（${v##* -}）" || ko "引号或元字符处理不对：${out}"; }
done
"${GIT}" -C "${s}" config core.sshCommand "${T}/sshbin/ssh"$'\n' # 值末尾带换行：要按约定拒，不能被读值吃掉
out="$(env -u GIT_SSH_COMMAND PATH="${UP}" "${GIT}" -C "${s}" push --no-verify origin HEAD:refs/heads/main 2>&1)" && ko "core.sshCommand 末尾带换行仍放行" ||
  { grep -Eq -- "$(R remote.route.5 core.sshCommand '.*')" <<< "${out}" && ok "core.sshCommand 末尾带换行：拒" || ko "末尾换行拒因不对：${out}"; }
"${GIT}" -C "${s}" config core.sshCommand "/usr/bin/true fakesecret-B"
out="$(cd "${s}" && env -u GIT_SSH_COMMAND "${T}/libexec/git-remote-gitgator" --route ssh://git@git.example.com:2222/team/s.git 2>&1)"
"${GIT}" -C "${s}" config --unset core.sshCommand
grep -Eq -- "$(R remote.route.6 core.sshCommand '.*')" <<< "${out}" && ! grep -q fakesecret <<< "${out}" && ok "--route：core.sshCommand 不是 ssh 时只报来源，不回显值" || ko "--route 回显了配置值：${out}"
out="$(env GIT_SSH_COMMAND="/usr/bin/true fakesecret-B" PATH="${UP}" "${GIT}" -C "${s}" push --no-verify origin HEAD:refs/heads/main 2>&1)"
grep -Eq -- "$(R remote.route.6 GIT_SSH_COMMAND '.*')" <<< "${out}" && ! grep -q fakesecret <<< "${out}" && ok "推送拒因：GIT_SSH_COMMAND 不是 ssh 时只报来源，不回显值" || ko "推送拒因回显了配置值：${out}"
"${GIT}" -C "${s}" remote set-url origin http://127.0.0.1:9/team/x.git
out="$(send "${s}" HEAD:refs/heads/main 2>&1)"
grep -Eq -- "$(R remote.fail.1)" <<< "${out}" && ko "pass_hosts 的 http 被 gitGator 拒：${out}" ||
  { grep -Eiq '127\.0\.0\.1|connect' <<< "${out}" && ok "pass_hosts 的 http 交给 git-remote-https（这里连不上是预期）" || ko "http 放行结果不对：${out}"; }
"${GIT}" -C "${s}" remote set-url origin git@gitlab.com:team/x.git
out="$(send "${s}" HEAD:refs/heads/main 2>&1)" && ko "放行名单外的 host 被放行" || { grep -qF -- "$(M remote.route.10 gitlab.com)" <<< "${out}" && ok "放行名单外的 host 被拒并提示加 pass_hosts" || ko "拒因不对：${out}"; }

echo "== 公开仓：关键字与密钥、身份"
kw=secretcorp
c="$(client alice/pub-repo)"
commit "${c}" a.txt hello
expect "干净提交转推" send "${c}" HEAD:refs/heads/main
expect "上游与网关同为该提交" test "$(up alice/pub-repo main)" = "$("${GIT}" -C "${c}" rev-parse HEAD)" -a "$(gw alice/pub-repo main)" = "$("${GIT}" -C "${c}" rev-parse HEAD)"
before="$(up alice/pub-repo main)"
commit "${c}" kw.txt "${kw}"
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "公开仓关键字被放行" || { grep -q 'kw:' <<< "${out}" && ok "公开仓关键字被网关拒（客户端未跑 hook）" || ko "拒因不对：${out}"; }
expect "拦截信息写明可见性来源" grep -qF -- "$(M scan.vis.public)" <<< "${out}"
expect "被拒后上游与网关都没动" test "$(up alice/pub-repo main)" = "${before}" -a "$(gw alice/pub-repo main)" = "${before}"
"${GIT}" -C "${c}" reset --quiet --hard HEAD~1
commit "${c}" kw2.txt "${kw} # push-scan:allow"
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "服务端认了行内 push-scan:allow" || { grep -q 'kw:' <<< "${out}" && ok "服务端不认行内 push-scan:allow" || ko "行内标记拒因不对：${out}"; }
"${GIT}" -C "${c}" reset --quiet --hard HEAD~1
commit "${c}" b.txt bad "mallory <mallory@example.com>"
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "错误身份被放行" || { grep -q 'author / committer' <<< "${out}" && ok "错误身份被拒并给修正命令" || ko "拒因不对：${out}"; }
"${GIT}" -C "${c}" reset --quiet --hard HEAD~1

echo "== allow：拦截输出给可复制的 allow add；登记、去重、校验；activate 后只放过那个路径"
commit "${c}" "${kw}.txt" clean
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "文件名带关键字被放行" || { grep -qF -- "$(M scan.allow_hint_none)" <<< "${out}" && ! grep -q 'allow add' <<< "${out}" && ok "只命中文件名与提交说明：说明 allow 放不了，不给命令" || ko "文件名命中的提示不对：${out}"; }
"${GIT}" -C "${c}" reset --quiet --hard HEAD~1
mkdir -p "${c}/fixtures" && commit "${c}" fixtures/kw.txt "${kw}"
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "fixtures 关键字被放行" || true
cmd="$(sed -n 's/^remote: *\(bin\/gitgator allow add .*\)$/\1/p; s/^ *\(bin\/gitgator allow add .*\)$/\1/p' <<< "${out}" | sed "s/[[:space:]]*\$//" | head -1)"
[[ ${cmd} == "bin/gitgator allow add github.com/alice/pub-repo fixtures/kw.txt kw:${kw}" ]] && ok "拦截输出给出可复制的 allow add 命令" || ko "allow add 命令不对：${cmd:-（无）}｜${out}"
expect "仓不是 github.com/<owner>/<repo> 拒" not "${cli}" allow add alice/pub-repo fixtures/kw.txt "kw:${kw}"
expect "路径含空白拒" not "${cli}" allow add github.com/alice/pub-repo "a b" "kw:${kw}"
expect "规则不是 kw: / secret: 拒" not "${cli}" allow add github.com/alice/pub-repo fixtures/kw.txt "${kw}"
expect "格式不对时 allow 文件不变" test -z "$(grep -F 'fixtures/kw.txt' "${T}/config/allow")"
out="$("${cli}" ${cmd#bin/gitgator } -m "测试夹具" 2>&1)"
grep -qF -- "$(M gg.cmd_allow.10 "github.com/alice/pub-repo fixtures/kw.txt kw:${kw}" "${T}/config/allow")" <<< "${out}" && grep -q 'activate [0-9a-f]*$' <<< "${out}" &&
  ok "allow add：登记并跑 update，给出 activate 命令" || ko "allow add 输出不对：${out}"
expect "说明写成带日期的注释，紧挨在条目上一行" test "$(grep -B1 -F 'fixtures/kw.txt' "${T}/config/allow" | head -1)" = "# $(date +%F) 测试夹具"
out="$("${cli}" allow add GitHub.com/Alice/pub-repo fixtures/kw.txt "kw:${kw}" 2>&1)"
expect "同一条（仓名大小写不同）不重复登记" test "$(grep -cF 'fixtures/kw.txt' "${T}/config/allow")" = 1
expect "allow 列出：未 activate 的标待 activate" grep -qF -- "$(M gg.cmd_allow.9 "github.com/alice/pub-repo fixtures/kw.txt kw:${kw}")" <<< "$("${cli}" allow 2>&1)"
h="$("${cli}" update WORKTREE 2>&1 | sed -n 's/.*activate \([0-9a-f]*\)$/\1/p')" && "${cli}" activate "${h}" > /dev/null 2>&1
expect "activate 后 allow 列出：已生效" grep -qF -- "$(M gg.cmd_allow.8 "github.com/alice/pub-repo fixtures/kw.txt kw:${kw}")" <<< "$("${cli}" allow 2>&1)"
expect "activate 后该路径的关键字放行" send "${c}" HEAD:refs/heads/main
commit "${c}" kw3.txt "other ${kw}" # 换一行内容：目的地已有的原样行不报
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "放行范围外的路径也被放行" || ok "别的路径照拦"
"${GIT}" -C "${c}" reset --quiet --hard HEAD~1

u="$(client Alice/Pub-Repo)" # 仓名大小写与 owners、缓存仓不同：判定按小写，显示保留原样
commit "${u}" case.txt "${kw}"
out="$(send "${u}" HEAD:refs/heads/case 2>&1)" && ko "大小写不同的仓名绕过了扫描" ||
  { grep -qF "bin/gitgator allow add github.com/Alice/Pub-Repo case.txt kw:${kw}" <<< "${out}" && ok "拦截输出的 allow add 保留仓名原大小写" || ko "allow add 仓名大小写不对：${out}"; }
expect "网关日志记仓名原大小写" grep -qF '"repo":"Alice/Pub-Repo"' "${T}/log/push.jsonl"
"${cli}" allow add github.com/Alice/Pub-Repo case.txt "kw:${kw}" > /dev/null 2>&1
expect "allow 列出保留登记时的大小写" grep -qF -- "$(M gg.cmd_allow.9 "github.com/Alice/Pub-Repo case.txt kw:${kw}")" <<< "$("${cli}" allow 2>&1)"

echo "== 私有仓：关键字豁免、密钥照拦"
p="$(client beta-org/priv-repo)"
commit "${p}" kw.txt "${kw}"
expect "私有仓关键字放行" send "${p}" HEAD:refs/heads/main
commit "${p}" key.txt "AKIA$(printf 'Q%.0s' {1..16})"
out="$(send "${p}" HEAD:refs/heads/main 2>&1)" && ko "私有仓密钥被放行" || { grep -q 'secret:aws' <<< "${out}" && ok "私有仓密钥被拒" || ko "密钥拒因不对：${out}"; }
"${GIT}" -C "${p}" reset --quiet --hard HEAD~1

echo "== 推送日志：网关与 helper 各记一行，脱敏"
gl="${T}/log/push.jsonl" rl="${T}/.local/state/gitgator/route.jsonl"
line() { grep -F -- "$1" "$2" | grep -F -- "$3" | grep -F -- "$4" | grep -qF -- "$5"; } # line <a> <文件> <b> <c> <d>：同一行四个子串都在
expect "网关日志：干净提交放行、转推成功、记提交数" line '"repo":"alice/pub-repo"' "${gl}" '"verdict":"allow"' '"forward":"ok"' '"commits":"1"'
expect "网关日志：公开仓关键字被拒，停在 scan，命中只记 keyword 类别与位置" line '"repo":"alice/pub-repo"' "${gl}" '"stage":"scan"' '"verdict":"deny"' '"keyword kw.txt'
expect "网关日志：错误身份停在 identity" line '"repo":"alice/pub-repo"' "${gl}" '"stage":"identity"' '"verdict":"deny"' '"ref":["refs/heads/main"]'
expect "网关日志：私有仓密钥记规则名与可见性" line '"repo":"beta-org/priv-repo"' "${gl}" '"secret:aws key.txt' '"vis":"private"' '"verdict":"deny"'
! grep -qE "${kw}|AKIA|@example\.com|token" "${gl}" "${rl}" && ok "日志不含关键词、密钥原文、邮箱、令牌" || ko "日志含敏感内容：$(grep -E "${kw}|AKIA|@example\.com|token" "${gl}" "${rl}")"
expect "分流日志：经网关" line '"route":"gateway"' "${rl}" '"repo":"alice/pub-repo"' '"host":"github.com"' '"ts":"'
expect "分流日志：放行（host 与仓路径）" line '"route":"pass"' "${rl}" '"host":"git.example.com"' '"repo":"team/s"' '"ts":"'
expect "分流日志：拒推带拒因" line '"route":"refuse"' "${rl}" '"host":"gitlab.com"' '"reason":' '"repo":"team/x"'
out="$("${cli}" log 3 2>&1)" && test "$(grep -c '^20[0-9][0-9]-' <<< "${out}")" = 3 && grep -qF -- "$(M gg.log_where "${gl}" "${rl}")" <<< "${out}" &&
  ok "log 3：先报两份日志位置，再打最近 3 条" || ko "log 输出不对：${out}"
out="$("${cli}" log x 2>&1)" && ko "log 收了非数字" || { grep -qF -- "$(M gg.cmd_log.1 x)" <<< "${out}" && ok "log 条数不是数字：拒" || ko "log 拒因不对：${out}"; }
cp "${gl}" "${T}/push.jsonl.keep" && : > "${gl}"
out="$("${cli}" doctor 2>&1)" && ko "有经网关的分流却没有网关日志，doctor 仍通过" || { grep -qF -- "$(M gg.cmd_doctor.22 "${gl}")" <<< "${out}" && ok "doctor：7 天内分流到网关但网关日志为空 → FAIL" || ko "doctor 日志检查不对：${out}"; }
cp "${T}/push.jsonl.keep" "${gl}" && rm -f "${T}/push.jsonl.keep"
d="$(mktemp -d)" && head -c 5300000 /dev/zero | tr '\0' x > "${d}/big.jsonl" && /usr/bin/perl "${T}/libexec/gitgator-log.pl" "${d}/big.jsonl" route=pass &&
  test -s "${d}/big.jsonl.1" && test "$(wc -l < "${d}/big.jsonl")" -eq 1 && ok "日志过 5 MB：先轮转成 .1，再写新文件" || ko "日志轮转不对：$(ls -l "${d}")"
rm -rf "${d}"

echo "== visibility：经网关（带网关令牌）查，与推送时同一个判断"
out="$("${cli}" visibility beta-org/priv-repo 2>&1)"
expect "visibility 私有" grep -qxF -- "$(M gg.cmd_visibility.3 beta-org/priv-repo)" <<< "${out}"
expect "visibility 私有：不查关键字" grep -qxF -- "$(M gg.cmd_visibility.7)" <<< "${out}"
v="${T}/c-vis"
"${GIT}" -c init.defaultBranch=main init --quiet "${v}" && "${GIT}" -C "${v}" remote add origin git@github.com:alice/pub-repo.git
out="$(cd "${v}" && "${cli}" visibility 2>&1)"
expect "visibility 不带参数取当前目录 origin：公开" grep -qxF -- "$(M gg.cmd_visibility.4 alice/pub-repo)" <<< "${out}"
expect "visibility 公开：查关键字" grep -qxF -- "$(M gg.cmd_visibility.8)" <<< "${out}"
out="$("${cli}" visibility alice/flaky-repo 2>&1)"
expect "visibility 查不到：按公开处理" grep -qxF -- "$(M gg.cmd_visibility.5 alice/flaky-repo)" <<< "${out}"
"${cli}" visibility '../x' > /dev/null 2>&1 && ko "visibility 收了非法仓名" || ok "visibility 拒非法仓名"
for bad in evil-org/x alice/.hidden alice/.. "alice/a b"; do
  "${cli}" visibility "${bad}" > /dev/null 2>&1 && ko "visibility 收了 ${bad}" || ok "visibility 拒 ${bad}（不合法或 owner 不在 owners）"
done
out="$("${T}/libexec/gitgator-serve" visibility alice/pub-repo 2>&1)" && ko "serve 收了不带 github.com/ 的仓标识" || ok "serve 只认 github.com/<owner>/<repo>"

echo "== 关键字表：word: 后为空，update 拒"
cp "${T}/config/keywords" "${T}/config/keywords.bak"
printf 'secretcorp\nword:\n' >> "${T}/config/keywords"
out="$("${cli}" update WORKTREE 2>&1)" && ko "word: 为空仍生成 policy" || { grep -qF -- "$(M gg.stage_files.6 5)" <<< "${out}" && ok "word: 为空：update 指出行号并拒" || ko "word: 为空拒因不对：${out}"; }
mv "${T}/config/keywords.bak" "${T}/config/keywords"

echo "== GitHub 领先（网页直改）：网关先刷新缓存，客户端按 GitHub 当前 refs 拒"
o="${T}/other"
"${GIT}" clone --quiet "${T}/github/alice/pub-repo.git" "${o}"
commit "${o}" other.txt "${kw}" && "${GIT}" -C "${o}" send-pack --quiet "${T}/github/alice/pub-repo.git" HEAD:refs/heads/main # 模拟网页直改 GitHub，不经网关
commit "${c}" mine.txt y
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "落后时被放行" || { grep -Eq 'fetch first|non-fast-forward' <<< "${out}" && ok "GitHub 领先：拒并提示先拉取" || ko "拒因不对：${out}"; }
"${GIT}" -C "${c}" fetch --quiet "${T}/github/alice/pub-repo.git" main && "${GIT}" -C "${c}" rebase --quiet FETCH_HEAD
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

echo "== 部件缺失即拒"
for part in policy/keywords policy/identity hooks/pre-receive push-scan.pl; do
  mv "${T}/libexec/${part}" "${T}/libexec/${part}.bak"
  out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "缺 ${part} 仍放行" || { grep -qF -- "$(M serve.main.6 "${part}")" <<< "${out}" && ok "缺 ${part} 拒收" || ko "缺 ${part} 拒因不对：${out}"; }
  mv "${T}/libexec/${part}.bak" "${T}/libexec/${part}"
done
"${GIT}" --git-dir="${T}/home/repos/github.com/alice/pub-repo.git" config --unset core.hooksPath
out="$(send "${c}" HEAD:refs/heads/main 2>&1)" && ko "hooksPath 未钉仍放行" || { grep -Eq -- "$(R serve.main.8 '.*' '.*')" <<< "${out}" && ok "网关仓 hooksPath 未钉住即拒" || ko "hooksPath 拒因不对：${out}"; }
"${GIT}" --git-dir="${T}/home/repos/github.com/alice/pub-repo.git" config core.hooksPath "${T}/libexec/hooks"

echo "== refuse_remote_hosts（helper 判）、绕过改写的推送地址（check 报）"
m="$(client alice/mixed)"
"${GIT}" -C "${m}" remote add work git@CODE.example.com:team/mixed.git
commit "${m}" a.txt hi
out="$(send "${m}" HEAD:refs/heads/main 2>&1)" && ko "混合仓推 GitHub 被放行" || { grep -q 'refuse_remote_hosts' <<< "${out}" && ok "有 refuse_remote_hosts 主机 remote 的仓拒推 GitHub（不分大小写）" || ko "混合仓拒因不对：${out}"; }
"${GIT}" -C "${m}" remote remove work
"${GIT}" -C "${m}" config remote.origin.pushurl https://x-access-token:tok123@github.com/alice/mixed.git
out="$("${cli}" doctor 2>&1)" && ko "显式 pushurl 没被 check 报出" || { grep -qF -- "$(M gg.cmd_doctor.10 "${m}" origin https://github.com/alice/mixed.git '')" <<< "${out}" && ok "显式 pushurl 绕开改写：check 报出" || ko "check 输出不对：${out}"; }
grep -q 'tok123' <<< "${out}" && ko "check 打印了 remote URL 里的 userinfo：${out}" || ok "check 打印 remote URL 前去掉 userinfo"
"${GIT}" -C "${m}" config remote.origin.pushurl git@code.example.com:team/mixed.git # pass_hosts 不受 pushInsteadOf 改写，本来就该原样推
out="$("${cli}" doctor 2>&1)" && ok "显式 pushurl 指向 pass_hosts：check 不报 FAIL" || ko "pass_hosts 的显式 pushurl 被误报：${out}"
"${GIT}" -C "${m}" config remote.origin.pushurl git@other.invalid:team/mixed.git # 既不是 github.com 也不在 pass_hosts：helper 会拒推
out="$("${cli}" doctor 2>&1)" && ko "指向拒推主机的显式 pushurl 过了 check" || { grep -qF -- "$(M gg.route_label.7)" <<< "${out}" && ok "显式 pushurl 指向拒推主机：check 报 FAIL 并标拒推" || ko "拒推主机标签不对：${out}"; }
"${GIT}" -C "${m}" config --unset remote.origin.pushurl
expect "去掉 pushurl 后 check ok" "${cli}" doctor
"${GIT}" -C "${m}" config user.email someone@corp.example # 仓内身份覆盖了全局：真提交会被网关拒
out="$("${cli}" doctor 2>&1)" && ko "身份与网关不符没被 check 报出" || { grep -qF -- "$(M gg.ident_check.2 "${m}" 'alice <someone@corp.example>' "${ME}")" <<< "${out}" && ok "check：GitHub 仓的提交身份与网关不符报 FAIL" || ko "身份不符输出不对：${out}"; }
expect "身份不符附修法" grep -qF -- "$(M gg.ident_check.3 alice alice@users.noreply.github.com)" <<< "${out}"
"${GIT}" -C "${m}" remote set-url origin git@code.example.com:team/mixed.git # 只推放行 host 的仓：身份不归网关管
expect "非 GitHub 仓的身份不查" "${cli}" doctor
"${GIT}" -C "${m}" remote set-url origin git@github.com:alice/mixed.git
"${GIT}" -C "${m}" config --unset user.email
expect "仓内身份去掉后 check ok" "${cli}" doctor
bc="${T}/work/broken-config" && "${GIT}" init --quiet "${bc}" && printf '[remote "origin"\n' >> "${bc}/.git/config" # 配置坏了：列 remote 出错
out="$("${cli}" doctor 2>&1)" && ko "本地仓读出错仍 check ok" || { grep -qF -- "$(M gg.cmd_doctor.9 "$(M gg.repo_routes.1 "${bc}" '')")" <<< "${out}" && ok "check：列 remote / 读推送地址出错报 FAIL" || ko "枚举出错拒因不对：${out}"; }
rm -rf "${bc}"
mv "${T}/home/.gh-auth-header" "${T}/home/.gh-auth-header.away"
out="$("${cli}" doctor 2>&1)" && ko "缺写 PAT 认证头仍 check ok" || { grep -Eq -- "FAIL $(R check.main.4 '.*')" <<< "${out}" && ok "check：缺写 PAT 认证头报 FAIL" || ko "缺认证头拒因不对：${out}"; }
mv "${T}/home/.gh-auth-header.away" "${T}/home/.gh-auth-header"

echo "== config 严格解析"
cfg() { cat > "${T}/config/config" && printf 'lang = %s\n' "${GG_LANG}" >> "${T}/config/config"; } # 写一份测试 config，带当前语言
cp "${T}/config/config" "${T}/config/config.bak"
printf 'identity = x <a@b>; touch %s/pwned\n' "${T}" >> "${T}/config/config"
out="$("${cli}" doctor 2>&1)" && ko "注入式 identity 被接受" || { grep -Eq -- "$(R gg.load_config.4 identity '.*')" <<< "${out}" && ok "identity 取值按白名单校验" || ko "identity 拒因不对：${out}"; }
printf 'owners = alice\n$(touch %s/pwned) = 1\n' "${T}" | cfg
out="$("${cli}" doctor 2>&1)" && ko "非法行被接受" || { grep -Eq -- "$(L gg.load_config.2)" <<< "${out}" && ok "非 key = value 行直接拒" || ko "非法行拒因不对：${out}"; }
expect "config 内容从不被执行" test ! -e "${T}/pwned"
printf 'owners = alice\nlogin = alice\nidentity = a | b <a@b.c>\n' | cfg
out="$("${cli}" doctor 2>&1)" && ko "含 | 的 identity 被接受" || { grep -Eq -- "$(R gg.load_config.4 identity '.*')" <<< "${out}" && ok "identity 拒绝服务端分隔符 |" || ko "| 拒因不对：${out}"; }
printf 'owners = alice\nlogin = alice\nidentity = %s\nscan_root = ~other\n' "${ME}" | cfg
out="$("${cli}" doctor 2>&1)" && ko "~other 被接受" || { grep -Eq -- "$(R gg.load_config.4 scan_root '.*')" <<< "${out}" && ok "scan_root 只认 ~、~/… 或绝对路径" || ko "~other 拒因不对：${out}"; }
for p in '*.com' 'GITHUB.COM'; do
  printf 'owners = alice\nlogin = alice\nidentity = %s\npass_hosts = gitlab.com %s\n' "${ME}" "${p}" | cfg
  out="$("${cli}" doctor 2>&1)" && ko "pass_hosts ${p} 能匹配 github.com 却被接受" || { grep -Eq -- "$(R gg.load_config.7 '.*')" <<< "${out}" && ok "pass_hosts ${p} 匹配 github.com：拒" || ko "${p} 拒因不对：${out}"; }
done
for p in gitlab.com/x 'git?ub.com' 'a.*.com'; do
  printf 'owners = alice\nlogin = alice\nidentity = %s\npass_hosts = %s\n' "${ME}" "${p}" | cfg
  out="$("${cli}" doctor 2>&1)" && ko "pass_hosts ${p} 被接受" || { grep -Eq -- "$(R gg.load_config.4 pass_hosts '.*')" <<< "${out}" && ok "pass_hosts ${p}：只认主机名或 *. 前缀" || ko "pass_hosts 拒因不对：${out}"; }
done
printf 'owners = alice\nlogin = alice\nidentity = %s\npass_hosts =\n' "${ME}" | cfg
out="$("${cli}" doctor 2>&1)"; grep -Eq -- "$(R gg.load_config.4 '.*' '.*')|$(L gg.load_config.2)" <<< "${out}" && ko "pass_hosts 空值被拒：${out}" || ok "pass_hosts 空值 = 不放行任何 host"
printf 'owners = alice\nlogin =\nidentity = %s\n' "${ME}" | cfg
out="$("${cli}" doctor 2>&1)" && ko "login 空值被接受" || { grep -Eq -- "$(R gg.load_config.4 login '.*')" <<< "${out}" && ok "其他键空值仍拒" || ko "login 空值拒因不对：${out}"; }
printf 'owners = alice\nlogin = alice\nidentity = %s\ncanary = mallory/c\n' "${ME}" | cfg
out="$("${cli}" doctor 2>&1)" && ko "owners 外的 canary 被接受" || { grep -Eq -- "$(R gg.load_config.8 '.*')" <<< "${out}" && ok "canary 只认 owners 里的" || ko "canary 拒因不对：${out}"; }
printf 'owners = alice\nlogin = alice\nidentity = %s\ncanary = alice/a ALICE/b\n' "${ME}" | cfg
out="$("${cli}" doctor 2>&1)" && ko "一个 owner 两个 canary 被接受" || { grep -Eq -- "$(R gg.load_config.9 '.*')" <<< "${out}" && ok "一个 owner 只认一个 canary" || ko "canary 拒因不对：${out}"; }
mv "${T}/config/config.bak" "${T}/config/config"

echo "== update / activate 的哈希门"
h="$("${cli}" update WORKTREE 2>&1 | sed -n 's/.*activate \([0-9a-f]*\)$/\1/p')"
[[ -n ${h} ]] && ok "update 给出清单哈希" || ko "update 没给出哈希"
echo '# tampered' >> "${TMPDIR}/gitgator-stage.${h}/policy/keywords"
"${cli}" activate "${h}" 2> /dev/null && ko "导出后被改仍激活" || ok "导出后被改：哈希不符拒绝激活"
rm -rf "${TMPDIR}/gitgator-stage.${h}"
h="$("${cli}" update WORKTREE 2>&1 | sed -n 's/.*activate \([0-9a-f]*\)$/\1/p')"
ln -s "${T}/evil" "${TMPDIR}/gitgator-stage.${h}/hooks/post-receive"
out="$("${cli}" activate "${h}" 2>&1)" && ko "暂存区加链接后仍激活" || { grep -qF -- "$(M gg.activate_from.1)" <<< "${out}" && ok "暂存区加链接（哈希不覆盖）：拒绝激活" || ko "链接拒因不对：${out}"; }
expect "libexec 里没有被塞进的 hook" test ! -e "${T}/libexec/hooks/post-receive" -a ! -L "${T}/libexec/hooks/post-receive"
rm -rf "${TMPDIR}/gitgator-stage.${h}"
"${cli}" update WORKTREE > /dev/null 2>&1
h="$("${cli}" update WORKTREE 2>&1 | sed -n 's/.*activate \([0-9a-f]*\)$/\1/p')"
expect "同一版本重跑 update：暂存区里没有嵌套的上一次目录" test -z "$(find "${TMPDIR}/gitgator-stage.${h}" -mindepth 1 -maxdepth 1 -name 'gitgator-stage.*')"
"${cli}" activate "${h}" > /dev/null 2>&1 && ok "重跑 update 后的哈希能激活" || ko "重跑 update 后激活失败"

echo "== 执行链校验（本机真实系统路径）"
# 系统路径用产品里的 scan 函数原样核（整条链要 root 所有的 libexec 才走得到这一步，测试账号建不出）
eval "$(sed -n '/^scan() {/,/^}/p' "${here}/../libexec/gitgator-chain")"
core="$("${GIT}" --exec-path)"
out="$(scan "${GIT}" "${core}/git-remote-https" "${core}/git-credential-store" "${core}/git-receive-pack" "${core}/git-upload-pack" /usr/bin/curl /usr/bin/perl /bin/bash /usr/bin/env /usr/bin/awk)"
[[ -z ${out} ]] && ok "CommandLineTools git、helper、curl、perl、bash 整链 root 所有不可写" || ko "系统执行链有可写路径：${out}"
echo "== 执行链先核文案加载器、过了才加载（加载器可写时拒因是固定双语、不经 msg）"
mkdir -p "${T}/chainlib/hooks" "${T}/chainlib/policy" "${T}/chainlib/i18n"
printf 'GG_GIT=%s\n' "${GIT}" > "${T}/chainlib/conf"
cp "${here}/../libexec/i18n.pl" "${T}/chainlib/" && cp "${here}/../libexec/i18n/zh" "${here}/../libexec/i18n/en" "${T}/chainlib/i18n/"
printf 'touch %q\n' "${T}/chain-loaded" > "${T}/chainlib/i18n.sh" # 被加载就留下标记
out="$(/bin/bash "${here}/../libexec/gitgator-chain" "${T}/chainlib" 2>&1)"
expect "加载器可写：执行链 exit 2" test "$(/bin/bash "${here}/../libexec/gitgator-chain" "${T}/chainlib" > /dev/null 2>&1; echo $?)" = 2
expect "加载器可写：拒因是权限（i18n.pl）" grep -qxF "gitGator: ${T}/chainlib/i18n.pl 权限不对 / bad permissions" <<< "${out}"
expect "加载器文件都在：拒因不是缺失" test "$(grep -c 'missing' <<< "${out}")" = 0
expect "加载器在校验前没被加载" test ! -e "${T}/chain-loaded"
expect "policy/lang 不在：不列为不满足" test "$(grep -c 'policy/lang' <<< "${out}")" = 0
echo zh > "${T}/chainlib/policy/lang"
out="$(/bin/bash "${here}/../libexec/gitgator-chain" "${T}/chainlib" 2>&1)"
expect "policy/lang 在：照样核权限" grep -qxF "gitGator: ${T}/chainlib/policy/lang 权限不对 / bad permissions" <<< "${out}"
rm "${T}/chainlib/i18n.pl"
out="$(/bin/bash "${here}/../libexec/gitgator-chain" "${T}/chainlib" 2>&1)"
expect "加载器缺文件：固定双语的缺失拒因" grep -qxF "gitGator: ${T}/chainlib/i18n.pl 缺失 / missing" <<< "${out}"
expect "加载器缺文件时也没被加载" test ! -e "${T}/chain-loaded"

echo "== 第 4 步复用已有的 gitgator 用户前，按 uninstall 同一套判据核归属，再核家目录（不是链接、属主、700）"
gg_user "${T}" Someone
out="$("${cli}" install 4 2>&1)" && ko "属性对不上的同名用户被复用" || { grep -Eq -- "$(L gg.stage4.6)$(L gg.gg_user_check.4)Someone" <<< "${out}" && ok "install 4：属性对不上的同名用户不复用" || ko "同名用户拒因不对：${out}"; }
gg_user "${T}" && chmod 755 "${T}/home"
out="$("${cli}" install 4 2>&1)" && ko "家目录 755 也复用了" || { grep -Eq -- "$(L gg.stage4.5)$(R gg.gg_home_ok.4 "${T}/home" '[0-9]* 755' '.*')" <<< "${out}" && ok "install 4：家目录不是 700 就停" || ko "家目录权限拒因不对：${out}"; }
chmod 700 "${T}/home" && mv "${T}/home" "${T}/home.real" && ln -s "${T}/home.real" "${T}/home"
out="$("${cli}" install 4 2>&1)" && ko "家目录是链接也复用了" || { grep -qF -- "$(M gg.gg_home_ok.1 "${T}/home")" <<< "${out}" && ok "install 4：家目录是链接就停" || ko "家目录链接拒因不对：${out}"; }
rm "${T}/home" && mv "${T}/home.real" "${T}/home"
expect "install 4：归属对、家目录 700 才复用" "${cli}" install 4
rm -f "${T}/dscl/Users/gitgator"

echo "== uninstall：--dry-run 只列不做；真跑逐项认归属再删，删的正是 dry-run 列的"
"${GIT}" config --file "${T}/.gitconfig" --get url.gitgator::git@.pushInsteadOf > /dev/null && ok "卸载前改写在" || ko "卸载前改写不在"
gg_user "${T}" && gg_sudoers "${T}"
echo github_pat_ro-gone-org > "${T}/keychain/gitgator-gh-read/gone-org" # 不在 config 的 owners 里，也要删
mkdir -p "${T}/home/pending-revoke" # 写 PAT 的认证头（测试值）：已在网页删掉，核得到 401
printf 'Authorization: token revoked-current\n' > "${T}/home/.gh-auth-header" && printf 'Authorization: token revoked-old\n' > "${T}/home/pending-revoke/1.header"
# 旧版 add 接入留下的写前快照：uninstall 按它恢复 origin
old="${T}/work/old"
"${GIT}" -c init.defaultBranch=main init --quiet "${old}"
legacy() { # legacy <仓目录> <owner/repo>：照旧版 add 改 origin
  "${GIT}" -C "$1" remote add origin "file://${T}/home/repos/$2.git"
  "${GIT}" -C "$1" config remote.origin.receivepack "cd / && sudo -n -u gitgator ${T}/libexec/gitgator-serve receive"
  "${GIT}" -C "$1" config remote.origin.uploadpack "cd / && sudo -n -u gitgator ${T}/libexec/gitgator-serve upload"
}
legacy "${old}" alice/old
mkdir -p "${T}/state/repos"
printf 'dir\t%s\n=remote.origin.url\tgit@github.com:alice/old.git\n-remote.origin.pushurl\n-remote.origin.receivepack\n-remote.origin.uploadpack\n-user.name\n' "${old}" > "${T}/state/repos/0123456789ab"
printf 'dir\t%s\n=remote.origin.url\thttps://github.com/alice/gone.git\n' "${T}/work/gone" > "${T}/state/repos/ba9876543210" # 仓已删
nosnap="${T}/work/deep/a/b/Acme-Proj" # 没有快照；深度 5 以内；带一个 .git 为文件的 worktree
"${GIT}" -c init.defaultBranch=main init --quiet "${nosnap}" && legacy "${nosnap}" acme-org/Acme-Proj
"${GIT}" -C "${nosnap}" commit --quiet --allow-empty -m base && "${GIT}" -C "${nosnap}" worktree add --quiet "${T}/work/wt" -b wt
nosnap2="${T}/work/beta" # 第二个没快照的旧版仓
"${GIT}" -c init.defaultBranch=main init --quiet "${nosnap2}" && legacy "${nosnap2}" beta-org/tool
other="${T}/work/other" # 指向别处的 file:// 与自定 receivepack：不动
"${GIT}" -c init.defaultBranch=main init --quiet "${other}"
"${GIT}" -C "${other}" remote add origin "file://${T}/elsewhere/x.git" && "${GIT}" -C "${other}" config remote.origin.receivepack my-receive-pack
fs() { find "${T}" \( -path "${T}/tmp" -o -name '*.log' \) -prune -o -print | LC_ALL=C sort; cksum "${T}/.gitconfig"; }
chmod 000 "${T}/state/repos" # 快照读不到：照样逐仓列出，按缓存仓路径推
out="$("${cli}" uninstall --dry-run 2>&1)"
grep -qF -- "$(M gg.status.will_restore)  $(M gg.legacy_one.6 "${old}" "file://${T}/home/repos/alice/old.git" https://github.com/alice/old.git "$(M gg.legacy_one.3)" '')" <<< "${out}" &&
  ok "快照读不到：有快照的仓也按缓存仓路径推、逐仓列出" || ko "快照读不到时没按路径推：${out}"
chmod 755 "${T}/state/repos"
before="$(fs)"
: > "${T}/dscl.log" && : > "${T}/sudo.log"
out="$("${cli}" uninstall --dry-run 2>&1)" && ok "uninstall --dry-run 退出 0" || ko "dry-run 失败：${out}"
expect "uninstall --dry-run 期间 sudo 替身零调用" test ! -s "${T}/sudo.log"
expect "dry-run 后文件系统与全局 gitconfig 一个字节没变" test "$(fs)" = "${before}"
expect "dry-run 只读了用户记录，没删" test -z "$(grep -v -- '-read ' "${T}/dscl.log")"
for c in "uninstall --dry-run" "install --dry-run"; do # root 身份：解析到 --dry-run 之前就读语言会经 sudo
  : > "${T}/sudo.log"
  GITGATOR_TEST_EUID=0 SUDO_USER=alice "${cli}" ${c} > /dev/null 2>&1
  expect "root 身份 ${c}：sudo 替身零调用" test ! -s "${T}/sudo.log"
  expect "root 身份 ${c}：文件系统没变" test "$(fs)" = "${before}"
done
: > "${T}/sudo.log" && GITGATOR_TEST_EUID=0 SUDO_USER=alice "${cli}" no-such-command > /dev/null 2>&1
expect "root 身份非预演读语言经 sudo 替身（反证上面的零调用断言有效）" test -s "${T}/sudo.log"
grep -qF -- "$(M gg.un_gg_home.3)" <<< "${out}" && ko "测试根里不该有读不到的项：${out}" || ok "测试根里每项都确认得了归属"
will="$(sed -nE "s/^  ($(M gg.status.will_delete)|$(M gg.status.will_restore))  //p" <<< "${out}")"
[[ -n ${will} ]] && ok "dry-run 列出 $(wc -l <<< "${will}" | tr -d ' ') 项会删" || ko "dry-run 没列出会删的项：${out}"
out="$("${cli}" uninstall 2>&1)" && ok "uninstall 退出 0" || ko "uninstall 失败：${out}"
done_="$(sed -nE "s/^  ($(M gg.status.deleted)|$(M gg.status.restored))  //p" <<< "${out}")"
expect "真跑做的项（已删 / 已还原）与 dry-run 列的逐行一致" test "${done_}" = "${will}"
grep -q "^  $(M gg.status.failed)" <<< "${out}" && ko "有失败项：${out}" || ok "没有失败项"
expect "全局 gitconfig 与安装前一字不差（你同节的 username 留着）" cmp -s "${T}/.gitconfig" "${T}/gitconfig.orig"
expect "备份已删（与原文件一致）" test ! -e "${T}/.gitconfig.gitgator-backup"
expect "旧版快照：origin 恢复、receivepack / uploadpack 去掉" test "$("${GIT}" -C "${old}" config --get remote.origin.url)" = git@github.com:alice/old.git -a -z "$("${GIT}" -C "${old}" config --get-regexp 'remote\.origin\.(receive|upload)pack')"
expect "没快照的仓：按缓存仓路径推回 https 地址（大小写照原样）、去掉 receivepack / uploadpack" test "$("${GIT}" -C "${nosnap}" config --get remote.origin.url)" = https://github.com/acme-org/Acme-Proj.git -a -z "$("${GIT}" -C "${nosnap}" config --get-regexp 'remote\.origin\.(receive|upload)pack')"
expect "worktree 与主仓只恢复一次" test "$(grep -c "Acme-Proj\.git" <<< "${will}")" = 1
expect "dry-run 逐仓列出「<仓目录>：origin <旧> → <新>」" grep -qxF -- "$(M gg.legacy_one.6 "${nosnap2}" "file://${T}/home/repos/beta-org/tool.git" https://github.com/beta-org/tool.git "$(M gg.legacy_one.3)" '')" <<< "${will}"
expect "第二个没快照的仓也还原" test "$("${GIT}" -C "${nosnap2}" config --get remote.origin.url)" = https://github.com/beta-org/tool.git -a -z "$("${GIT}" -C "${nosnap2}" config --get-regexp 'remote\.origin\.(receive|upload)pack')"
expect "别处的 file:// 与自定 receivepack 不动" test "$("${GIT}" -C "${other}" config --get remote.origin.url)" = "file://${T}/elsewhere/x.git" -a "$("${GIT}" -C "${other}" config --get remote.origin.receivepack)" = my-receive-pack
expect "Keychain 只读令牌全删（含 owners 外的 gone-org）" test -z "$(ls "${T}/keychain/gitgator-gh-read")"
expect "写 PAT 两个认证头都核到 401：记「已核」" test "$(grep -c "^  $(M gg.status.checked)  $(M gg.un_write_pat.8)" <<< "${out}")" = 2
expect "sudoers、helper 链接、libexec、状态已删" test ! -e "${T}/sudoers.d/gitgator" -a ! -L "${T}/bin/git-remote-gitgator" -a ! -e "${T}/libexec" -a ! -e "${T}/state"
expect "用户 gitgator（dscl -delete）与家目录已删" test "$(grep -- '-delete' "${T}/dscl.log")" = ". -delete /Users/gitgator" -a ! -e "${T}/home" -a ! -e "${T}/dscl/Users/gitgator"
expect "没有 --purge：你的 config 留着" test -f "${T}/config/config"
expect "推送日志两份都删（不看 --purge）" test ! -e "${T}/log" -a ! -e "${T}/.local/state/gitgator"
grep -qF -- "$(M gg.un_canary_links.1)" <<< "${out}" && grep -q "https://github.com/alice/[^ ]*/settings" <<< "${out}" &&
  ok "结尾列出 canary 仓的删除入口（不删 GitHub 上的仓）" || ko "缺 canary 删除入口：${out}"
n_cred="$(grep -nF -- "$(M gg.un_keychain.1 gitgator-gh-read)" <<< "${out}" | cut -d: -f1)" n_sud="$(grep -nF -- "$(M gg.status.deleted)  ${T}/sudoers.d" <<< "${out}" | cut -d: -f1)"
n_link="$(grep -nF -- "$(M gg.status.deleted)  ${T}/bin/git-remote-gitgator" <<< "${out}" | cut -d: -f1)" n_user="$(grep -nF -- "$(M gg.status.deleted)  $(M gg.un_user.2)" <<< "${out}" | cut -d: -f1)"
expect "顺序：凭据 → sudoers → 链接 → 用户最后" test "${n_cred}" -lt "${n_sud}" -a "${n_sud}" -lt "${n_link}" -a "${n_link}" -lt "${n_user}"
grep -q 'gh auth login' <<< "${out}" && grep -q 'https://github.com/settings/keys' <<< "${out}" && ok "结尾提示写授权要自己恢复" || ko "缺写授权恢复提示：${out}"
out="$("${cli}" uninstall 2>&1)" && ok "再跑一次 uninstall：退出 0" || ko "第二次 uninstall 失败：${out}"
grep -Eq "^  ($(M gg.status.deleted)|$(M gg.status.failed))" <<< "${out}" && ko "第二次还有删除或失败：${out}" || ok "第二次全是跳过"
gg_user "${T}" Someone && mkdir -p "${T}/home"
out="$("${cli}" uninstall 2>&1)"
grep -Eq -- "$(M gg.status.skipped)  $(R gg.un_user.1 '.*').*$(L gg.gg_user_check.4)Someone" <<< "${out}" && test -f "${T}/dscl/Users/gitgator" -a -d "${T}/home" &&
  ok "属性对不上的 gitgator 用户不删、说明原因" || ko "别人的 gitgator 用户处理不对：${out}"
rm -rf "${T}/dscl/Users/gitgator" "${T}/home"
mkdir -m 700 "${T}/home" && touch "${T}/home/.git-credentials" # 用户已删，家目录残留：属主是测试用户、没人占它的 UID
out="$("${cli}" uninstall 2>&1)" && test ! -e "${T}/home" && grep -qF -- "$(M gg.status.deleted)  $(M gg.un_user.5 "${T}/home")" <<< "${out}" &&
  ok "用户已删：属主对得上的残留家目录删掉" || ko "残留家目录没删：${out}"
mkdir -p "${T}/elsewhere-home" && touch "${T}/elsewhere-home/keep" && ln -s "${T}/elsewhere-home" "${T}/home"
out="$("${cli}" uninstall 2>&1)" && test -L "${T}/home" -a -f "${T}/elsewhere-home/keep" && grep -qF -- "$(M gg.status.kept)  ${T}/home$(M gg.cmd_uninstall.7 "$(M gg.un_user.6 "$(M gg.gg_orphan_home.1 "${T}/home")")")" <<< "${out}" &&
  ok "用户已删、家目录是链接：不删、不经它删，列「保留」" || ko "链接家目录处理不对：${out}"
rm "${T}/home" && mkdir -m 700 "${T}/home" && mkdir -p "${T}/dscl/Users" && printf 'UniqueID: %s\n' "$(id -u)" > "${T}/dscl/Users/someone"
out="$("${cli}" uninstall 2>&1)" && test -d "${T}/home" && grep -Eq -- "$(M gg.status.kept)  ${T}/home.*$(R gg.gg_orphan_home.6 '.*' '.*')" <<< "${out}" &&
  ok "用户已删、家目录属主 UID 还有别的用户：列「保留」" || ko "UID 被占时处理不对：${out}"
rm -rf "${T}/home" "${T}/dscl/Users/someone"
echo "== 旧版 origin：完整匹配才动；有快照逐键比对；恢复失败的快照留着供重跑"
near="${T}/work/near" mixed="${T}/work/mixed" stuck="${T}/work/stuck"
for d in "${near}" "${mixed}" "${stuck}"; do "${GIT}" -c init.defaultBranch=main init --quiet "${d}"; done
"${GIT}" -C "${near}" remote add origin "file://${T}/home/repos/alice/sub/deep.git" # 像旧版但不完整匹配
"${GIT}" -C "${near}" config remote.origin.receivepack "cd / && sudo -n -u gitgator ${T}/libexec/gitgator-serve receive --other"
legacy "${mixed}" alice/mixed && "${GIT}" -C "${mixed}" remote set-url origin git@github.com:alice/mine.git # 接入后你自己改过 url
legacy "${stuck}" alice/stuck
mkdir -p "${T}/state/repos"
for d in mixed stuck; do printf 'dir\t%s\n=remote.origin.url\thttps://github.com/alice/%s.git\n-remote.origin.pushurl\n-remote.origin.receivepack\n-remote.origin.uploadpack\n' "${T}/work/${d}" "${d}" > "${T}/state/repos/s-${d}"; done
chmod 555 "${stuck}/.git" # 写不了 config：这个仓恢复失败
out="$("${cli}" uninstall 2>&1)" && ko "有仓恢复失败仍退出 0：${out}" || ok "有仓恢复失败：uninstall 退出非 0"
expect "前缀像旧版、不完整匹配的 url 与 receivepack 不动" test "$("${GIT}" -C "${near}" config --get remote.origin.url)" = "file://${T}/home/repos/alice/sub/deep.git" -a "$("${GIT}" -C "${near}" config --get remote.origin.receivepack)" = "cd / && sudo -n -u gitgator ${T}/libexec/gitgator-serve receive --other"
expect "有快照逐键比对：你改过的 url 不动，旧版写的 receivepack / uploadpack 去掉" test "$("${GIT}" -C "${mixed}" config --get remote.origin.url)" = git@github.com:alice/mine.git -a -z "$("${GIT}" -C "${mixed}" config --get-regexp 'remote\.origin\.(receive|upload)pack')"
grep -Eq -- "$(M gg.status.restored)  ${mixed}.*$(R gg.legacy_one.5 url)" <<< "${out}" && ok "逐键比对：你改过的键在说明里列出" || ko "没列出你改过的键：${out}"
expect "只删已恢复的快照，恢复失败的留着" test ! -e "${T}/state/repos/s-mixed" -a -f "${T}/state/repos/s-stuck"
grep -qF -- "$(M gg.status.failed)  ${stuck}" <<< "${out}" && grep -qF -- "$(M gg.status.kept)  ${T}/state/repos/s-stuck" <<< "${out}" && ok "恢复失败记入汇总，快照列「保留」" || ko "恢复失败没进汇总：${out}"
chmod 755 "${stuck}/.git"
out="$("${cli}" uninstall 2>&1)" && test "$("${GIT}" -C "${stuck}" config --get remote.origin.url)" = https://github.com/alice/stuck.git -a ! -e "${T}/state" &&
  ok "重跑：按留下的快照恢复，状态目录删掉" || ko "重跑没按快照恢复：${out}"

echo "== install --init 一键流程（全新测试根：缺 config 时问三项，GitHub 上已有同名仓时 canary 换名，连跑第 4–7 步）"
I="${T}/init-root"
mkdir -p "${I}/github/alice" "${I}/config" "${I}/tmp" "${I}/keychain/gitgator-gh-read"
cp "${T}/fake-curl" "${T}/fake-security" "${T}/fake-user-curl" "${T}/fake-dscl" "${T}/fake-sudo" "${I}/"
cp "${T}/config/keywords" "${T}/config/allow" "${I}/config/"
echo github_pat_ro-alice > "${I}/keychain/gitgator-gh-read/alice"
"${GIT}" init --quiet --bare "${I}/github/alice/gitgator-canary.git" # 你自己的同名仓，不在 config 里
touch "${I}/.gitgator-probe-allow" "${I}/.gitgator-probe-deny"       # probe 要真 GitHub；这里只测编排
"${GIT}" -c init.defaultBranch=main init --quiet "${I}/code/x" && "${GIT}" -C "${I}/code/x" remote add origin git@gitlab.example.org:t/x.git
ii() { GITGATOR_TEST_ROOT="${I}" TMPDIR="${I}/tmp" HOME="${I}" "${cli}" "$@"; }
# 答：登录名、owners 默认、身份默认、[1/2] 不勾、[2/2] 不补、写入默认；第 4、7 步不在终端，不问
out="$(printf '%s\nalice\n\n\n\n\n\n' "${LANGNUM}" | ii install --init 2>&1)" && ok "install --init 跑完" || ko "install --init 失败：$(tail -5 <<< "${out}")"
expect "第 4 步前说明三件事（建用户、写 sudoers、输一次密码）" grep -qF -- "$(M gg.confirm_stage.1)" <<< "${out}"
expect "第 4 步说明含输密码" grep -qF -- "$(M gg.confirm_stage.4)" <<< "${out}"
expect "不在终端：按默认继续、不读输入" test "$(grep -cF -- "$(M gg.confirm_stage.7)" <<< "${out}")" = 2
expect "第 7 步前列出要写的全局 gitconfig 条目" grep -qF "url.gitgator::ssh://.pushInsteadOf = ssh://" <<< "${out}"
expect "第 7 步前列出会被拒推的仓（问已装的 helper）" grep -qF -- "$(M gg.refused_repos.2 "$(M remote.route.10 '' | sed 's/^ *//')" 1 gitlab.example.org/x)" <<< "${out}"
expect "init 写出的 config 带默认身份" grep -qx 'identity = alice <alice@users.noreply.github.com>' "${I}/config/config"
expect "第一步选的语言写进 config（GG_TEST_LANG=en 时答 2）" grep -qx "lang = ${GG_LANG}" "${I}/config/config"
expect "选语言后的输出用所选语言" grep -qF -- "$(M gg.confirm_stage.1)" <<< "${out}"
expect "同名仓不在 config：canary 换名 gitgator-canary-2" grep -qx 'canary = alice/gitgator-canary-2' "${I}/config/config"
expect "你自己的同名仓没被写" test -z "$("${GIT}" --git-dir="${I}/github/alice/gitgator-canary.git" for-each-ref)"
expect "init 跑完第 7 步" test -f "${I}/state/stage7"
out="$(ii install --init 2>&1 < /dev/null)" && grep -qF -- "$(M gg.cmd_init.11)" <<< "${out}" &&
  ok "重跑 install --init：各步已完成，直接收尾" || ko "重跑 init 不幂等：$(tail -3 <<< "${out}")"
sed -i '' '/^lang = /d' "${I}/config/config" # 卸载保留的旧 config 没有 lang
out="$(printf '%s\n' "${LANGNUM}" | ii install --init 2>&1)"
expect "旧 config 缺 lang：重跑 init 补问语言" grep -qF -- "$(M gg.init_ask_lang.ask)" <<< "${out}"
expect "补问的语言追加进旧 config 一次" test "$(grep -cx "lang = ${GG_LANG}" "${I}/config/config")" = 1
expect "旧 config 其余行不动" grep -qx 'identity = alice <alice@users.noreply.github.com>' "${I}/config/config"
out="$(ii install --init 2>&1 < /dev/null)"
expect "已有 lang：重跑 init 不再问语言" test "$(grep -cF -- "$(M gg.init_ask_lang.ask)" <<< "${out}")" = 0
rm -f "${I}/bin/git-remote-gitgator" && ln -s /usr/bin/true "${I}/bin/git-remote-gitgator"
gg_user "${I}" && gg_sudoers "${I}" && chmod 555 "${I}/sudoers.d" # 删 sudoers 会失败：后面的项要照做
out="$(ii uninstall 2>&1)" && ko "有项失败时 uninstall 仍退出 0" || ok "有项失败：uninstall 退出非 0"
grep -qF -- "  $(M gg.status.failed)  ${I}/sudoers.d/gitgator" <<< "${out}" && ok "失败项列出原因" || ko "失败项没列出：${out}"
expect "失败之后的项照做（libexec、用户 gitgator 已删）" test ! -e "${I}/libexec" -a ! -e "${I}/dscl/Users/gitgator"
expect "uninstall 不删别人的 helper 链接" test "$(readlink "${I}/bin/git-remote-gitgator")" = /usr/bin/true
grep -Eq -- "$(M gg.status.skipped)  ${I}/bin/git-remote-gitgator.*$(R gg.un_files.1 '.*')" <<< "${out}" && ok "别人的 helper 链接：跳过并说明" || ko "helper 链接跳过原因不对：${out}"
expect "原本没有全局 gitconfig：卸载后也没有" test ! -e "${I}/.gitconfig" -a ! -e "${I}/.gitconfig.gitgator-backup.absent"
chmod 755 "${I}/sudoers.d"
out="$(ii uninstall --purge 2>&1)" && ok "修好后重跑 uninstall --purge：退出 0" || ko "重跑失败：${out}"
expect "重跑删掉 sudoers，--purge 删掉 config 目录" test ! -e "${I}/sudoers.d/gitgator" -a ! -e "${I}/config"
# --purge 已删 config：没有 config 时界面按 zh，下面两条断言固定对照 zh 文案
gg_user "${I}" && mkdir -m 700 -p "${I}/home/repos" && printf 'Authorization: token live-test\n' > "${I}/home/.gh-auth-header" # 写 PAT 还没在网页删
out="$(ii uninstall 2>&1)" && ko "写 PAT 没核到 401 仍退出 0" || ok "写 PAT 没核到 401：uninstall 退出非 0"
grep -qF -- "  $(GG_LANG=zh M gg.status.failed)  $(GG_LANG=zh M gg.un_write_pat.5 .gh-auth-header)" <<< "${out}" && grep -qF -- "  $(GG_LANG=zh M gg.status.kept)  ${I}/home/.gh-auth-header" <<< "${out}" && grep -Eq -- "^  $(GG_LANG=zh M gg.status.kept)  $(GG_LANG=zh R gg.un_user.1 '.*')" <<< "${out}" &&
  ok "核不到 401：记失败，认证头、用户与家目录列「保留」" || ko "吊销未核实的处理不对：${out}"
expect "认证头与用户记录留着，其余照删（缓存已删）" test -f "${I}/home/.gh-auth-header" -a -f "${I}/dscl/Users/gitgator" -a ! -e "${I}/home/repos"
printf 'Authorization: token revoked-test\n' > "${I}/home/.gh-auth-header" # 到网页删掉后重跑
out="$(ii uninstall 2>&1)" && test ! -e "${I}/home" -a ! -e "${I}/dscl/Users/gitgator" && grep -qF -- "  $(GG_LANG=zh M gg.status.checked)  $(GG_LANG=zh M gg.un_write_pat.8)" <<< "${out}" &&
  ok "删掉写 PAT 后重跑：核到 401，用户与家目录删掉" || ko "重跑没收尾：${out}"

echo "== install --init --dry-run：读现状、走同一套判断，只列「将执行」；测试根一个字节不变；随后真跑的「已执行」逐行一致"
J="${T}/dry-root"
mkdir -p "${J}/github/alice" "${J}/config" "${J}/tmp" "${J}/keychain/gitgator-gh-read"
cp "${T}/fake-curl" "${T}/fake-security" "${T}/fake-user-curl" "${T}/fake-dscl" "${T}/fake-sudo" "${J}/"
cp "${T}/config/keywords" "${T}/config/allow" "${J}/config/"
printf 'owners = alice\nlogin = alice\nidentity = alice <alice@users.noreply.github.com>\npass_hosts =\nlang = %s\n' "${GG_LANG}" > "${J}/config/config"
echo github_pat_ro-alice > "${J}/keychain/gitgator-gh-read/alice"
touch "${J}/.gitgator-probe-allow" "${J}/.gitgator-probe-deny" # probe 要真 GitHub；这里只测编排
# 你原有的拉取相关键：read-token 会改写它们，uninstall 要还原
printf '[url "https://github.com/"]\n\tinsteadOf = gh:\n\tinsteadOf = https://u:fakepw-J@gh.example.com/\n[credential "https://github.com"]\n\thelper = osxkeychain\n\thelper = \n\tuseHttpPath = false\n' > "${J}/.gitconfig"
jj() { GITGATOR_TEST_ROOT="${J}" TMPDIR="${J}/tmp" HOME="${J}" "${cli}" "$@"; }
fsj() { (cd "${J}" && find . \( -path ./tmp -o -name '*.log' \) -prune -o -print | LC_ALL=C sort && find . \( -path ./tmp -o -name '*.log' \) -prune -o -type f -print | LC_ALL=C sort | xargs cksum); }
before="$(fsj)"
: > "${J}/security.log" && : > "${J}/dscl.log" && : > "${J}/sudo.log"
out="$(jj install --init --dry-run 2>&1 < /dev/null)" && ok "install --init --dry-run 退出 0" || ko "预演失败：$(tail -5 <<< "${out}")"
expect "install --init --dry-run 期间 sudo 替身零调用" test ! -s "${J}/sudo.log"
expect "预演后测试根一个字节没变（含 config 与 Keychain）" test "$(fsj)" = "${before}"
grep -Eq -- "$(R gg.run.2)" <<< "${out}" && ko "预演里有「已执行」：${out}" || ok "预演只列不做"
expect "预演也打印第 4、7 步的说明，不问" test -n "$(grep -F -- "$(M gg.confirm_stage.1)" <<< "${out}")" -a -n "$(grep -E -- "$(L gg.confirm_stage.5)" <<< "${out}")" -a -z "$(grep -F -- "$(M gg.confirm_stage.8)" <<< "${out}")"
expect "预演里 Keychain 替身只被读（find-generic-password）、dscl 替身没被写" test -z "$(grep -vx find-generic-password "${J}/security.log")" -a -z "$(grep -v -- '-read ' "${J}/dscl.log")"
will="$(sed -nE "s/.*\[gitgator\] $(R gg.run.1)//p" <<< "${out}")"
grep -qF -- "$(M gg.ensure_canary.2 alice gitgator-canary)" <<< "${will}" && grep -Eq -- "$(R gg.stage7.3 '.*' '.*' '.*')" <<< "${will}" &&
  ok "预演列出 $(wc -l <<< "${will}" | tr -d ' ') 个写动作（含建 canary、开全局改写）" || ko "预演列的不全：${will}"
out="$(printf '\n' | jj install --init 2>&1)" && ok "随后真跑 install --init 退出 0" || ko "真跑失败：$(tail -25 <<< "${out}")"
done_="$(sed -nE "s/.*\[gitgator\] $(R gg.run.2)//p" <<< "${out}")" # 撤权提示不换行：「已执行」可能接在提示同一行
heads="$(sed -E 's/(：|（|: | \().*//' <<< "${will}")" # 真跑只打说明的标题
expect "真跑的「已执行」与预演的「将执行」逐项对应（真跑只打标题）" test "${done_}" = "${heads}"; [[ ${done_} == "${heads}" ]] || diff <(echo "${heads}") <(echo "${done_}")
expect "真跑完成第 7 步" test -f "${J}/state/stage7"
expect "真跑经 sudo 替身切身份（反证上面的零调用断言有效）" test -s "${J}/sudo.log"
out="$(jj install --init --dry-run 2>&1 < /dev/null)" && ! grep -Eq -- "$(R gg.run.1)" <<< "${out}" && ok "装好后再预演：没有要做的写动作" || ko "装好后预演仍要写：${out}"
mv "${J}/config/config" "${J}/config/config.keep"
out="$(jj install --init --dry-run 2>&1 < /dev/null)" && ko "缺 config 时预演没停" || { grep -Eq -- "$(GG_LANG=zh L gg.init_config.2)" <<< "${out}" && test ! -e "${J}/config/config" && ok "缺 config：预演停下说明，不问不写" || ko "缺 config 预演拒因不对：${out}"; }
mv "${J}/config/config.keep" "${J}/config/config"
jget() { "${GIT}" config --file "${J}/.gitconfig" --get-all "$1" | tr '\n' '|'; }
expect "写前逐键记原值（多值按序，末尾空值也记）" test "$(grep -c '^credential.https://github.com.helper'$'\t' "${J}/.gitconfig.gitgator-orig")" = 2 -a -n "$(grep -x 'credential.https://github.com.helper'$'\t''=' "${J}/.gitconfig.gitgator-orig")"
"${GIT}" config --file "${J}/.gitconfig" credential.https://github.com.useHttpPath yes # 安装后你自己改了这个键
dout="$(jj uninstall --dry-run 2>&1)"
out="$(jj uninstall 2>&1)"
grep -q 'fakepw-J' <<< "${dout}${out}" && ko "卸载或预演的输出带出了原值里的凭据：$(grep fakepw-J <<< "${dout}${out}")" ||
  { grep -qF -- "$(M gg.un_read_route.7 2)" <<< "${dout}" && grep -qF -- "$(M gg.un_read_route.7 2)" <<< "${out}" && ok "卸载与预演只打印键名与恢复条数，不带原值" || ko "卸载日志没写条数：${out}"; }
expect "uninstall 还原 helper 的原值（osxkeychain 与空值，按序）" test "$(jget credential.https://github.com.helper)" = 'osxkeychain||'
expect "uninstall 还原 insteadOf：只剩你原有的 gh:" test "$(jget url.https://github.com/.insteadOf)" = 'gh:|https://u:fakepw-J@gh.example.com/|'
expect "安装后你改过的 useHttpPath 不动" test "$(jget credential.https://github.com.useHttpPath)" = 'yes|'
grep -Eq -- "$(M gg.status.skipped)  .*credential\.https://github\.com\.useHttpPath.*$(L gg.un_read_route.5)" <<< "${out}" && test -f "${J}/.gitconfig.gitgator-orig" &&
  ok "你改过的键：说明不动，原值记录留着" || ko "你改过的键处理不对：${out}"

echo "== install --init 步 1-3 的问答（四阶段标成已完成，只测写配置）"
U="${T}/ux-root"
mkdir -p "${U}/github" "${U}/config" "${U}/tmp" "${U}/state" "${U}/code" "${U}/edits"
for s in 4 5 6 7; do touch "${U}/state/stage${s}"; done
cat > "${U}/fake-curl" << EOF
#!/bin/bash
url="\${@: -1}"
case "\${url}" in
  */users/alice) printf '{"login":"alice","id":4242}' ;;
  */orgs/acme-org/public_members/alice) printf 204 ;;
  */orgs/*/public_members/*) printf 404 ;;
  *) exec "${T}/fake-curl" "\$@" ;;
esac
EOF
chmod +x "${U}/fake-curl"
for r in a b c d; do "${GIT}" -c init.defaultBranch=main init --quiet "${U}/code/${r}"; done
"${GIT}" -C "${U}/code/a" remote add origin git@github.com:acme-org/a.git
"${GIT}" -C "${U}/code/b" remote add origin https://github.com/other-org/b.git
"${GIT}" -C "${U}/code/b" remote add work git@code.example.com:team/b.git
"${GIT}" -C "${U}/code/c" remote add origin ssh://git@GitLab.com:2222/x/c.git
"${GIT}" -C "${U}/code/d" remote add origin "${U}/github/local.git"
commit "${U}/code/c" c.txt c && "${GIT}" -C "${U}/code/c" worktree add --quiet "${U}/code/wt" -b wt 2> /dev/null # .git 是文件
printf 'word:  \nfoo\n' > "${U}/edits/1"                    # 第 1 行格式错
cp "${here}/../examples/keywords" "${U}/edits/2"           # 改回示例 → 问，答 e
printf '# 只有注释\n\n' > "${U}/edits/3"                      # 没有有效行 → 不问，直接重开
printf 'foo\n' > "${U}/edits/4"
cat > "${U}/editor" << EOF
#!/bin/bash
n=\$(( \$(cat "${U}/edits/n" 2> /dev/null || echo 0) + 1 )); echo "\${n}" > "${U}/edits/n"
cp "${U}/edits/\${n}" "\$1"
EOF
chmod +x "${U}/editor"
answers="${LANGNUM}"'\nbad name\nalice\nacme-org\n\nnobody\n\ne\n9\n1\nhttps://x.com/a *.com\n*.example.com github.com\n*.example.com\nn\n1 2\n*.example.com\n\n'
out="$(printf "${answers}" | GITGATOR_TEST_ROOT="${U}" TMPDIR="${U}/tmp" HOME="${U}" EDITOR="${U}/editor" VISUAL= "${cli}" install --init 2>&1)" &&
  ok "init 问答跑完" || ko "init 问答失败：$(tail -5 <<< "${out}")"
has() { grep -qF -- "$1" <<< "${out}"; }
line_of() { grep -nF -- "$1" <<< "${out}" | head -1 | cut -d: -f1; }
expect "三项按 [1/3] [2/3] [3/3] 顺序提示" test "$(line_of '[1/3]')" -lt "$(line_of '[2/3]')" -a "$(line_of '[2/3]')" -lt "$(line_of '[3/3]')"
expect "每项前一行说明为什么要填" has "$(M gg.init_ask_config.1)"
expect "登录名不合法重问" has "$(M gg.init_ask_config.3 'bad name')"
expect "owners 缺登录名重问" has "$(M gg.init_ask_config.7 alice)"
expect "owners 默认 = 登录名 + 公开成员的组织（other-org 非成员不列）" grep -qx 'owners = alice acme-org' "${U}/config/config"
expect "身份不合法按 load_config 判据重问" has "$(M gg.load_config.4 identity nobody)"
expect "身份默认 noreply 带 API 查到的 id" grep -qx 'identity = alice <4242+alice@users.noreply.github.com>' "${U}/config/config"
expect "config 权限 600" test "$(stat -f %Lp "${U}/config/config")" = 600
expect "打开编辑器前讲清四种写法" has "$(M gg.kw_help | grep -F 'word:acme ')"
expect "共同规则一并给出" has "$(M gg.kw_help | tail -1)"
expect "word: 后为空指出行号" has "$(M gg.kw_scan.1 1)"
expect "没改过问重编 / 继续" has "$(M gg.init_keywords.4)"
expect "没有有效行：指出并重开编辑" has "$(M gg.init_keywords.3)"
expect "没有有效行不给 [c]：重编 / 继续只问了一次（示例那次）" test "$(grep -cF -- "$(M gg.init_keywords.6)" <<< "${out}")" = 1
expect "编辑器开了四次（格式错、答 e、没有有效行各重开一次）" test "$(cat "${U}/edits/n")" = 4
expect "[1/2] 只列 GitHub 以外的 host，含大写与端口归一" has '2) gitlab.com'
expect "[1/2] 不列 github.com" test -z "$(grep -E '^ +[0-9]+\) github\.com' <<< "${out}")"
expect "本地路径不算推送目的地" test -z "$(grep -F "${U}/code/d" <<< "${out}")"
expect "序号越界重问" has "$(M gg.pick_hosts.2 9)"
expect "通配校验：带协议路径不合格" has "$(M gg.init_pass_hosts.6 https://x.com/a "$(M gg.pass_host_error.1)")"
expect "通配校验：*.com 会匹配 github.com" has "$(M gg.init_pass_hosts.6 '*.com' "$(M gg.pass_host_error.2)")"
expect "通配校验：github.com 不能放行" has "$(M gg.init_pass_hosts.6 github.com "$(M gg.pass_host_error.2)")"
expect "确认前列出将被拒的仓（.git 文件的 worktree 也认）" has "$(M gg.init_pass_hosts.8 "${U}/code/wt" gitlab.com)"
expect "确认 n 回到 [1/2] 重选" test "$(grep -cF '[gitgator] [1/2]' <<< "${out}")" = 2
expect "pass_hosts 写进 config" grep -qx 'pass_hosts = code.example.com gitlab.com \*.example.com' "${U}/config/config"
out="$(GITGATOR_TEST_ROOT="${U}" HOME="${U}" "${cli}" install --init 2>&1 < /dev/null)" && ! has '[1/3]' && ! has '[1/2]' &&
  ok "重跑 init：三步都已做完，不再提问" || ko "重跑 init 又提问：$(tail -3 <<< "${out}")"
printf 'owners = alice\nlogin = alice\nidentity = %s\nlang = %s\n' "${ME}" "${GG_LANG}" > "${U}/config/config"
out="$(printf '\n\n\n' | GITGATOR_TEST_ROOT="${U}" HOME="${U}" "${cli}" install --init 2>&1)" &&
  ok "只缺 pass_hosts：直接从步 3 续" || ko "步 3 续跑失败：$(tail -3 <<< "${out}")"
expect "一个都不放行写空值" grep -qx 'pass_hosts = ' "${U}/config/config"
printf 'owners = alice\nlogin = alice\nidentity = %s\nlang = %s\n' "${ME}" "${GG_LANG}" > "${U}/config/config"
# 终端里是复选框：script 给一个伪终端，按 ↓、空格、回车（[1/2]），再回车两次（[2/2] 跳过、确认）
(sleep 1; for k in '\033[B' ' ' '\r' '\r' '\r'; do printf "${k}"; sleep 0.4; done; sleep 1) |
  GITGATOR_TEST_ROOT="${U}" HOME="${U}" /usr/bin/script -q /dev/null "${cli}" install --init > /dev/null 2>&1
expect "复选框：↓ 空格 回车选中第 2 项" grep -qx 'pass_hosts = gitlab.com' "${U}/config/config"

echo "== 第 4 步前确认：终端里答 n 就停，什么都不建"
K="${T}/confirm-root"
mkdir -p "${K}/github/alice" "${K}/config" "${K}/tmp"
cp "${T}/fake-curl" "${T}/fake-security" "${T}/fake-user-curl" "${T}/fake-dscl" "${T}/fake-sudo" "${K}/"
cp "${T}/config/keywords" "${T}/config/allow" "${K}/config/"
printf 'owners = alice\nlogin = alice\nidentity = %s\npass_hosts =\nlang = %s\n' "${ME}" "${GG_LANG}" > "${K}/config/config"
out="$( (sleep 2; printf 'n\r'; sleep 2) | GITGATOR_TEST_ROOT="${K}" TMPDIR="${K}/tmp" HOME="${K}" /usr/bin/script -q /dev/null "${cli}" install --init 2>&1)"
expect "终端里问 [Y/n]" grep -qF -- "$(M gg.confirm_stage.8 | sed 's/\].*/]/')" <<< "${out}"
expect "答 n：第 4 步没跑（没有 stage4、sudoers、libexec）" test ! -e "${K}/state/stage4" -a ! -e "${K}/sudoers.d/gitgator" -a ! -e "${K}/libexec"
expect "答 n：说明停在第 4 步" grep -Eq -- "$(L gg.cmd_init.2)" <<< "${out}"

echo
echo "pass=${pass} fail=${fail}"
[[ ${fail} == 0 ]] && rm -rf "${T}"
[[ ${fail} == 0 ]]
