// 仓可见性：GitHub API 明确返回 private: true 才算私有。拿不到明确布尔值就隔 1、2、4 秒重试，仍不行按 unknown（调用方按公开扫）。
import type { Visibility } from '../domain/gateway-notice.ts';
import type { GithubApi } from '../port/github-api.ts';

export type Sleep = (milliseconds: number) => Promise<void>;

const RETRY_WAITS_MS = [0, 1000, 2000, 4000] as const;

export async function probeVisibility(
  api: Pick<GithubApi, 'getRepository'>,
  slug: string,
  sleep: Sleep,
): Promise<Visibility> {
  for (const wait of RETRY_WAITS_MS) {
    await sleep(wait);
    const lookup = await api.getRepository(slug);
    if (lookup.ok && lookup.isPrivate !== undefined) {
      return lookup.isPrivate ? 'private' : 'public';
    }
  }
  return 'unknown';
}
