// CacheGit 的 git 子进程实现。env 由入口给（固定 PATH / HOME，不继承调用方）。
import type { CacheGit, FetchOptions } from '../port/cache-git.ts';
import type { ProcessRunner, RunResult } from '../port/process-runner.ts';

/** 网速低于 1 B/s 持续 15 秒即放弃刷新 */
const NETWORK_FLAGS = ['-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=15'] as const;
const TIMEOUT_MS = 10 * 60 * 1000;
const SYMREF_LINE = /^ref: (\S+)\tHEAD$/m;

export class ProcessCacheGit implements CacheGit {
  private readonly git: string;
  private readonly env: Readonly<Record<string, string>>;
  private readonly runner: ProcessRunner;

  constructor(git: string, env: Readonly<Record<string, string>>, runner: ProcessRunner) {
    this.git = git;
    this.env = env;
    this.runner = runner;
  }

  private run(args: readonly string[], stdin = ''): Promise<RunResult> {
    return this.runner.run(this.git, args, {
      cwd: '/',
      env: this.env,
      stdin,
      timeoutMs: TIMEOUT_MS,
    });
  }

  async initBare(repository: string, hooksPath: string): Promise<boolean> {
    const init = await this.run(['init', '--quiet', '--bare', repository]);
    if (init.exitCode !== 0) {
      return false;
    }
    const config = await this.run(['-C', repository, 'config', 'core.hooksPath', hooksPath]);
    return config.exitCode === 0;
  }

  async remoteDefaultBranch(url: string): Promise<string | undefined> {
    const result = await this.run([...NETWORK_FLAGS, 'ls-remote', '--symref', url, 'HEAD']);
    return result.exitCode === 0 ? SYMREF_LINE.exec(result.stdout)?.[1] : undefined;
  }

  async setHead(repository: string, ref: string): Promise<boolean> {
    const result = await this.run(['-C', repository, 'symbolic-ref', 'HEAD', ref]);
    return result.exitCode === 0;
  }

  async hooksPath(repository: string): Promise<string | undefined> {
    const result = await this.run(['-C', repository, 'config', '--get', 'core.hooksPath']);
    return result.exitCode === 0 ? result.stdout.replace(/\n$/, '') : undefined;
  }

  async fetch(
    repository: string,
    url: string,
    refspecs: readonly string[],
    options: FetchOptions,
  ): Promise<boolean> {
    const flags = [
      ...(options.isPruned ? ['--prune'] : []),
      ...(options.isTagFollowing ? [] : ['--no-tags']),
    ];
    const args = [
      '-C',
      repository,
      ...NETWORK_FLAGS,
      'fetch',
      '--quiet',
      ...flags,
      '--no-write-fetch-head',
    ];
    const result = await this.run([...args, url, ...refspecs]);
    return result.exitCode === 0;
  }

  async listRefs(repository: string, prefix: string): Promise<readonly string[] | undefined> {
    const result = await this.run([
      '-C',
      repository,
      'for-each-ref',
      '--format=%(refname)',
      prefix,
    ]);
    return result.exitCode === 0
      ? result.stdout.split('\n').filter((line) => line !== '')
      : undefined;
  }

  async deleteRefs(repository: string, references: readonly string[]): Promise<boolean> {
    if (references.length === 0) {
      return true;
    }
    const commands = references.map((ref) => `delete ${ref}\n`).join('');
    const result = await this.run(['-C', repository, 'update-ref', '--stdin'], commands);
    return result.exitCode === 0;
  }
}
