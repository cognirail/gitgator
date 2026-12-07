// 把当前进程的 stdin/stdout/stderr 原样交给子进程（serve 把协议流交给 git receive-pack），返回子进程退出码。
import { spawn } from 'node:child_process';

import { ProcessStartError } from '../port/process-runner.ts';

export interface InheritedRunOptions {
  readonly cwd: string;
  /** 整份替换子进程环境，不继承调用方 */
  readonly env: Readonly<Record<string, string>>;
}

/** 被信号终止（没有退出码）按 1：调用方只关心成败 */
export function runWithInheritedStdio(
  command: string,
  args: readonly string[],
  options: InheritedRunOptions,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: 'inherit' });
    child.once('error', (error) => {
      reject(new ProcessStartError(command, { cause: error }));
    });
    child.once('close', (exitCode) => {
      resolve(exitCode ?? 1);
    });
  });
}
