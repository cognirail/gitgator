// install --dry-run 用：只读命令（查账号、读 git 配置与 remote、find …）照常跑；其余只记成 planned 并当作成功（退出 0、无输出）。
// 经 sudo 的调用（以网关账号或 root 执行）你的账号跑不了：记成 unseen 并当作失败，调用方据此按读不到处理。
// mktemp 也只记：返回一个不存在的占位目录，canary / 闸门在里面的 init、clone、commit、push 都只记不跑
// （真跑会用你的 HOME 与 gitconfig：clone 私有仓经凭据 helper、commit 跑全局 hook）。
import type { RecordDryRun } from '../domain/dry-run-record.ts';
import type { ProcessRunner, RunOptions, RunResult } from '../port/process-runner.ts';

const READ_GIT_SUBCOMMANDS = new Set([
  'rev-parse',
  'ls-remote',
  'log',
  'show',
  'cat-file',
  'for-each-ref',
  'status',
  'ls-files',
]);
const READ_GIT_CONFIG = new Set(['--get', '--get-all', '--get-regexp', '--list', '-l']);
const READ_REMOTE = new Set(['get-url', '-v', 'show']);
/** git 的全局选项里带一个值参数的 */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree']);

function base(command: string): string {
  return command.slice(command.lastIndexOf('/') + 1);
}

function isReadOnlyGit(args: readonly string[]): boolean {
  let index = 0;
  while (index < args.length && (args[index] ?? '').startsWith('-')) {
    index += GIT_VALUE_OPTIONS.has(args[index] ?? '') ? 2 : 1;
  }
  const [subcommand = '', ...rest] = args.slice(index);
  if (subcommand === 'config') {
    return rest.some((option) => READ_GIT_CONFIG.has(option));
  }
  return subcommand === 'remote'
    ? rest.length === 0 || READ_REMOTE.has(rest[0] ?? '')
    : READ_GIT_SUBCOMMANDS.has(subcommand);
}

/** 不改任何状态的命令：dry-run 照常跑 */
export function isReadOnlyCommand(command: string, args: readonly string[]): boolean {
  switch (base(command)) {
    case 'env': {
      // env [-i] [K=V…] <命令…>：按被包的命令判
      const index = args.findIndex((word) => word !== '-i' && !word.includes('='));
      const [inner, ...rest] = index === -1 ? [] : args.slice(index);
      return inner !== undefined && isReadOnlyCommand(inner, rest);
    }
    case 'git': {
      return isReadOnlyGit(args);
    }
    case 'dscl': {
      return args[1] === '-read' || args[1] === '-list';
    }
    case 'security': {
      return (args[0] ?? '').startsWith('find-');
    }
    case 'find':
    case 'cat':
    case 'stat':
    case 'id':
    case 'ls':
    case 'test': {
      return true;
    }
    default: {
      return false;
    }
  }
}

/** mktemp 的占位输出：/dev/null 下建不出目录，万一有命令漏记也只会失败 */
export const DRY_RUN_SCRATCH = '/dev/null/gitgator-dry-run';

const SYNTHETIC: RunResult = {
  exitCode: 0,
  stdout: '',
  stdoutBytes: new Uint8Array(),
  stderr: '',
  timedOut: false,
};

export class RecordingProcessRunner implements ProcessRunner {
  private readonly runner: ProcessRunner;
  private readonly record: RecordDryRun;

  constructor(runner: ProcessRunner, record: RecordDryRun) {
    this.runner = runner;
    this.record = record;
  }

  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    // 只记 argv，不记 stdin 与环境（可能带令牌）
    const words = [command, ...args];
    if (base(command) === 'sudo') {
      this.record({ kind: 'unseen', words });
      return Promise.resolve({ ...SYNTHETIC, exitCode: 1, stderr: 'dry-run: needs sudo' });
    }
    if (isReadOnlyCommand(command, args)) {
      return this.runner.run(command, args, options);
    }
    this.record({ kind: 'planned', words });
    if (words.every((word) => base(word) !== 'mktemp')) {
      return Promise.resolve(SYNTHETIC);
    }
    const stdout = `${DRY_RUN_SCRATCH}\n`;
    return Promise.resolve({ ...SYNTHETIC, stdout, stdoutBytes: new TextEncoder().encode(stdout) });
  }
}
