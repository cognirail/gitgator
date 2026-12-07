// 以某把令牌（只读令牌或你自己的 gh 令牌）调 GitHub REST API：读 canary、试写 contents。
// 令牌由实现在构造时持有，不出现在返回值里。
import type { CanaryRead } from '../domain/read-token.ts';

export interface ContentsWrite {
  readonly status: number | 'network';
  /** x-ratelimit-remaining 为 0：403 是限流，不是没权限 */
  readonly isRateLimited: boolean;
}

export interface GithubContents {
  /** GET /repos/<slug>：状态、private、过期头 */
  readCanary(slug: string): Promise<CanaryRead>;
  /** PUT /repos/<slug>/contents/<path>，内容固定的一个小文件 */
  writeFile(slug: string, path: string): Promise<ContentsWrite>;
}
