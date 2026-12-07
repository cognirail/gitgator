#!/usr/bin/env bash
# push-scan.test.sh —— 内容扫描器：每类内容一个拦截样本，外加豁免、放行变量、fail-closed。
#   假 key 都在运行时拼出来：本文件自己也要能推上 GitHub，字面上不能含密钥格式。
# 手工跑：bash test/push-scan.test.sh ；看 fail=0。
set -u
here="$(cd "$(dirname "$0")" && pwd)"
S="${here}/../libexec/push-scan.pl"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
case "${TMP}" in /var/folders/* | /tmp/*) ;; *)
  echo "拒绝在 ${TMP} 下建临时目录" >&2
  exit 2
  ;;
esac
export GITGATOR_POLICY_DIR="${TMP}/cfg"
# 界面语言：GG_TEST_LANG=en 时扫描器与断言都用英文；断言按 key 取当前语言的文案
export GG_LANG="${GG_TEST_LANG:-zh}"
. "${here}/../libexec/i18n.sh" || exit 1
M() { msg "$@"; } # M <key> [参数…]：按当前语言渲染一条文案
export GITGATOR_SCAN_OFFLINE=1 # 假 GitHub 地址不真连；ls-remote 排除另用本地裸仓测
mkdir -p "${GITGATOR_POLICY_DIR}"
printf '# 注释行不算\nacmecorp\nword:widg\n' > "${GITGATOR_POLICY_DIR}/keywords"
# 假 GitHub API：private-repo 带令牌头（-H @文件）才回 200 + private:true，匿名 404；flaky-repo 超时；
# garbled-repo 回 200 但不是 JSON；其余 200 + private:false。每次调用的参数记进 curl.log
export GITGATOR_SCAN_CURL="${GITGATOR_POLICY_DIR}/fake-curl"
CURL_LOG="${TMP}/curl.log"
cat > "${GITGATOR_SCAN_CURL}" << EOF
#!/bin/sh
printf '%s\\n' "\$*" >> "${CURL_LOG}"
for a; do u="\$a"; done
case "\$u \$*" in
  */private-repo*" -H @"*) printf '{"id":1,"private":true}\\n200' ;;
  */private-repo*) printf '{"message":"Not Found"}\\n404' ;;
  */flaky-repo*) exit 28 ;;
  */garbled-repo*) printf '<html>\\n200' ;;
  *) printf '{"id":2,"private":false}\\n200' ;;
esac
EOF
chmod +x "${GITGATOR_SCAN_CURL}"
GH="git@github.com:me/public-repo.git"
PRIV="git@github.com:me/private-repo.git"
OTHER="git@code.example.com:team/x.git"
HDR="${TMP}/gh-auth-header" # 只作路径传给假 curl，不读内容
ZEROS="0000000000000000000000000000000000000000"
AWS="AKIA$(printf 'Q%.0s' {1..16})"

R="${TMP}/repo"
git init -q -b main "${R}"
commit() { git -C "${R}" -c user.email="${3:-t@t}" -c user.name=t commit -q -m "$2" --allow-empty "${@:4}" && git -C "${R}" rev-parse HEAD; }
put() { printf '%b' "$2" > "${R}/$1" && git -C "${R}" add -- "$1"; }

pass=0
fail=0
ok() {
  printf 'PASS: %s\n' "$1"
  pass=$((pass + 1))
}
no() {
  printf 'FAIL: %s\n' "$1"
  fail=$((fail + 1))
}
# scan <url> <stdin> [env…] -> $RC / $ERR
scan() {
  local url="$1" input="$2"
  shift 2
  ERR="$(cd "${R}" && printf '%s\n' "${input}" | env "$@" perl "${S}" origin "${url}" 2>&1)"
  RC=$?
}
denies() {
  scan "$@"
  if [[ ${RC} -eq 1 ]]; then ok "拦截: ${DESC}"; else no "应拦未拦(rc=${RC}): ${DESC}"; fi
}
allows() {
  scan "$@"
  if [[ ${RC} -eq 0 ]]; then ok "放行: ${DESC}"; else no "应放未放(rc=${RC} err=${ERR}): ${DESC}"; fi
}
says() {
  if [[ ${ERR} == *"$1"* ]]; then ok "输出含「$1」: ${DESC}"; else no "输出缺「$1」: ${DESC} —— ${ERR}"; fi
}
lacks() {
  if [[ ${ERR} != *"$1"* ]]; then ok "输出不含「$1」: ${DESC}"; else no "输出泄露「$1」: ${DESC}"; fi
}
# line <本地 oid> [远端 oid] -> 写 $L（不用命令替换，免得吞掉退出码）
line() { L="refs/heads/main $1 refs/heads/main ${2:-${ZEROS}}"; }

