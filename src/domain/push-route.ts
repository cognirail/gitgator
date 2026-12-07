// 全局推送改写：你的 ~/.gitconfig 里四条 url.gitgator::<前缀>.pushInsteadOf，让所有推送先经 remote helper 分流。
// 判据与旧版 route_ok 相同：每个键恰好一个值、等于前缀本身。

export const PUSH_PREFIXES = ['git@', 'http://', 'https://', 'ssh://'] as const;

export function pushRouteKey(prefix: string): string {
  return `url.gitgator::${prefix}.pushInsteadOf`;
}

/** 每个键 get-all 的结果（undefined = 没有这个键） */
export function isPushRouteOn(values: ReadonlyMap<string, readonly string[] | undefined>): boolean {
  return PUSH_PREFIXES.every((prefix) => {
    const current = values.get(pushRouteKey(prefix));
    return current?.length === 1 && current[0] === prefix;
  });
}

/** /usr/local/bin 里的 helper 链接是本工具的：readlink 恰为 <入口>/git-remote-gitgator */
export function isOwnHelperLink(target: string | undefined, entry: string): boolean {
  return target === `${entry}/git-remote-gitgator`;
}

/** 键名与值都可能含 . * 等：当 git config 的值正则用时逐字转义 */
export function escapeRegex(text: string): string {
  return text.replaceAll(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);
}

/** 只匹配恰为 value 的值 */
export function exactValuePattern(value: string): string {
  return `^${escapeRegex(value)}$`;
}

/** 首次改写前给 ~/.gitconfig 留的备份；没有 gitconfig 时留 .absent 标记 */
export const GITCONFIG_BACKUP_SUFFIX = '.gitgator-backup';
export const GITCONFIG_ABSENT_SUFFIX = '.gitgator-backup.absent';

/** 第 6 步两次探测通过后在你的家目录留的标记：~/.gitgator-probe-allow、~/.gitgator-probe-deny */
export const PROBE_MARKERS = ['.gitgator-probe-allow', '.gitgator-probe-deny'] as const;
