// doctor 的判据：每项检查的结果、能自动修的项与它们的固定执行顺序、日志与分流的判定（同旧版 cmd_doctor）。

export type DoctorCheckId =
  | 'gatewayCheck'
  | 'legacyInstall'
  | 'legacySnapshots'
  | 'installStep'
  | 'pushRoute'
  | 'helperLink'
  | 'readRoute'
  | 'readGate'
  | 'readTokenExpiring'
  | 'probeDeny'
  | 'remoteRoute'
  | 'scanRoot'
  | 'gatewayUnlogged'
  | 'identity';

export type DoctorFix = 'install7' | 'install5' | 'readToken';

/** 改写与 helper → canary → 只读令牌：重签只读令牌要 canary 在 */
const FIX_ORDER: readonly DoctorFix[] = ['install7', 'install5', 'readToken'];

/** warn 不算失败（只读令牌快到期），其余失败让 doctor 退出 1 */
export interface DoctorFinding {
  readonly id: DoctorCheckId;
  readonly severity: 'fail' | 'warn';
  /** 原样给渲染层的上下文：owner、路径、上游输出的最后一行等 */
  readonly detail: Readonly<Record<string, string>>;
}

export interface DoctorReport {
  readonly findings: readonly DoctorFinding[];
  readonly fixes: readonly DoctorFix[];
  /** 检查了多少条推送目的地（第 7 步没做完时为 undefined） */
  readonly remoteCount: number | undefined;
}

/** 只读令牌剩余天数低于此值时提示重签 */
export const READ_RENEW_DAYS = 30;

export function orderFixes(fixes: Iterable<DoctorFix>): DoctorFix[] {
  const wanted = new Set(fixes);
  return FIX_ORDER.filter((fix) => wanted.has(fix));
}

export function isHealthy(report: DoctorReport): boolean {
  return report.findings.every((finding) => finding.severity === 'warn');
}

/** 旧版 is_local_url：file://、不含冒号、或第一个冒号前有 / */
export function isLocalUrl(url: string): boolean {
  const colon = url.indexOf(':');
  return url.startsWith('file://') || colon === -1 || url.slice(0, colon).includes('/');
}

/** 推送目的地合格：已改写到 gitgator::、本地路径、或 helper 判为放行 */
export function isRoutedRemote(url: string, route: string | undefined): boolean {
  return url.startsWith('gitgator::') || isLocalUrl(url) || route === 'pass';
}

const DAYS = 86_400_000;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 本地时间 YYYY-MM-DDTHH:MM:SS：与日志 ts 的前 19 位按字典序比 */
export function localTimestamp(date: Date): string {
  const day = `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 某天数之内的日志行：ts 是本地时间 ISO 串；解析不了或没有 ts 的行不算 */
export function recentRecords(text: string, now: Date, days: number): Record<string, unknown>[] {
  const since = localTimestamp(new Date(now.getTime() - days * DAYS));
  const records: Record<string, unknown>[] = [];
  for (const line of text.split('\n')) {
    const record = parseRecord(line);
    const { ts } = record ?? {};
    if (record !== undefined && typeof ts === 'string' && ts.slice(0, 19) >= since) {
      records.push(record);
    }
  }
  return records;
}

function parseRecord(line: string): Record<string, unknown> | undefined {
  if (line.trim() === '') {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** 分流日志有经网关的推送、网关日志却一条没有：推送没到网关，或网关没写成日志 */
export function isGatewayUnlogged(
  routeRecords: readonly Record<string, unknown>[],
  pushRecords: readonly Record<string, unknown>[],
): boolean {
  return routeRecords.some((record) => record.route === 'gateway') && pushRecords.length === 0;
}

/** git var GIT_AUTHOR_IDENT 去掉末尾的「 <秒数> <时区>」 */
export function stripIdentityTime(value: string): string {
  return value.trim().replace(/ \d+ [+-]\d{4}$/, '');
}
