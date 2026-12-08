// doctor / gitgator-serve check / status 共用的一行检查结果：先映射成 CheckRow[]，再由一个渲染函数输出。
import type { DoctorFix } from './doctor-check.ts';

export type CheckStatus = 'ok' | 'warn' | 'fail';

export interface CheckRow {
  readonly id: string;
  readonly status: CheckStatus;
  /** 已渲染好的一行说明（文案由 i18n 层生成） */
  readonly text: string;
  /** 能自动修的项（doctor --fix 用） */
  readonly fix?: DoctorFix;
  /** 可复制的下一条命令 */
  readonly next?: string;
}

export function worstStatus(rows: readonly CheckRow[]): CheckStatus {
  if (rows.some((row) => row.status === 'fail')) {
    return 'fail';
  }
  return rows.some((row) => row.status === 'warn') ? 'warn' : 'ok';
}
