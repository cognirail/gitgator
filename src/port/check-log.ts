// 逐项验证记录的去处：root 入口写到 stderr（CLI 转圈时实时显示），doctor 与 install --dry-run 直接写到终端。
import type { CheckRecord } from '../domain/check-record.ts';

export interface CheckLog {
  record(entry: CheckRecord): void;
}
