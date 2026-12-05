#!/bin/bash
# =============================================================================
# i18n.test.sh —— 语言文件一致性：zh 与 en 的 key 集合相同、每条 %s 个数相同、格式合法；
#   源码与测试里引用的每个 key 都在文件里（含 uninstall 状态词这类动态拼出的 key）；
#   en 里不留中文（选语言的提示本身是双语，除外）；msg 的回落：缺 key 回 zh，再缺输出 key 本身。
# 用法   bash test/i18n.test.sh
# =============================================================================
set -u
here="$(cd "$(dirname "$0")" && pwd -P)"
root="${here}/.."
dir="${root}/libexec/i18n"
pass=0 fail=0
ok() { pass=$((pass + 1)); echo "PASS: $1"; }
ko() { fail=$((fail + 1)); echo "FAIL: $1"; }

keys() { /usr/bin/sed -n 's/=.*//p' "$1"; }
for l in zh en; do
  bad="$(/usr/bin/grep -nvE '^[A-Za-z0-9_.-]+=' "${dir}/${l}")"
  [[ -z ${bad} ]] && ok "${l}：每行都是 key=value" || ko "${l} 有不合格的行：${bad}"
  dup="$(keys "${dir}/${l}" | sort | uniq -d)"
  [[ -z ${dup} ]] && ok "${l}：key 不重复" || ko "${l} 有重复 key：${dup}"
  pct="$(/usr/bin/grep -nE '%[^s]|%$' "${dir}/${l}")"
  [[ -z ${pct} ]] && ok "${l}：占位符只有 %s" || ko "${l} 有 %s 以外的 % 写法：${pct}"
done
d="$(diff <(keys "${dir}/zh" | sort) <(keys "${dir}/en" | sort))"
[[ -z ${d} ]] && ok "zh 与 en 的 key 集合相同（$(keys "${dir}/zh" | wc -l | tr -d ' ') 条）" || ko "zh 与 en 的 key 集合不同：${d}"
cnt() { /usr/bin/awk '{ k = $0; sub(/=.*/, "", k); v = substr($0, length(k) + 2); print k, gsub(/%s/, "", v) }' "$1" | sort; }
d="$(diff <(cnt "${dir}/zh") <(cnt "${dir}/en"))"
[[ -z ${d} ]] && ok "zh 与 en 每条的 %s 个数相同" || ko "%s 个数不同：${d}"
han="$(/usr/bin/grep -n '[一-鿿]' "${dir}/en" | /usr/bin/grep -v '^[0-9]*:gg\.init_ask_lang\.')"
[[ -z ${han} ]] && ok "en 里没有中文（双语的选语言提示除外）" || ko "en 里有中文：${han}"

# 源码引用的 key：bash 的 msg / msg_lead <key>，perl 的 msg(q{key}) / msg("key")；状态词按 un_note 的八个标记逐个核
src=("${root}/bin/gitgator" "${root}/bin/gh-read" "${root}/libexec/git-remote-gitgator" "${root}/libexec/gitgator-serve"
  "${root}/libexec/hooks/pre-receive" "${root}/libexec/gitgator-check" "${root}/libexec/gitgator-chain" "${root}/libexec/push-scan.pl")
