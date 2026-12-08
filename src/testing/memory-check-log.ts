// 测试用 CheckLog：按顺序记下 「状态 key」，便于断言逐项记录。
import type { CheckRecord } from '../domain/check-record.ts';
import type { CheckLog } from '../port/check-log.ts';

export class MemoryCheckLog implements CheckLog {
  readonly records: CheckRecord[] = [];

  record(entry: CheckRecord): void {
    this.records.push(entry);
  }

  /** 「ok previousStage」这样一条一行 */
  lines(): string[] {
    return this.records.map((entry) => `${entry.status} ${entry.key}`);
  }
}
