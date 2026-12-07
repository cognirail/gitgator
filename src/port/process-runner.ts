// 子进程接口：不经 shell，argv 原样传入；每次调用都有截止时间。

export interface RunOptions {
  readonly cwd?: string;
  /** 给了就整份替换子进程环境，不继承调用方 */
  readonly env?: Readonly<Record<string, string>>;
  readonly stdin?: string;
  readonly timeoutMs: number;
}

export interface RunResult {
  /** 被信号终止或超时时为 undefined */
  readonly exitCode: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface ProcessRunner {
  /** 启动失败（找不到程序等）抛 ProcessStartError；退出码非 0 不抛，由调用方按 exitCode 判 */
  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult>;
}

export class ProcessStartError extends Error {
  readonly command: string;

  constructor(command: string, options?: ErrorOptions) {
    super(`cannot start ${command}`, options);
    this.name = 'ProcessStartError';
    this.command = command;
  }
}
