// 推送日志：往文件追加一行 JSON，ts 放第一个键（读的一方按行首时间排序与过滤，不用解析 JSON）；超过 5 MB 先轮转成 <文件>.1。
// 写失败只往 stderr 打一行，不抛：日志不是判决的一部分。
import { appendFile, rename, stat } from 'node:fs/promises';

import type { PushLog, PushLogRecord } from '../port/push-log.ts';

const MAX_BYTES = 5 * 1024 * 1024;
const FILE_MODE = 0o644;

export type Clock = () => Date;
export type ErrorSink = (message: string) => void;

export class JsonlPushLog implements PushLog {
  private readonly file: string;
  private readonly clock: Clock;
  private readonly reportError: ErrorSink;

  constructor(file: string, clock: Clock, reportError: ErrorSink) {
    this.file = file;
    this.clock = clock;
    this.reportError = reportError;
  }

  private async rotateIfLarge(): Promise<void> {
    try {
      const { size } = await stat(this.file);
      if (size > MAX_BYTES) {
        await rename(this.file, `${this.file}.1`);
      }
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
    }
  }

  async append(record: PushLogRecord): Promise<void> {
    const line = `${JSON.stringify({ ts: formatLocalTime(this.clock()), ...sortKeys(record) })}\n`;
    try {
      await this.rotateIfLarge();
      await appendFile(this.file, line, { mode: FILE_MODE });
    } catch (error) {
      this.reportError(
        `[gitgator] log ${this.file}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

/** 键按字典序，ts 之外的输出稳定，便于 diff */
function sortKeys(record: PushLogRecord): PushLogRecord {
  return Object.fromEntries(
    Object.entries(record).toSorted(([left], [right]) => (left < right ? -1 : 1)),
  );
}

/** 2026-12-07T10:00:00+0800：本地时间加时区偏移，与旧日志格式一致 */
export function formatLocalTime(date: Date): string {
  const pad = (value: number): string => String(Math.trunc(Math.abs(value))).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const day = `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  return `${day}T${time}${sign}${pad(offset / 60)}${pad(offset % 60)}`;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