BASE="$(commit x base)"
put clean.txt 'hello\n' && CLEAN="$(commit x clean)"
line "${CLEAN}"
DESC="干净内容"
allows "${GH}" "${L}"

put a.txt 'line1\nwe use AcmeCorp here\n' && KW="$(commit x kw)"
line "${KW}" "${CLEAN}"
DESC="文件内容命中关键字（大小写不敏感）"
denies "${GH}" "${L}"
says "a.txt"
says "kw:acmecorp"
says "$(M scan.vis.public)"
DESC="非 GitHub 主机照扫（客户端不再有 skip-hosts）"
denies "${OTHER}" "${L}"
says "$(M scan.vis.not-github)"
DESC="客户端匿名查私有仓拿不到 200：按公开扫"
denies "${PRIV}" "${L}"
says "$(M scan.vis.unknown)"
DESC="客户端匿名：不带令牌头"
if grep -q " -H @" "${CURL_LOG}"; then no "${DESC}"; else ok "${DESC}"; fi
DESC="API 失败重试：首次 + 3 次重试，间隔 1、2、4 秒"
: > "${CURL_LOG}"
t0="$(date +%s)"
denies "git@github.com:me/flaky-repo.git" "${L}"
n="$(grep -c flaky-repo "${CURL_LOG}")" el=$(($(date +%s) - t0))
if [[ ${n} == 4 && ${el} -ge 7 ]]; then ok "${DESC}"; else no "${DESC}（请求 ${n} 次，耗时 ${el}s）"; fi
says "$(M scan.vis.unknown)"
DESC="非 GitHub 的同名路径按公开扫"
denies "https://gitlab.com/me/private-repo.git" "${L}"
line "${KW}" "${CLEAN}"
DESC="放行变量只放点名规则"
allows "${GH}" "${L}" GITGATOR_SCAN_ALLOW=kw:acmecorp
line "${KW}" "${KW}"
DESC="远端已有的提交之前的内容不重扫"
allows "${GH}" "${L}"
line "${KW}"
DESC="新分支扫全部历史"
denies "${GH}" "${L}"

# word:<词> 只按整词命中
git -C "${R}" checkout -q -b word "${CLEAN}"
put w.txt 'the widget and widgets\n' && WPART="$(commit x wpart)"
line "${WPART}" "${CLEAN}"
DESC="word: 关键字不命中更长单词里的片段"
allows "${GH}" "${L}"
put w.txt 'see widg-core\n' && WWORD="$(commit x wword)"
line "${WWORD}" "${WPART}"
DESC="word: 关键字命中整词（连字符算边界）"
denies "${GH}" "${L}"
says "kw:widg"
git -C "${R}" checkout -q main

line "${KW}" "1111111111111111111111111111111111111111"
DESC="本地没有远端 oid 时退回扫全部历史"
denies "${GH}" "${L}"

git -C "${R}" reset -q --hard "${CLEAN}"
printf 'bin\0ary %s\0' "${AWS}" > "${R}/blob.bin" && git -C "${R}" add blob.bin
printf 'blob.bin -diff\n' > "${R}/.gitattributes" && git -C "${R}" add .gitattributes
SEC="$(commit x secret)"
line "${SEC}" "${CLEAN}"
DESC="二进制 / -diff 文件里的密钥"
denies "${GH}" "${L}"
says "secret:aws"
lacks "${AWS}"
line "${SEC}" "${CLEAN}"
DESC="放行 aws 后不拦"
allows "${GH}" "${L}" GITGATOR_SCAN_ALLOW=secret:aws

