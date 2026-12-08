// git 来源：从源码仓的某个提交导出 src 与启动器（git archive → tar），只读已提交的内容，不读工作区。
import type { ProcessRunner } from '../port/process-runner.ts';
import type { ReleaseStore } from '../port/release-store.ts';
import { ARCHIVED_DIRECTORIES } from '../domain/release.ts';

import {
  placeLaunchers,
  UpdateRefusal,
  type ReleaseSource,
  type SourceIdentity,
} from './release-source.ts';

const GIT_TIMEOUT_MS = 60_000;
/** rev-parse 的 <rev>^{commit}：只认能剥成提交的版本 */
const COMMIT_PEEL = '^{commit}';
const TAR = '/usr/bin/tar';

export interface GitSourceDependencies {
  readonly git: string;
  readonly gitEnv: Readonly<Record<string, string>>;
  readonly runner: ProcessRunner;
  readonly store: ReleaseStore;
}

export class GitReleaseSource implements ReleaseSource {
  private readonly dependencies: GitSourceDependencies;
  private readonly repository: string;
  private readonly revision: string;

  constructor(dependencies: GitSourceDependencies, repository: string, revision: string) {
    this.dependencies = dependencies;
    this.repository = repository;
    this.revision = revision;
  }

  private async runGit(
    args: readonly string[],
  ): Promise<{ ok: boolean; stdout: string; stdoutBytes: Uint8Array; stderr: string }> {
    const { git, gitEnv, runner } = this.dependencies;
    const result = await runner.run(git, ['-C', this.repository, ...args], {
      env: gitEnv,
      timeoutMs: GIT_TIMEOUT_MS,
      stdin: '',
    });
    return { ...result, ok: result.exitCode === 0 };
  }

  private async resolveCommit(): Promise<string> {
    const result = await this.runGit([
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      this.revision + COMMIT_PEEL,
    ]);
    const commit = result.stdout.trim();
    if (commit === '' || !result.ok) {
      throw new UpdateRefusal({ code: 'badRevision', revision: this.revision });
    }
    return commit;
  }

  private async commitSubject(commit: string): Promise<string> {
    const result = await this.runGit(['show', '-s', '--format=%s', commit]);
    if (!result.ok) {
      throw new UpdateRefusal({ code: 'badRevision', revision: commit });
    }
    return result.stdout.trim();
  }

  async export(staging: string): Promise<SourceIdentity> {
    const commit = await this.resolveCommit();
    const subject = await this.commitSubject(commit);
    const archive = await this.runGit(['archive', '--format=tar', commit, ...ARCHIVED_DIRECTORIES]);
    if (!archive.ok) {
      throw new UpdateRefusal({ code: 'archiveFailed', detail: archive.stderr.trim() });
    }
    const extracted = await this.dependencies.runner.run(TAR, ['-x', '-f', '-', '-C', staging], {
      stdin: archive.stdoutBytes,
      timeoutMs: GIT_TIMEOUT_MS,
    });
    if (extracted.exitCode !== 0) {
      throw new UpdateRefusal({ code: 'archiveFailed', detail: extracted.stderr.trim() });
    }
    await placeLaunchers(this.dependencies.store, staging);
    return { commit, subject };
  }
}
