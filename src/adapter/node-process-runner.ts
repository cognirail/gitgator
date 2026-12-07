import { spawn } from 'node:child_process';

import {
  DEFAULT_MAX_OUTPUT_BYTES,
  OutputLimitError,
  ProcessStartError,
  type ProcessRunner,
  type RunOptions,
  type RunResult,
} from '../port/process-runner.ts';

export class NodeProcessRunner implements ProcessRunner {
  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    const limit = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const signal = AbortSignal.timeout(options.timeoutMs);
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      signal,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let total = 0;
    let isOverLimit = false;
    return new Promise((resolve, reject) => {
      const collect =
        (sink: Buffer[]): ((chunk: Buffer) => void) =>
        (chunk: Buffer): void => {
          total += chunk.length;
          if (total > limit) {
            isOverLimit = true;
            child.kill('SIGKILL');
            return;
          }
          sink.push(chunk);
        };
      child.stdout.on('data', collect(stdout));
      child.stderr.on('data', collect(stderr));
      // 子进程不读 stdin 就退出时写入会 EPIPE；退出结果由 close 报告，其余写错误照常失败
      child.stdin.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') {
          reject(new Error(`cannot write stdin of ${command}`, { cause: error }));
        }
      });
      child.stdin.end(options.stdin ?? '');
      child.once('error', (error) => {
        if (!isOverLimit && !signal.aborted) {
          reject(new ProcessStartError(command, { cause: error }));
        }
      });
      child.once('close', (exitCode) => {
        if (isOverLimit) {
          reject(new OutputLimitError(command, limit));
          return;
        }
        const stdoutBytes = Buffer.concat(stdout);
        resolve({
          exitCode: exitCode ?? undefined,
          stdout: stdoutBytes.toString('utf8'),
          stdoutBytes,
          stderr: Buffer.concat(stderr).toString('utf8'),
          timedOut: signal.aborted,
        });
      });
    });
  }
}