git -C "${R}" reset -q --hard "${CLEAN}"
MSG="$(commit x 'fix acmecorp bug')"
line "${MSG}" "${CLEAN}"
DESC="提交说明命中"
denies "${GH}" "${L}"
git -C "${R}" reset -q --hard "${CLEAN}"
WHO="$(commit x 'plain' 'me@acmecorp.com')"
line "${WHO}" "${CLEAN}"
DESC="作者邮箱命中"
denies "${GH}" "${L}"
git -C "${R}" reset -q --hard "${CLEAN}"
put acmecorp-notes.txt 'x\n' && FN="$(commit x fname)"
line "${FN}" "${CLEAN}"
DESC="文件名命中"
denies "${GH}" "${L}"
DESC="ref 名命中"
denies "${GH}" "refs/heads/acmecorp ${CLEAN} refs/heads/acmecorp ${ZEROS}"
git -C "${R}" tag -a v1 -m 'release for acmecorp' "${CLEAN}"
TAG="$(git -C "${R}" rev-parse v1)"
DESC="附注 tag 说明命中"
denies "${GH}" "refs/tags/v1 ${TAG} refs/tags/v1 ${ZEROS}"
DESC="删除远端 ref 不扫"
allows "${GH}" "(delete) ${ZEROS} refs/heads/acmecorp ${CLEAN}"

git -C "${R}" reset -q --hard "${CLEAN}"
H64="$(printf lfs-content | shasum -a 256)"
H64="${H64%% *}"
put big.dat "version https://git-lfs.github.com/spec/v1\noid sha256:${H64}\nsize 11\n" && LFS="$(commit x lfs)"
line "${LFS}" "${CLEAN}"
DESC="LFS 指针读不到真实内容"
denies "${GH}" "${L}"
says "lfs-unreadable"
mkdir -p "${R}/.git/lfs/objects/${H64:0:2}/${H64:2:2}"
printf 'has acmecorp inside' > "${R}/.git/lfs/objects/${H64:0:2}/${H64:2:2}/${H64}"
line "${LFS}" "${CLEAN}"
DESC="LFS 真实内容命中"
denies "${GH}" "${L}"
says "[LFS]"
printf 'clean' > "${R}/.git/lfs/objects/${H64:0:2}/${H64:2:2}/${H64}"
line "${LFS}" "${CLEAN}"
DESC="LFS 真实内容干净"
allows "${GH}" "${L}"

line "${KW}" "${CLEAN}"
DESC="没有 ssh 配置的别名按别名本身扫"
denies "unknown-alias:me/repo.git" "${L}"
line "${CLEAN}" "${BASE}"
DESC="关键字表缺失 fail-closed"
denies "${GH}" "${L}" GITGATOR_POLICY_DIR="${TMP}/none"
says "$(M scan.keywords_unreadable $'\001' '' | sed 's/\x01.*//')"

# ---- 目的地已有的对象：ls-remote 实时排除 ----
BARE="${TMP}/dest.git"
git clone -q --bare "${R}" "${BARE}"
git --git-dir="${BARE}" update-ref refs/heads/main "${KW}"
git -C "${R}" reset -q --hard "${KW}"
put on-top.txt 'clean\n'
TOP="$(commit x on-top)"
L="refs/heads/feature ${TOP} refs/heads/feature ${ZEROS}"
DESC="新分支：目的地已有的历史不重扫"
allows "${BARE}" "${L}" GITGATOR_SCAN_OFFLINE=
DESC="同上但离线：退回扫全部历史"
denies "${BARE}" "${L}" GITGATOR_SCAN_OFFLINE=1
DESC="目的地不可达：退回扫全部历史"
denies "${TMP}/no-such.git" "${L}" GITGATOR_SCAN_OFFLINE=
# 推送地址 B 已是改写结果；ls-remote 对 B 再套一次 insteadOf 会问到 C（C 有 KW）。不能拿 C 的历史当排除集
CLEAN_DEST="${TMP}/clean-dest.git"
git clone -q --bare "${R}" "${CLEAN_DEST}"
git --git-dir="${CLEAN_DEST}" update-ref refs/heads/main "${CLEAN}"
git -C "${R}" config "url.${BARE}.insteadOf" "${CLEAN_DEST}"
DESC="ls-remote 二次改写到别的仓：退回扫全部历史"
denies "${CLEAN_DEST}" "${L}" GITGATOR_SCAN_OFFLINE=
git -C "${R}" config --unset "url.${BARE}.insteadOf"

