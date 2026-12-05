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
export GITGATOR_SCAN_OFFLINE=1 # 假 GitHub 地址不真连；ls-remote 排除另用本地裸仓测
mkdir -p "${GITGATOR_POLICY_DIR}"
printf '# 注释行不算\nacmecorp\nword:widg\n' > "${GITGATOR_POLICY_DIR}/keywords"
# 假 curl：private-repo 回 404（私有），flaky-repo 回 000（查不到），其余 200（公开）
export GITGATOR_SCAN_CURL="${GITGATOR_POLICY_DIR}/fake-curl"
printf '#!/bin/sh\nfor a; do u="$a"; done\ncase "$u" in */private-repo) printf 404 ;; */flaky-repo) printf 000 ;; *) printf 200 ;; esac\n' > "${GITGATOR_SCAN_CURL}"
chmod +x "${GITGATOR_SCAN_CURL}"
GH="git@github.com:me/public-repo.git"
PRIV="git@github.com:me/private-repo.git"
SKIP="git@code.example.com:team/x.git"
printf 'code.example.com\n' > "${GITGATOR_POLICY_DIR}/skip-hosts"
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
line "${KW}" "${CLEAN}"
DESC="推往 skip-hosts 里的主机不扫"
allows "${SKIP}" "${L}"
line "${KW}" "${CLEAN}"
DESC="私有仓（GitHub 匿名 404）豁免关键字"
allows "${PRIV}" "${L}"
DESC="可见性查不到（超时 / 限流）按公开扫"
denies "git@github.com:me/flaky-repo.git" "${L}"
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
DESC="私有仓不豁免密钥格式"
denies "${PRIV}" "${L}"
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
says "读不到关键字表"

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
says "allow 第 1 行"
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

printf '\npass=%d fail=%d\n' "${pass}" "${fail}"
[[ ${fail} -eq 0 ]]
