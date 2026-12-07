// 包一层真 runner，记下每次调用的 argv 与环境：测试据此断言令牌没进过任何子进程参数。
import type { ProcessRunner, RunOptions, RunResult } from '../port/process-runner.ts';

export class RecordingProcessRunner implements ProcessRunner {
  private readonly inner: ProcessRunner;
  readonly calls: string[][] = [];

  constructor(inner: ProcessRunner) {
    this.inner = inner;
  }

  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    this.calls.push([command, ...args, ...Object.values(options.env ?? {})]);
    return this.inner.run(command, args, options);
  }

  /** 任何一次调用的 argv 或环境里出现过 needle */
  isMentioned(needle: string): boolean {
    return this.calls.some((call) => call.some((part) => part.includes(needle)));
  }
}
