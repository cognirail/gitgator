// 以 root 跑 admin 入口：<sudo> [-k] /usr/bin/env -i <可信 node> --disable-sigusr1 <可信入口> <参数>。
// 一条 sudo 不留凭据缓存；入口一启动在 stderr 报 ADMIN_STARTED_MARK，据此回调 onAuthenticated（CLI 开始转圈），
// 退出时既没报过启动、stdout 也没有协议行 → RootAuthenticationError（sudo 没验过，或入口没能启动）。
// 可信部件：固定入口不存在（首装）或是真目录（旧版安装，activate 会把它挪到 releases/legacy，
// 判据同 release-activate 的 switchEntry）时，只有 activate 用本仓与当前 node（首装信任根：你在自己的
// checkout 上跑 sudo），其余 root 命令 → RootEntryNotInstalledError；入口是链接但 runtime 或入口文件缺了
// → RootEntryBrokenError，不退回本仓。
// 秘密只经 stdin；stdout 收齐后按 admin 协议解析（恰好一行 JSON）；stderr 按行转给 onStderr（root 侧进度给人看），
// 其中的逐项验证记录行解析后转给 onCheck。
// sudo 为 undefined 时直接跑 /usr/bin/env -i（测试用，不提权）。
import { spawn } from 'node:child_process';
import path from 'node:path';

import {
  ADMIN_STARTED_MARK,
  AdminProtocolError,
  parseAdminLine,
  type AdminLine,
} from '../domain/admin-protocol.ts';
import { parseCheckLine, type CheckRecord } from '../domain/check-record.ts';
import { RUNTIME_NODE } from '../domain/release.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import { ProcessStartError } from '../port/process-runner.ts';
import {
  RootAuthenticationError,
  RootEntryBrokenError,
  RootEntryNotInstalledError,
  type RootRun,
  type RootRunner,
} from '../port/root-runner.ts';

const ENV = '/usr/bin/env';
const ADMIN_DIRECTORY = 'src/entry/admin';
/** 入口没装好时唯一可从本仓跑的 root 入口：把当前版本装上去 */
const BOOTSTRAP_ENTRY = 'activate.ts';
/** 协议只有一行 JSON；远超于此说明入口坏了，杀掉并按协议错误报 */
const MAX_STDOUT_BYTES = 1024 * 1024;

export interface SudoRootRunnerOptions {
  /** 固定入口（PRODUCTION_LAYOUT.entry） */
  readonly installed: string;
  /** 本进程自己那份 activate 入口（源码里的 .ts，或 npm 包里编译好的 .js）：只在固定入口不存在或是旧版真目录时用 */
  readonly bootstrapEntry: string;
  /** 当前 node（process.execPath）：同上，只给 activate 用 */
  readonly currentNode: string;
  readonly inspector: PathInspector;
  /** '/usr/bin/sudo'；undefined = 不提权（测试） */
  readonly sudo: string | undefined;
}

export class SudoRootRunner implements RootRunner {
  private readonly options: SudoRootRunnerOptions;

  constructor(options: SudoRootRunnerOptions) {
    this.options = options;
  }

  private async trusted(entry: string): Promise<{ readonly node: string; readonly file: string }> {
    const { installed, inspector } = this.options;
    const status = await inspector.status(installed);
    if (status === undefined || status.kind === 'directory') {
      if (entry !== BOOTSTRAP_ENTRY) {
        throw new RootEntryNotInstalledError(installed, entry);
      }
      return {
        node: this.options.currentNode,
        file: this.options.bootstrapEntry,
      };
    }
    const node = path.join(installed, RUNTIME_NODE);
    const file = path.join(installed, ADMIN_DIRECTORY, entry);
    const isComplete =
      (await inspector.realPath(node)) !== undefined &&
      (await inspector.realPath(file)) !== undefined;
    if (!isComplete) {
      throw new RootEntryBrokenError(installed);
    }
    return { node, file };
  }

