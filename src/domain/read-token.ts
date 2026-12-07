// 只读令牌（fine-grained，只给 canary 所在 owner 的 contents:read）：格式、续期阈值、read gate 判决。
// read gate 证明两件事：这把令牌读得到私有 canary，且 API 与 git 都写不进去。
import type { TokenExpiry } from './token-expiry.ts';
import { isTokenFormat } from './write-token.ts';

/** 剩余不足 30 天就重新申请（同旧版 READ_RENEW_DAYS） */
export const READ_RENEW_DAYS = 30;

const FINE_GRAINED = /^github_pat_[\w-]+$/;
const GIT_PUSH_DENIED = /403|denied|not granted/;

/** 先过通用令牌格式，再要求是 fine-grained（classic 令牌没有按仓限权） */
export function isReadTokenFormat(token: string): boolean {
  return isTokenFormat(token) && FINE_GRAINED.test(token);
}

/** 浏览器里预填好的 fine-grained 令牌申请页 */
export function readTokenRequestUrl(owner: string): string {
  const query = new URLSearchParams({
    name: `gitgator-read-${owner}`,
    description: 'gitgator read-only',
    target_name: owner,
    contents: 'read',
  });
  return `https://github.com/settings/personal-access-tokens/new?${query.toString()}`;
}

export interface CanaryRead {
  readonly status: number | 'network';
  /** API 明确给出 private: true 才算 */
  readonly isPrivate: boolean;
  readonly expiry: TokenExpiry;
}

export type ReadGateVerdict =
  | { readonly ok: true; readonly expiry: TokenExpiry }
  | { readonly ok: false; readonly reason: 'noCanary' }
  | { readonly ok: false; readonly reason: 'noToken' }
  | { readonly ok: false; readonly reason: 'notFineGrained' }
  | { readonly ok: false; readonly reason: 'readFailed'; readonly status: number | 'network' }
  | { readonly ok: false; readonly reason: 'notPrivate' }
  | { readonly ok: false; readonly reason: 'expiryBad' }
  | { readonly ok: false; readonly reason: 'expired' }
  | { readonly ok: false; readonly reason: 'apiWritable'; readonly status: number | 'network' }
  | { readonly ok: false; readonly reason: 'gitWritable' }
  | { readonly ok: false; readonly reason: 'gitUnexpected' };

/** 读这一步：200 且私有；过期头坏了或已过期也算不过（没有过期头 = 不过期，接受） */
export function judgeCanaryRead(read: CanaryRead): ReadGateVerdict | undefined {
  if (read.status !== 200) {
    return { ok: false, reason: 'readFailed', status: read.status };
  }
  if (!read.isPrivate) {
    return { ok: false, reason: 'notPrivate' };
  }
  if (read.expiry.state === 'bad') {
    return { ok: false, reason: 'expiryBad' };
  }
  return read.expiry.state === 'ok' && read.expiry.days < 0
    ? { ok: false, reason: 'expired' }
    : undefined;
}

/** git 直推必须失败，且失败原因是权限（不是网络或别的错） */
export function judgeGitPush(isPushed: boolean, output: string): ReadGateVerdict | undefined {
  if (isPushed) {
    return { ok: false, reason: 'gitWritable' };
  }
  return GIT_PUSH_DENIED.test(output) ? undefined : { ok: false, reason: 'gitUnexpected' };
}

/** 已有令牌够用：gate 通过，且不过期或剩余天数够 */
export function isReadTokenFresh(verdict: ReadGateVerdict): boolean {
  return verdict.ok && (verdict.expiry.state !== 'ok' || verdict.expiry.days >= READ_RENEW_DAYS);
}
