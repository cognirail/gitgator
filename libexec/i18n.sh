# shellcheck shell=bash
# i18n.sh —— msg <key> [参数…]：取 i18n/<lang> 里 key 的值当 printf 格式，按顺序填参数输出（不带换行）。
#   文件一行一条 key=value；值里 \n 是换行，\\ 是反斜杠。与 i18n.pl 共用同一份文件。
#   语言 GG_LANG（zh|en）：调用方没设就读同目录 policy/lang（网关），都没有按 zh。
#   key 在所选语言里缺就回落 zh，zh 也缺就输出 key 本身（不静默输出空串）。
GG_I18N_DIR="${BASH_SOURCE[0]%/*}"
if [[ ${GG_LANG:-} != zh && ${GG_LANG:-} != en ]]; then
  GG_LANG=''
  { IFS= read -r GG_LANG < "${GG_I18N_DIR}/policy/lang"; } 2> /dev/null || :
  [[ ${GG_LANG} == en ]] || GG_LANG=zh
fi
msg() {
  local k="$1" f l
  shift
  for l in "${GG_LANG}" zh; do
    f="$(/usr/bin/awk -v k="${k}=" 'index($0, k) == 1 { print substr($0, length(k) + 1); found = 1; exit } END { exit !found }' "${GG_I18N_DIR}/i18n/${l}" 2> /dev/null)" && break
  done || { printf '%s' "${k}"; return 0; }
  # shellcheck disable=SC2059 # 格式来自语言文件
  printf -- "${f}" "$@"
}