# ---- 位置字段也要脱敏；放行标记只认文件内容 ----
git -C "${R}" reset -q --hard "${CLEAN}"
DESC="ref 名里的密钥"
denies "${GH}" "refs/heads/${AWS} ${CLEAN} refs/heads/${AWS} ${ZEROS}"
lacks "${AWS}"
put "${AWS}.txt" 'x\n'
put 'push-scan:allow.txt' 'x\n'
NAMES="$(commit x names)"
line "${NAMES}" "${CLEAN}"
DESC="文件名里的密钥，同目录有带放行标记的文件名"
denies "${GH}" "${L}"
lacks "${AWS}"

# ---- 行内放行标记 ----
git -C "${R}" reset -q --hard "${CLEAN}"
put fixture.txt "fake: ${AWS} # push-scan:allow\n"
FIX="$(commit x fixture)"
line "${FIX}" "${CLEAN}"
DESC="行内 push-scan:allow 不判"
allows "${GH}" "${L}"
put fixture.txt "fake: ${AWS}\n"
FIX2="$(commit x fixture2)"
line "${FIX2}" "${FIX}"
DESC="去掉标记照拦"
denies "${GH}" "${L}"

line "${FIX2}" "${FIX}"
DESC="网关 URL 交给服务端判"
allows "file:///Users/gitgator/repos/me/x.git" "${L}"

# ---- allow 清单：<仓> <路径通配> <规则通配> ----
git -C "${R}" reset -q --hard "${CLEAN}"
mkdir -p "${R}/fix/sub"
put fix/sub/k.txt "${AWS}\nAcmeCorp\n"
ALW_ONLY="$(commit x allow-only)"
put k.txt "${AWS}\n"
ALW="$(commit x allow-list)"
AL="${GITGATOR_POLICY_DIR}/allow"
printf '# 注释\ngithub.com/ME/public-repo fix/**/*.txt secret:*\n' > "${AL}"
line "${ALW_ONLY}" "${CLEAN}"
DESC="allow 放过本仓命中路径的规则，没点名的关键字照拦"
denies "${GH}" "${L}"
says "kw:acmecorp"
lacks "secret:aws"
line "${ALW}" "${CLEAN}"
DESC="allow 路径外的同一密钥照拦"
denies "${GH}" "${L}" GITGATOR_SCAN_ALLOW=kw:acmecorp
says "k.txt ("
line "${ALW_ONLY}" "${CLEAN}"
DESC="allow 只对点名的仓生效"
denies "git@github.com:me/other-repo.git" "${L}" GITGATOR_SCAN_ALLOW=kw:acmecorp
DESC="allow 命中路径 + 放行关键字后放行"
allows "${GH}" "${L}" GITGATOR_SCAN_ALLOW=kw:acmecorp
printf 'github.com/me/public-repo fix/**\n' > "${AL}"
DESC="allow 行格式不对：fail-closed"
denies "${GH}" "${L}" GITGATOR_SCAN_ALLOW=kw:acmecorp
says "$(M scan.allow_cols 1)"
git -C "${R}" reset -q --hard "${CLEAN}"
mkdir -p "${R}/fix/sub" "${R}/src"
put fix/sub/k.txt "${AWS}\n" && put src/leak.txt "${AWS}\n" && ALW_DUP="$(commit x allow-dup)"
printf 'github.com/me/public-repo fix/**/*.txt secret:*\n' > "${AL}"
line "${ALW_DUP}" "${CLEAN}"
DESC="同一内容同时放进 allow 路径和别的路径：别的路径照拦"
denies "${GH}" "${L}"
says "src/leak.txt ("
rm -f "${AL}"