used="$( {
  /usr/bin/grep -ohE '\bmsg(_lead)? "?[a-z]+\.[A-Za-z0-9_.-]*[A-Za-z0-9_]' "${src[@]}" | /usr/bin/sed -E 's/^msg(_lead)? "?//'
  /usr/bin/grep -ohE "\bmsg\(\"[a-z]+\.[A-Za-z0-9_.-]+\"" "${src[@]}" | /usr/bin/sed -E 's/^msg\("//; s/"$//'
  /usr/bin/grep -h '\bmsg(' "${src[@]}" | /usr/bin/grep -oE 'q\{[a-z]+\.[A-Za-z0-9_.-]+\}' | /usr/bin/sed -E 's/^q\{//; s/\}$//'
  /usr/bin/grep -ohE "\bmsg\(qq\{scan\.vis\.\\\$_\}\) \} qw\([^)]*\)" "${src[@]}" | /usr/bin/sed -E 's/.*qw\(//; s/\)$//' | tr ' ' '\n' | /usr/bin/sed 's/^/scan.vis./'
  for s in will_delete deleted will_restore restored checked failed kept skipped; do echo "gg.status.${s}"; done
} | /usr/bin/grep -vx 'gg\.status' | sort -u)" # gg.status 是 msg "gg.status.${s}" 的前缀，八个标记在上面逐个列
n="$(wc -l <<< "${used}" | tr -d ' ')"
miss="$(comm -23 <(echo "${used}") <(keys "${dir}/zh" | sort))"
[[ -z ${miss} ]] && ok "源码引用的 ${n} 个 key 都在语言文件里" || ko "源码引用了文件里没有的 key：${miss}"
dyn="$(/usr/bin/grep -nE '\bmsg(_lead)? "[^"]*\$' "${src[@]}" | /usr/bin/grep -v -e 'msg "gg\.status\.\${s}"' -e 'msg "\$1"')" # msg_lead 转手调用者给的 key
[[ -z ${dyn} ]] && ok "动态拼的 key 只有状态词（gg.status.\${s}，已逐个核）" || ko "有未核的动态 key：${dyn}"
[[ $(/usr/bin/grep -c 'msg(qq{' "${root}/libexec/push-scan.pl") == 1 ]] && ok "perl 侧动态 key 只有 scan.vis.*（已逐个核）" || ko "push-scan.pl 有未核的动态 key"
unused="$(comm -13 <(echo "${used}") <(keys "${dir}/zh" | sort))"
[[ -z ${unused} ]] && ok "语言文件里没有源码不用的 key" || ko "语言文件里有源码不用的 key：${unused}"
tk="$( { /usr/bin/grep -ohE '\$\((GG_LANG=zh )?[MRL] [a-z]+\.[A-Za-z0-9_.-]*[A-Za-z0-9_]' "${here}"/*.test.sh | /usr/bin/sed -E 's/.* //'
  /usr/bin/grep -ohE ':(serve|remote)\.[a-z]+\.[0-9]+$' "${here}/gitgator.test.sh" | /usr/bin/sed 's/^://'; } | sort -u)"
miss="$(comm -23 <(echo "${tk}") <(keys "${dir}/zh" | sort))"
[[ -z ${miss} ]] && ok "测试断言引用的 $(wc -l <<< "${tk}" | tr -d ' ') 个 key 都在语言文件里" || ko "测试引用了文件里没有的 key：${miss}"

# msg 的回落：en 缺的 key 回 zh；两边都缺输出 key 本身；读不到 policy/lang 按 zh
T="$(mktemp -d "${TMPDIR:-/tmp}/gg-i18n.XXXXXX")" || exit 1
mkdir -p "${T}/i18n" "${T}/policy"
cp "${root}/libexec/i18n.sh" "${root}/libexec/i18n.pl" "${T}/"
printf 'a.one=中 %%s\na.two=只有中文\n' > "${T}/i18n/zh"
printf 'a.one=en %%s\n' > "${T}/i18n/en"
echo en > "${T}/policy/lang"
r="$(env -u GG_LANG /bin/bash -c '. "$1/i18n.sh"; msg a.one x; echo; msg a.two; echo; msg a.none; echo' _ "${T}")"
[[ ${r} == $'en x\n只有中文\na.none' ]] && ok "bash msg：读 policy/lang；en 缺 key 回 zh；都缺输出 key" || ko "bash msg 回落不对：${r}"
r="$(env -u GG_LANG /usr/bin/perl -e 'require $ARGV[0]; print join("|", msg(q{a.one}, "x"), msg(q{a.two}), msg(q{a.none}))' "${T}/i18n.pl")"
[[ ${r} == 'en x|只有中文|a.none' ]] && ok "perl msg：同一份文件、同样回落" || ko "perl msg 回落不对：${r}"
rm "${T}/policy/lang"
r="$(env -u GG_LANG /bin/bash -c '. "$1/i18n.sh"; msg a.one y' _ "${T}")"
[[ ${r} == '中 y' ]] && ok "读不到 policy/lang：按 zh" || ko "读不到 lang 时不是 zh：${r}"
r="$(GG_LANG=en /usr/bin/perl -e 'require $ARGV[0]; print msg(q{a.one}, "z")' "${T}/i18n.pl")"
[[ ${r} == 'en z' ]] && ok "GG_LANG 环境变量优先于 policy/lang" || ko "GG_LANG 没生效：${r}"
rm -rf "${T}"

echo
echo "pass=${pass} fail=${fail}"
[[ ${fail} == 0 ]]
