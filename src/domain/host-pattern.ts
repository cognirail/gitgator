// 放行名单的主机模式：精确主机名，或 *. 前缀匹配任意层子域（不匹配父域本身）。
import { GITHUB_HOST } from './github.ts';

const HOST_LABEL = '[a-z0-9]([a-z0-9-]*[a-z0-9])?';
const HOST_PATTERN = new RegExp(String.raw`^(\*\.)?${HOST_LABEL}(\.${HOST_LABEL})*$`);
const WILDCARD_PREFIX = '*.';

export type HostPatternIssue = 'malformed' | 'matchesGithub';

/** 不合格时返回原因；pattern 已小写 */
export function checkHostPattern(pattern: string): HostPatternIssue | undefined {
  if (!HOST_PATTERN.test(pattern)) {
    return 'malformed';
  }
  return isHostMatch(pattern, GITHUB_HOST) || pattern.endsWith(`.${GITHUB_HOST}`)
    ? 'matchesGithub'
    : undefined;
}

/** host 已小写 */
export function isHostMatch(pattern: string, host: string): boolean {
  return pattern.startsWith(WILDCARD_PREFIX) ? host.endsWith(pattern.slice(1)) : host === pattern;
}
