// CheckLog 写到一个流：root 入口写 stderr 协议行（formatCheckLine，CLI 解析后渲染），doctor 写渲染好的一行到终端。
import type { CheckRecord } from '../domain/check-record.ts';
import type { CheckLog } from '../port/check-log.ts';

export class StreamCheckLog implements CheckLog {
  private readonly write: (text: string) => void;
  private readonly format: (record: CheckRecord) => string;

  /** format 返回含换行的整行 */
  constructor(write: (text: string) => void, format: (record: CheckRecord) => string) {
    this.write = write;
    this.format = format;
  }

  record(entry: CheckRecord): void {
    this.write(this.format(entry));
  }
}
