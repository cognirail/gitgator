// admin 入口与 CLI 之间的协议：入口 stdout 恰好写一行 JSON，至少带 kind；拒因也走这一行，退出码不变。
// 人看的进度只写 stderr。CLI 拿到这一行后按 kind 收窄成各用例自己的 outcome 类型再渲染。

/** 入口一启动就往 stderr 写的一行：CLI 据此知道 sudo 已验过、root 侧在跑（只用于显示，伪造也只影响转圈） */
export const ADMIN_STARTED_MARK = 'gitgator-admin-started';

export interface AdminLine {
  readonly kind: string;
  readonly [field: string]: unknown;
}

export class AdminProtocolError extends Error {
  constructor(detail: string, options?: ErrorOptions) {
    super(`admin entry broke the one-line JSON protocol: ${detail}`, options);
    this.name = 'AdminProtocolError';
  }
}

export function formatAdminLine(outcome: AdminLine): string {
  return `${JSON.stringify(outcome)}\n`;
}

export function parseAdminLine(stdout: string): AdminLine {
  const lines = stdout.split('\n').filter((line) => line !== '');
  if (lines.length !== 1) {
    throw new AdminProtocolError(`expected 1 line, got ${String(lines.length)}`);
  }
  let value: unknown;
  try {
    value = JSON.parse(lines[0] ?? '');
  } catch (error) {
    throw new AdminProtocolError('not JSON', { cause: error });
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AdminProtocolError('not an object');
  }
  const kind: unknown = (value as Record<string, unknown>).kind;
  if (typeof kind !== 'string') {
    throw new AdminProtocolError('kind missing');
  }
  return { ...value, kind };
}
