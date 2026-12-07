// 按调用记录参数、按预设逐次应答的子进程替身；预设用完再调用即报错，避免测试静默走到未预期的分支。
import type { ProcessRunner, RunOptions, RunResult } from '../port/process-runner.ts';

export interface RecordedRun {
  readonly command: string;
  readonly args: readonly string[];
  readonly options: RunOptions;
}

export class FakeProcessRunner implements ProcessRunner {
  private readonly results: RunResult[];
  readonly runs: RecordedRun[] = [];

  /** 只给 stdout 时 stdoutBytes 由它编码得出 */
  constructor(results: readonly Partial<RunResult>[]) {
    this.results = results.map((result) => {
      const stdout = result.stdout ?? '';
      return {
        exitCode: 0,
        stderr: '',
        timedOut: false,
        ...result,
        stdout,
        stdoutBytes: result.stdoutBytes ?? new TextEncoder().encode(stdout),
      };
    });
  }

  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    this.runs.push({ command, args, options });
    const result = this.results.shift();
    return result === undefined
      ? Promise.reject(new Error(`unexpected run: ${command} ${args.join(' ')}`))
      : Promise.resolve(result);
  }
}
