// 把一项验证包起来记一条 CheckRecord：正常返回记 ok，抛错记 fail 后原样抛出（拒因仍由用例的 Refusal 带出去）。
import type { CheckSubject } from '../domain/check-record.ts';
import type { CheckStatus } from '../domain/check-row.ts';
import type { CheckLog } from '../port/check-log.ts';

export class Checks {
  private readonly log: CheckLog;
  private readonly now: () => Date;

  constructor(log: CheckLog, now: () => Date) {
    this.log = log;
    this.now = now;
  }

  /** 记一条：耗时从 startedAt（now().getTime()）算起 */
  record(subject: CheckSubject, status: CheckStatus, startedAt: number): void {
    this.log.record({ ...subject, status, elapsedMs: this.now().getTime() - startedAt });
  }

  startedAt(): number {
    return this.now().getTime();
  }

  async run<T>(subject: CheckSubject, body: () => Promise<T>): Promise<T> {
    const startedAt = this.startedAt();
    try {
      const value = await body();
      this.record(subject, 'ok', startedAt);
      return value;
    } catch (error) {
      this.record(subject, 'fail', startedAt);
      throw error;
    }
  }
}
