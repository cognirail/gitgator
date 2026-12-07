// root 侧装机代你的账号做事：经 asUser 前缀（生产 sudo -u <你> env -i HOME= PATH=<固定入口>:/usr/bin:/bin）
// 读写 ~/.config/gitgator/config、跑 git。root 自己不打开你的文件：链接指到 root 才能读的文件时，内容不会进报错。
import { parseConfig, type ConfigParseResult } from '../domain/config.ts';
import { parseDsclValues } from '../domain/gateway-account.ts';
import type { GithubRepository } from '../domain/github.ts';
import { isSudoersUsername } from '../domain/sudoers.ts';
import type { AccountDirectory } from '../port/account-directory.ts';
import type { ProcessRunner, RunResult } from '../port/process-runner.ts';

const TIMEOUT_MS = 120_000;
/** 只换 canary 那一行：去掉所有 canary = 行，末尾追加新值；0600，同目录 .new 再 rename */
const WRITE_SCRIPT = 'umask 077 && cat > "$1.new" && mv "$1.new" "$1"';

export class UserShell {
  private readonly runner: ProcessRunner;
  private readonly asUser: readonly string[];

  constructor(runner: ProcessRunner, asUser: readonly string[]) {
    this.runner = runner;
    this.asUser = asUser;
  }

  run(
    command: string,
    args: readonly string[],
    options: { readonly cwd?: string; readonly stdin?: string } = {},
  ): Promise<RunResult> {
    const [prefix, ...rest] = this.asUser;
    if (prefix === undefined) {
      throw new Error('asUser prefix is empty');
    }
    return this.runner.run(prefix, [...rest, command, ...args], {
      cwd: options.cwd ?? '/',
      stdin: options.stdin ?? '',
      timeoutMs: TIMEOUT_MS,
    });
  }

  async readText(file: string): Promise<string | undefined> {
    const result = await this.run('/bin/cat', ['--', file]);
    return result.exitCode === 0 ? result.stdout : undefined;
  }

  async writeText(file: string, text: string): Promise<boolean> {
    const result = await this.run('/bin/sh', ['-c', WRITE_SCRIPT, 'sh', file], { stdin: text });
    return result.exitCode === 0;
  }
}

export type UserConfigRead =
  | { readonly ok: true; readonly text: string; readonly parsed: ConfigParseResult }
  | { readonly ok: false };

export async function readUserConfig(shell: UserShell, file: string): Promise<UserConfigRead> {
  const text = await shell.readText(file);
  return text === undefined ? { ok: false } : { ok: true, text, parsed: parseConfig(text) };
}

const CANARY_LINE = /^\s*canary\s*=/;

/** 同旧版 config_put：删掉全部 canary = 行，末尾追加一行 */
export function withCanaries(text: string, canaries: readonly GithubRepository[]): string {
  const kept = text.split('\n').filter((line) => !CANARY_LINE.test(line));
  while (kept.at(-1) === '') {
    kept.pop();
  }
  const value = canaries.map((canary) => `${canary.owner}/${canary.name}`).join(' ');
  return [...kept, `canary = ${value}`, ''].join('\n');
}

/** 账号短名（参数给，env -i 清掉了 SUDO_USER）→ 本机确有这个账号时返回它的家目录 */
export async function invokerHome(
  accounts: AccountDirectory,
  invoker: string,
): Promise<string | undefined> {
  if (!isSudoersUsername(invoker)) {
    return undefined;
  }
  const lookup = await accounts.read(invoker, ['NFSHomeDirectory']);
  const home =
    lookup.kind === 'present' ? parseDsclValues(lookup.text).get('NFSHomeDirectory') : undefined;
  return home?.startsWith('/') === true ? home : undefined;
}

/** 生产的 asUser 前缀：固定入口在 PATH 最前，git 才找得到 git-remote-gitgator */
export function asUserPrefix(invoker: string, home: string, entry: string): readonly string[] {
  return [
    '/usr/bin/sudo',
    '-u',
    invoker,
    '/usr/bin/env',
    '-i',
    `HOME=${home}`,
    `PATH=${entry}:/usr/bin:/bin`,
  ];
}
