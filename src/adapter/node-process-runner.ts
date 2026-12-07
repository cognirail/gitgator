import { spawn } from 'node:child_process';

import {
  ProcessStartError,
  type ProcessRunner,
  type RunOptions,
  type RunResult,
} from '../port/process-runner.ts';

export class NodeProcessRunner implements ProcessRunner {
  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    const signal = AbortSignal.timeout(options.timeoutMs);
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      signal,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => {
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr.push(chunk);
    });
    return new Promise((resolve, reject) => {
      // 子进程不读 stdin 就退出时写入会 EPIPE；退出结果由 close 报告，其余写错误照常失败
      child.stdin.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') {
          reject(new Error(`cannot write stdin of ${command}`, { cause: error }));
        }
      });
      child.stdin.end(options.stdin ?? '');
      child.once('error', (error) => {
        if (!signal.aborted) {
          reject(new ProcessStartError(command, { cause: error }));
        }
      });
      child.once('close', (exitCode) => {
        resolve({
          exitCode: exitCode ?? undefined,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          timedOut: signal.aborted,
        });
      });
    });
  }
}
