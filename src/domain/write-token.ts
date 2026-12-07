// 网关写令牌（classic PAT，scope 恰为 repo, workflow）：格式、校验判据、落盘内容。
// 令牌只在内存、stdin 与 0600 文件里出现；这里的函数不把它放进任何报错或判决里。
import { REQUIRED_TOKEN_SCOPES } from './gateway-check-report.ts';

const TOKEN_FORMAT = /^(?:ghp_[A-Za-z0-9]{36}|github_pat_\w{60,})$/;

export const AUTH_HEADER_NEXT = '.gh-auth-header.new';
export const GIT_CREDENTIALS = '.git-credentials';
export const GIT_CREDENTIALS_NEXT = '.git-credentials.new';

export function isTokenFormat(token: string): boolean {
  return TOKEN_FORMAT.test(token);
}

export type WriteTokenVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'status'; readonly status: number | 'network' }
  | { readonly ok: false; readonly reason: 'scopes'; readonly scopes: string | undefined }
  | { readonly ok: false; readonly reason: 'login'; readonly login: string | undefined };

/** GET /user 的结果 → 判决：200、scope 恰为 repo, workflow、login 与配置相同（大小写敏感，同旧版） */
export function judgeWriteToken(
  response:
    | {
        readonly status: 200;
        readonly scopes: string | undefined;
        readonly login: string | undefined;
      }
    | { readonly status: number | 'network' },
  login: string,
): WriteTokenVerdict {
  if (response.status !== 200 || !('scopes' in response)) {
    return { ok: false, reason: 'status', status: response.status };
  }
  if (response.scopes?.trim() !== REQUIRED_TOKEN_SCOPES) {
    return { ok: false, reason: 'scopes', scopes: response.scopes };
  }
  return response.login === login
    ? { ok: true }
    : { ok: false, reason: 'login', login: response.login };
}

/** 网关 git 带凭据联网读的两份文件（gitgator 0600） */
export function authHeaderText(token: string): string {
  return `Authorization: token ${token}\n`;
}

export function gitCredentialsText(login: string, token: string): string {
  return `https://${login}:${token}@github.com\n`;
}

const CANARY_BASE = 'gitgator-canary';

/** canary 候选名：gitgator-canary、gitgator-canary-2、-3 … */
export function canaryName(attempt: number): string {
  return attempt <= 1 ? CANARY_BASE : `${CANARY_BASE}-${String(attempt)}`;
}

/** 本地时间 YYYYmmddHHMMSS（同旧版 date +%Y%m%d%H%M%S） */
export function localStamp(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return [
    String(now.getFullYear()),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
}

/** pending-revoke 下旧 header 的文件名：<本地时间>.header（同旧版） */
export function pendingRevokeName(now: Date): string {
  return `${localStamp(now)}.header`;
}
