// 在当前仓目录跑 conf 里那个 git，环境原样继承推送者的（要读他的 gitconfig）。
import type { LocalGit } from '../port/local-git.ts';
import type { ProcessRunner } from '../port/process-runner.ts';

const TIMEOUT_MS = 10_000;

export class ProcessLocalGit implements LocalGit {
  private readonly git: string;
  private readonly cwd: string;
  private readonly runner: ProcessRunner;

  constructor(git: string, cwd: string, runner: ProcessRunner) {
    this.git = git;
    this.cwd = cwd;
    this.runner = runner;
  }

  private run(args: readonly string[]): ReturnType<ProcessRunner['run']> {
    return this.runner.run(this.git, args, { cwd: this.cwd, timeoutMs: TIMEOUT_MS });
  }

  async remoteUrlLines(): Promise<readonly string[]> {
    const result = await this.run([
      'config',
      '--get-regexp',
      String.raw`^remote\..*\.(url|pushurl)$`,
    ]);
    return result.exitCode === 0 ? result.stdout.split('\n').filter((line) => line !== '') : [];
  }

  async sshCommand(): Promise<string | undefined> {
    const result = await this.run(['config', '--get', 'core.sshCommand']);
    // git 只在值后加一个换行：去掉它，值本身末尾的换行留着交给 ssh 命令校验去拒
    return result.exitCode === 0 ? result.stdout.replace(/\n$/, '') : undefined;
  }

  async execPath(): Promise<string> {
    const result = await this.run(['--exec-path']);
    if (result.exitCode !== 0) {
      throw new Error(`git --exec-path failed: ${result.stderr.trim()}`);
    }
    return result.stdout.trim();
  }
}