# ---- 只报目的地旧版本里没有的行（KW 上 a.txt 已有关键字行、目录里已有 acmecorp-notes.txt）----
git -C "${R}" reset -q --hard "${KW}"
put acmecorp-notes.txt 'x\n' && OLDFN="$(commit x old-fname)"
put a.txt 'line1\nwe use AcmeCorp here\nmore clean text\n' && EDIT="$(commit x edit)"
line "${EDIT}" "${OLDFN}"
DESC="改已有命中的文件、只加干净行：旧行不重拦"
allows "${GH}" "${L}"
put sibling.txt 'x\n' && SIB="$(commit x sibling)"
line "${SIB}" "${OLDFN}"
DESC="同目录加新文件：已有的命中文件名不重拦"
allows "${GH}" "${L}"
put a.txt 'line1\nwe use AcmeCorp here\nmore clean text\nand acmecorp again\n' && MORE="$(commit x more)"
line "${MORE}" "${OLDFN}"
DESC="同一文件新加命中行照拦，只报新行"
denies "${GH}" "${L}"
says "a.txt"
says ":4  kw:acmecorp"
lacks ":2  kw:acmecorp"
git -C "${R}" reset -q --hard "${OLDFN}"
put a.txt 'line1\nwe use AcmeCorp here\ncopy tail\n' && put z_new.txt 'line1\nwe use AcmeCorp here\ncopy tail\n' && CPY="$(commit x copy)"
line "${CPY}" "${OLDFN}"
DESC="同一新内容复制到新路径：旧行豁免只给原路径，新路径照拦"
denies "${GH}" "${L}"
says "z_new.txt ("
lacks "a.txt ("
git -C "${R}" reset -q --hard "${OLDFN}"
git -C "${R}" mv a.txt b.txt && MV="$(commit x rename)"
line "${MV}" "${OLDFN}"
DESC="纯改名：内容对象目的地已有，不上传也不扫"
allows "${GH}" "${L}"
printf 'clean tail\n' >> "${R}/b.txt" && git -C "${R}" add b.txt && MVE="$(commit x rename-edit)"
line "${MVE}" "${OLDFN}"
DESC="改名又改内容：新路径没有旧版本，整份扫"
denies "${GH}" "${L}"
git -C "${R}" reset -q --hard "${SEC}"
printf 'bin\0ary %s\0more\0' "${AWS}" > "${R}/blob.bin" && git -C "${R}" add blob.bin && BIN2="$(commit x bin2)"
line "${BIN2}" "${SEC}"
DESC="没有换行的二进制文件改了就整份扫"
denies "${GH}" "${L}"

