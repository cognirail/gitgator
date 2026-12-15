// 网关对推送者说的每一句话（拒因、提示、扫描报告）的结构化形式；文案由 i18n 按语言渲染，判据里不拼字符串。
import type { GitlabRuleIssue } from './gitlab.ts';
import type { LeaseIssue } from './receive.ts';
import type { TargetIssue } from './gateway-target.ts';

export type Visibility = 'private' | 'public' | 'unknown';

export interface ReportedHit {
  readonly location: string;
  readonly line: number;
  readonly ruleId: string;
  /** 已遮住密钥、已还原成可显示文本 */
  readonly match: string;
}

export interface ScanVerdict {
  readonly repository: string;
  readonly visibility: Visibility;
  readonly hits: readonly ReportedHit[];
  readonly unreadableLfs: readonly { readonly location: string; readonly sha256: string }[];
  /** 可复制的 allow add 参数「<路径> <规则>」，只来自文件内容命中 */
  readonly suggestions: readonly string[];
}

export type GatewayNotice = ServeNotice | PreReceiveNotice;

/** 入口与仓标识（serve） */
export type ServeNotice =
  | { readonly code: 'usageCheck' }
  | { readonly code: 'usageRepository'; readonly mode: string }
  | { readonly code: 'unknownMode'; readonly mode: string }
  | { readonly code: 'target'; readonly issue: TargetIssue }
  | { readonly code: 'chainFailed' }
  | { readonly code: 'partMissing'; readonly part: string }
  | { readonly code: 'cacheRootIsLink'; readonly path: string }
  | { readonly code: 'cacheUnavailable' }
  | { readonly code: 'cachePathUnexpected'; readonly raw: string }
  | { readonly code: 'cacheInitFailed'; readonly slug: string }
  | { readonly code: 'hooksNotPinned'; readonly repository: string; readonly hooks: string }
  /** upstream：显示用的上游名，GitHub 或 GitLab 主机名 */
  | { readonly code: 'refreshFailed'; readonly slug: string; readonly upstream: string }
  | { readonly code: 'gitlabTokenMissing'; readonly host: string; readonly file: string }
  | { readonly code: 'upstreamClearFailed'; readonly slug: string }
  | { readonly code: 'forkLookupFailed'; readonly slug: string; readonly status: string }
  | { readonly code: 'forkFetchFailed'; readonly parent: string };

/** 缓存仓的 pre-receive */
export type PreReceiveNotice =
  | { readonly code: 'slugMissing' }
  | { readonly code: 'wrongRepository'; readonly slug: string }
  | { readonly code: 'receiveInputInvalid' }
  | { readonly code: 'snapshotFailed'; readonly slug: string; readonly upstream: string }
  | { readonly code: 'lease'; readonly issue: LeaseIssue; readonly upstream: string }
  | { readonly code: 'gitlabRule'; readonly issue: GitlabRuleIssue }
  | { readonly code: 'identityLogFailed'; readonly ref: string }
  | {
      readonly code: 'identityMismatch';
      readonly ref: string;
      readonly wanted: string;
      readonly lines: readonly string[];
    }
  | { readonly code: 'policyUnreadable'; readonly file: string }
  | { readonly code: 'keywordEmpty'; readonly line: number }
  | { readonly code: 'allowColumns'; readonly line: number }
  | { readonly code: 'scanBlocked'; readonly verdict: ScanVerdict }
  | { readonly code: 'upstreamRejected'; readonly upstream: string; readonly output: string }
  | { readonly code: 'readbackFailed' }
  | { readonly code: 'forwardUnknown'; readonly upstream: string; readonly output: string }
  | { readonly code: 'unexpectedError'; readonly detail: string };

/** 键必须恰好是 PreReceiveNotice 的全部 code：漏一个或多一个都编译不过 */
const PRE_RECEIVE_CODES: Readonly<Record<PreReceiveNotice['code'], true>> = {
  slugMissing: true,
  wrongRepository: true,
  receiveInputInvalid: true,
  snapshotFailed: true,
  lease: true,
  gitlabRule: true,
  identityLogFailed: true,
  identityMismatch: true,
  policyUnreadable: true,
  keywordEmpty: true,
  allowColumns: true,
  scanBlocked: true,
  upstreamRejected: true,
  readbackFailed: true,
  forwardUnknown: true,
  unexpectedError: true,
};

export function isPreReceiveNotice(notice: GatewayNotice): notice is PreReceiveNotice {
  return Object.hasOwn(PRE_RECEIVE_CODES, notice.code);
}
