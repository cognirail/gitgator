// 以 git config --file 读写你的 gitconfig；prefix 是以你的账号执行的前缀（root 调用时为 sudo -u <你>，你自己调用时为空）。
import { escapeRegex } from '../domain/push-route.ts';
import type { ProcessRunner } from '../port/process-runner.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';

const TIMEOUT_MS = 30_000;
/** git config：键不存在 1；--unset-all 没有匹配的值 5 */
const KEY_ABSENT = 1;
const NOTHING_TO_UNSET = 5;

export class ProcessUserGitConfig implements UserGitConfig {
  private readonly git: string;
  private readonly file: string;
  private readonly runner: ProcessRunner;
  private readonly prefix: readonly string[];
  private readonly env: Readonly<Record<string, string>>;

  constructor(options: {
    readonly git: string;
    readonly file: string;
    readonly runner: ProcessRunner;
    readonly prefix: readonly string[];
    readonly env: Readonly<Record<string, string>>;
  }) {
    this.git = options.git;
    this.file = options.file;
    this.runner = options.runner;
    this.prefix = options.prefix;
    this.env = options.env;
  }

  private async config(
    args: readonly string[],
  ): Promise<{ code: number | undefined; out: string; err: string }> {
    const [command = this.git, ...prefixRest] = this.prefix;
    const rest = this.prefix.length > 0 ? [...prefixRest, this.git] : [];
    const result = await this.runner.run(
      command,
      [...rest, 'config', '--file', this.file, ...args],
      {
        cwd: '/',
        env: this.env,
        timeoutMs: TIMEOUT_MS,
        stdin: '',
      },
    );
    return { code: result.exitCode, out: result.stdout, err: result.stderr };
  }

  async getAll(key: string): Promise<readonly string[] | undefined> {
    const result = await this.config(['--get-all', key]);
    if (result.code === KEY_ABSENT) {
      return undefined;
    }
    if (result.code !== 0) {
      throw new Error(`git config --get-all ${key} failed: ${result.err.trim()}`);
    }
    // 去掉最后一个换行后按行切：保留值本身为空的行
    return result.out.replace(/\n$/, '').split('\n');
  }

  async replaceAll(key: string, value: string): Promise<void> {
    const result = await this.config(['--replace-all', key, value]);
    if (result.code !== 0) {
      throw new Error(`git config --replace-all ${key} failed: ${result.err.trim()}`);
    }
  }

  async add(key: string, value: string): Promise<void> {
    const result = await this.config(['--add', key, value]);
    if (result.code !== 0) {
      throw new Error(`git config --add ${key} failed: ${result.err.trim()}`);
    }
  }

  async drop(key: string, valuePattern: string): Promise<void> {
    const unset = await this.config(['--unset-all', key, valuePattern]);
    if (unset.code !== 0 && unset.code !== NOTHING_TO_UNSET) {
      throw new Error(`git config --unset-all ${key} failed: ${unset.err.trim()}`);
    }
    const section = key.slice(0, key.lastIndexOf('.'));
    const rest = await this.config(['--get-regexp', String.raw`^${escapeRegex(section)}\.`]);
    if (rest.code === KEY_ABSENT && rest.out.trim() === '') {
      const removed = await this.config(['--remove-section', section]);
      if (removed.code !== 0 && !removed.err.includes('no such section')) {
        throw new Error(`git config --remove-section ${section} failed: ${removed.err.trim()}`);
      }
    }
  }
}