# ---- 服务端模式：带网关令牌头查可见性 ----
SNAP="${TMP}/snapshot"
: > "${SNAP}"
# sscan <owner/repo> <receive 行> -> $RC / $ERR
sscan() {
  ERR="$(cd "${R}" && printf '%s\n' "$2" | env -u GITGATOR_SCAN_CURL perl "${S}" --server "${GITGATOR_POLICY_DIR}" "${GITGATOR_SCAN_CURL}" "${HDR}" "$1" "${SNAP}" "https://github.com/$1.git" 2>&1)"
  RC=$?
}
DESC="服务端：令牌查到私有，关键字放行"
sscan me/private-repo "${CLEAN} ${KW} refs/heads/main"
if [[ ${RC} == 0 ]]; then ok "${DESC}"; else no "${DESC}（rc=${RC} ${ERR}）"; fi
grep -q " -H @${HDR} " "${CURL_LOG}" && ok "服务端以 -H @头文件 传令牌" || no "服务端没带令牌头文件"
DESC="服务端：私有仓不豁免密钥格式"
sscan me/private-repo "${CLEAN} ${SEC} refs/heads/main"
if [[ ${RC} == 1 ]]; then ok "${DESC}"; else no "${DESC}（rc=${RC}）"; fi
says "$(M scan.vis.private)"
DESC="服务端：公开仓拦关键字"
sscan me/public-repo "${CLEAN} ${KW} refs/heads/main"
if [[ ${RC} == 1 ]]; then ok "${DESC}"; else no "${DESC}（rc=${RC}）"; fi
says "$(M scan.vis.public)"
# 服务端收的 slug 已由 gitgator-serve 规范化：原样用，不再剥 .git（me/widget.git 与 me/widget 是两个仓）
printf 'github.com/me/public-repo fix/** *\n' > "${AL}"
DESC="服务端：allow 点名的仓本身放行"
sscan me/public-repo "${CLEAN} ${ALW_ONLY} refs/heads/main"
if [[ ${RC} == 0 ]]; then ok "${DESC}"; else no "${DESC}（rc=${RC} ${ERR}）"; fi
DESC="服务端：me/public-repo.git 不套用 me/public-repo 的 allow"
sscan me/public-repo.git "${CLEAN} ${ALW_ONLY} refs/heads/main"
if [[ ${RC} == 1 ]]; then ok "${DESC}"; else no "${DESC}（rc=${RC} ${ERR}）"; fi
: > "${CURL_LOG}"
sscan me/private-repo.git "${CLEAN} ${KW} refs/heads/main"
grep -q 'repos/me/private-repo\.git$' "${CURL_LOG}" && ok "服务端：可见性按原样 slug 查（不剥 .git）" || no "服务端可见性没按原样 slug 查：$(cat "${CURL_LOG}")"
DESC="服务端：slug 不是规范化小写就拒"
sscan Me/public-repo "${CLEAN} ${CLEAN} refs/heads/main"
if [[ ${RC} != 0 ]] && [[ ${ERR} == *"$(M scan.bad_slug)"* ]]; then ok "${DESC}"; else no "${DESC}（rc=${RC} ${ERR}）"; fi
: > "${AL}"

# ---- --visibility：gitgator visibility 复用的同一个判断 ----
vis() { perl "${S}" --visibility "${GITGATOR_SCAN_CURL}" "${HDR}" "$1" 2>&1; }
[[ $(vis me/private-repo) == private ]] && ok "--visibility 私有" || no "--visibility 私有：$(vis me/private-repo)"
[[ $(vis me/public-repo) == public ]] && ok "--visibility 公开" || no "--visibility 公开"
: > "${CURL_LOG}" && vis me/public-repo.git > /dev/null
grep -q 'repos/me/public-repo\.git$' "${CURL_LOG}" && ok "--visibility 不剥 .git：按 gitgator-serve 传的 slug 原样查" || no "--visibility 剥了 .git：$(cat "${CURL_LOG}")"
[[ $(vis me/garbled-repo) == unknown ]] && ok "--visibility 200 但解析不出 → unknown" || no "--visibility 解析不出"
vis '../etc' > /dev/null && no "--visibility 收了非法仓名" || ok "--visibility 拒非法仓名"
for bad in "me/.x" "me/x;y" "me/x/y"; do vis "${bad}" > /dev/null && no "--visibility 收了 ${bad}" || ok "--visibility 拒 ${bad}"; done

# ---- 关键字表格式：word: 后为空 ----
printf 'acmecorp\n# x\nword:  \n' > "${GITGATOR_POLICY_DIR}/keywords"
line "${CLEAN}" "${BASE}"
DESC="word: 后为空：格式错误，按拦截处理"
denies "${GH}" "${L}"
says "$(M scan.keyword_empty 3)"
printf '# 注释行不算\nacmecorp\nword:widg\n' > "${GITGATOR_POLICY_DIR}/keywords"

printf '\npass=%d fail=%d\n' "${pass}" "${fail}"
[[ ${fail} -eq 0 ]]