  async run(request: RootRun): Promise<{ readonly exitCode: number; readonly line: AdminLine }> {
    if (path.basename(request.entry) !== request.entry) {
      throw new Error(`admin entry must be a bare file name: ${request.entry}`);
    }
    const { node, file } = await this.trusted(request.entry);
    const command = [ENV, '-i', node, '--disable-sigusr1', file, ...request.args];
    const { sudo } = this.options;
    // 一条 sudo -k <命令>：不留凭据缓存。入口启动时在 stderr 报一行，才算 sudo 验过、root 侧在跑
    const argv =
      sudo === undefined ? command : [sudo, ...(request.isFreshPassword ? ['-k'] : []), ...command];
    if (sudo === undefined) {
      request.onAuthenticated?.();
    }
    const [program = ENV, ...args] = argv;
    const { exitCode, stdout, isStarted } = await spawnCollecting(
      program,
      args,
      request.stdin ?? '',
      {
        onStarted: () => {
          if (sudo !== undefined) {
            request.onAuthenticated?.();
          }
        },
        onStderr: request.onStderr ?? writeStderr,
        onCheck: request.onCheck,
      },
    );
    // 入口跑过就一定有启动行或协议行（还没带启动行的已装版本也有协议行）；两者都没有才是 sudo 没放行
    if (sudo !== undefined && !isStarted && stdout.trim() === '') {
      throw new RootAuthenticationError(exitCode);
    }
    return { exitCode, line: parseAdminLine(stdout) };
  }

  async forget(): Promise<void> {
    const { sudo } = this.options;
    if (sudo !== undefined) {
      await spawnCollecting(sudo, ['-k'], '', {
        onStarted: ignore,
        onStderr: writeStderr,
        onCheck: undefined,
      });
    }
  }
}

function writeStderr(text: string): void {
  process.stderr.write(text);
}

/** sudo -k 不跑入口，没有启动行可等 */
function ignore(): void {
  // 无事可做
}

interface StderrSink {
  /** stderr 里出现入口的启动行时调一次；这一行不转给 onStderr */
  readonly onStarted: () => void;
  readonly onStderr: (text: string) => void;
  /** 逐项验证记录行；undefined 时那一行照普通文字转给 onStderr */
  readonly onCheck: ((record: CheckRecord) => void) | undefined;
}

/**
 * stdin 写完即关；stdout 收齐（有上限）；stderr 按行转给 sink（sudo 的密码提示走 /dev/tty，不经这里）；
 * 被信号终止按退出码 1
 */
function spawnCollecting(
  program: string,
  args: readonly string[],
  stdin: string,
  sink: StderrSink,
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly isStarted: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { env: {}, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let isOverLimit = false;
    let isStarted = false;
    let pending = '';
    const flushLines = (isEnd: boolean): void => {
      const lines = pending.split('\n');
      pending = isEnd ? '' : (lines.pop() ?? '');
      const shown: string[] = [];
      const complete = isEnd ? lines.filter((each) => each !== '') : lines;
      const flushShown = (): void => {
        if (shown.length > 0) {
          sink.onStderr(`${shown.join('\n')}\n`);
          shown.length = 0;
        }
      };
      for (const line of complete) {
        const record = sink.onCheck === undefined ? undefined : parseCheckLine(line);
        if (!isStarted && line === ADMIN_STARTED_MARK) {
          isStarted = true;
          sink.onStarted();
        } else if (record === undefined) {
          shown.push(line);
        } else {
          // 保持先后：之前的文字先出去，再报这一项
          flushShown();
          sink.onCheck?.(record);
        }
      }
      flushShown();
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      pending += chunk;
      flushLines(false);
    });
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_STDOUT_BYTES) {
        isOverLimit = true;
        child.kill();
        return;
      }
      chunks.push(chunk);
    });
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      // 入口没读完 stdin 就退出（如拒绝在先）：EPIPE 不影响结果，结果看 stdout 那一行；其他错误照常失败
      if (error.code !== 'EPIPE') {
        reject(error);
      }
    });
    child.once('error', (error) => {
      reject(new ProcessStartError(program, { cause: error }));
    });
    child.once('close', (code) => {
      flushLines(true);
      if (isOverLimit) {
        reject(new AdminProtocolError(`stdout over ${String(MAX_STDOUT_BYTES)} bytes`));
        return;
      }
      resolve({
        exitCode: code ?? 1,
        stdout: Buffer.concat(chunks).toString('utf8'),
        isStarted,
      });
    });
    child.stdin.end(stdin);
  });
}
