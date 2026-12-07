// 卸载的每一项：先 decide 判归属与动作，真跑时再 apply；dry-run 只调 decide。两者共用同一个判据，
// 所以 dry-run 的计划就是真跑会做的事（不另写一份叙述）。

export type UninstallAction =
  /** 本工具的，删掉 */
  | 'delete'
  /** 恢复成本工具改动前的值 */
  | 'restore'
  /** 是本工具的但按规则留下（如写令牌未确认撤销） */
  | 'keep'
  /** 不存在或不是本工具的，不碰 */
  | 'skip'
  /** 判不出或执行失败 */
  | 'fail';

export interface UninstallDecision {
  readonly action: UninstallAction;
  /** 给人看的对象（路径、键名、账号名），不含任何值或令牌 */
  readonly target: string;
  /** 机器可读的原因代码（批 4 渲染成文案） */
  readonly reason: string;
}

export interface UninstallItem {
  readonly id: string;
  decide(): Promise<UninstallDecision>;
  /** 只在 decide 给出 delete / restore 时调用 */
  apply(): Promise<void>;
}

export interface UninstallReportRow extends UninstallDecision {
  readonly id: string;
}

export function hasFailure(rows: readonly UninstallReportRow[]): boolean {
  return rows.some((row) => row.action === 'fail');
}

/** 版本目录名：<16 位清单哈希>-<随机后缀>，或旧版迁移时的 legacy */
const RELEASE_NAME = /^[0-9a-f]{16}-[A-Za-z0-9]+$/;

export function isReleaseDirectoryName(name: string, legacy: string): boolean {
  return name === legacy || RELEASE_NAME.test(name);
}

/** 网关账号家目录里本工具写的条目：显式清单，不按前缀圈 */
export const GATEWAY_HOME_ENTRIES = [
  '.gh-auth-header',
  '.gh-auth-header.new',
  '.git-credentials',
  '.git-credentials.new',
  'pending-revoke',
  'repos',
  '.gitconfig',
] as const;

/** 写令牌没确认撤销时留下的条目：留着它才能再去撤销 */
export const WRITE_TOKEN_ENTRIES: readonly string[] = ['.gh-auth-header', 'pending-revoke'];

/** 目录里只有这些名字（日志轮转出来的 push.jsonl、push.jsonl.1 …）才整个删 */
export function isOnlyLogFiles(names: readonly string[], base: string): boolean {
  return names.every((name) => name === base || name.startsWith(`${base}.`));
}
