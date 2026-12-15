// GatewayGit 的 git 子进程实现。env 是 pre-receive 继承的环境（含 GIT_DIR、GIT_OBJECT_DIRECTORY 与隔离区变量），原样传给 git。
import type { GatewayGit, PushResult } from '../port/gateway-git.ts';
import type { ProcessRunner, RunOptions } from '../port/process-runner.ts';

/** 网速低于 1 B/s 持续 30 秒即放弃：卡死的连接不会一直占着推送 */
const NETWORK_FLAGS = ['-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=30'] as const;
const TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;

export class ProcessGatewayGit implements GatewayGit {
  private readonly git: string;
  private readonly env: Readonly<Record<string, string>>;
  private readonly runner: ProcessRunner;

  constructor(git: string, env: Readonly<Record<string, string>>, runner: ProcessRunner) {
    this.git = git;
    this.env = env;
    this.runner = runner;
  }

  private options(env: Readonly<Record<string, string>>): RunOptions {
    return { env, stdin: '', timeoutMs: TIMEOUT_MS, maxOutputBytes: MAX_OUTPUT_BYTES };
  }

  async listRemoteRefs(url: string): Promise<string | undefined> {
    const result = await this.runner.run(
      this.git,
      [...NETWORK_FLAGS, 'ls-remote', url],
      this.options(this.env),
    );
    return result.exitCode === 0 ? result.stdout : undefined;
  }

  async listNewCommitIdentities(newOid: string): Promise<string | undefined> {
    const format = '--format=%h%x1f%an <%ae>%x1f%cn <%ce>';
    const result = await this.runner.run(
      this.git,
      ['log', format, newOid, '--not', '--all'],
      this.options(this.env),
    );
    return result.exitCode === 0 ? result.stdout : undefined;
  }

  /** 转推去掉 GIT_QUARANTINE_PATH：本地裸仓上游会因它拒收；对象仍经 GIT_OBJECT_DIRECTORY 读到 */
  async push(
    url: string,
    leases: readonly string[],
    refspecs: readonly string[],
    pushOptions: readonly string[],
  ): Promise<PushResult> {
    const env = Object.fromEntries(
      Object.entries(this.env).filter(([name]) => name !== 'GIT_QUARANTINE_PATH'),
    );
    const options = pushOptions.flatMap((option) => ['-o', option]);
    const args = [
      ...NETWORK_FLAGS,
      'push',
      '--porcelain',
      '--atomic',
      ...options,
      ...leases,
      url,
      ...refspecs,
    ];
    const result = await this.runner.run(this.git, args, this.options(env));
    return { exitCode: result.exitCode, output: `${result.stdout}${result.stderr}` };
  }
}
