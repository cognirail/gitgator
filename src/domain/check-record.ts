// install 第 4–7 步与 doctor 的逐项验证记录：每项结束（过、提示或没过）各记一条，CLI 渲染成 ✓ / ⚠ / ✗ 一行实时给人看。
// 只是给人看的进度，判决仍以各用例的 outcome / DoctorReport 为准。
// root 入口不出人话：记录经 stderr 以协议行（CHECK_LINE_PREFIX + JSON）传给 CLI，由 CLI 按界面语言渲染。
import type { CheckStatus } from './check-row.ts';

/** 不带字段的验证项（按所属步骤排） */
export const PLAIN_CHECK_KEYS = [
  // 第 4 步
  'gatewayAccount',
  'credentialHelper',
  // 第 5 步
  'writeToken',
  'canaries',
  // 第 6 步
  'readRoute',
  'canaryPerOwner',
  'ghLogout',
  // 第 7 步（pushRoute、helperLinks 与 doctor 共用）
  'loginCanary',
  'helperLinks',
  'pushRoute',
  // doctor
  'gatewaySelfCheck',
  'legacyInstall',
  'legacySnapshots',
  'installSteps',
  'probeDeny',
  'gatewayLog',
] as const;

export type PlainCheckKey = (typeof PLAIN_CHECK_KEYS)[number];

/** 带渲染上下文的验证项与各字段的类型：类型与协议行的校验都从这一张表来 */
const DETAILED_CHECK_FIELDS = {
  // 第 4–7 步共用
  previousStage: { stage: 'number' },
  stageMarker: { stage: 'number' },
  canaryPush: { canary: 'string' },
  gateSecretBlocked: { canary: 'string' },
  // 第 4 步
  invokerName: { user: 'string' },
  entryInstalled: { entry: 'string' },
  gatewayHome: { home: 'string' },
  sudoers: { file: 'string' },
  logDirectory: { path: 'string' },
  // 第 5 步
  userConfig: { file: 'string' },
  gateWorkflowPushed: { canary: 'string' },
  // 第 6、7 步
  probeMarker: { marker: 'string' },
  // 第 7 步
  gitconfigBackup: { file: 'string' },
  gateClone: { canary: 'string' },
  gatePush: { canary: 'string' },
  // doctor
  readGate: { owner: 'string' },
  localRepositories: { count: 'number' },
  remoteRoutes: { count: 'number' },
  scanRoot: { path: 'string' },
  commitIdentity: { count: 'number' },
} as const;

type DetailedFields = typeof DETAILED_CHECK_FIELDS;
type FieldValue<T> = T extends 'number' ? number : string;

export type DetailedCheckSubject = {
  [K in keyof DetailedFields]: { readonly key: K } & {
    readonly [F in keyof DetailedFields[K]]: FieldValue<DetailedFields[K][F]>;
  };
}[keyof DetailedFields];

/** 验证的是什么 */
export type CheckSubject = DetailedCheckSubject | { readonly key: PlainCheckKey };

export type CheckRecord = CheckSubject & {
  readonly status: CheckStatus;
  readonly elapsedMs: number;
};

const PLAIN_KEYS: ReadonlySet<string> = new Set(PLAIN_CHECK_KEYS);

export function isPlainSubject(subject: CheckSubject): subject is { readonly key: PlainCheckKey } {
  return PLAIN_KEYS.has(subject.key);
}

/** 不到这个时长不显示耗时：只有慢的那几项（克隆、推送、调 GitHub）值得看 */
const SHOWN_ELAPSED_MS = 1000;
const MS_PER_SECOND = 1000;

/** 要显示的耗时（秒，一位小数）；太短返回 undefined */
export function shownSeconds(record: CheckRecord): string | undefined {
  return record.elapsedMs < SHOWN_ELAPSED_MS
    ? undefined
    : (record.elapsedMs / MS_PER_SECOND).toFixed(1);
}

/** root 入口写到 stderr 的记录行前缀（同 ADMIN_STARTED_MARK，只用于显示，伪造也只影响显示） */
export const CHECK_LINE_PREFIX = 'gitgator-admin-check ';
const STATUSES: ReadonlySet<unknown> = new Set<CheckStatus>(['ok', 'warn', 'fail']);

export function formatCheckLine(record: CheckRecord): string {
  return `${CHECK_LINE_PREFIX}${JSON.stringify(record)}\n`;
}

function isKnownSubject(value: Readonly<Record<string, unknown>>): boolean {
  const { key } = value;
  if (typeof key !== 'string') {
    return false;
  }
  if (PLAIN_KEYS.has(key)) {
    return true;
  }
  if (!Object.hasOwn(DETAILED_CHECK_FIELDS, key)) {
    return false;
  }
  const fields: Readonly<Record<string, string>> =
    DETAILED_CHECK_FIELDS[key as keyof DetailedFields];
  return Object.entries(fields).every(([field, type]) => typeof value[field] === type);
}

/**
 * stderr 一行（不含换行）→ 记录；不是记录行、JSON 坏了或项不认识（CLI 与已装版本不一致）都返回 undefined，
 * 调用方把它当普通 stderr 文字原样显示，不丢信息
 */
export function parseCheckLine(line: string): CheckRecord | undefined {
  if (!line.startsWith(CHECK_LINE_PREFIX)) {
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(line.slice(CHECK_LINE_PREFIX.length));
  } catch {
    // 坏行按普通文字显示（见上），不是吞错
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Readonly<Record<string, unknown>>;
  const isValid =
    isKnownSubject(record) &&
    STATUSES.has(record.status) &&
    typeof record.elapsedMs === 'number' &&
    Number.isFinite(record.elapsedMs);
  return isValid ? (value as CheckRecord) : undefined;
}
