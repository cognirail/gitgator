// update（你的账号）：把某个提交里的 src 与启动器导出到不可预测的暂存目录，配上由你的配置生成的 policy
// 与钉值校验过的 node 下载包，算清单哈希给你确认。只导出已提交的内容，不读工作区。
import path from 'node:path';

import type { UpdateIssue } from '../domain/admin-issue.ts';
import type { NodeArchive } from '../domain/node-runtime.ts';
import {
  ARCHIVED_DIRECTORIES,
  checkKeywords,
  LAUNCHERS,
  NODE_ARCHIVE_FILE,
  PACKAGE_JSON,
  PACKAGE_JSON_FILE,
  renderPolicyFiles,
} from '../domain/release.ts';
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';
import type { ProcessRunner } from '../port/process-runner.ts';
import type { ReleaseStore } from '../port/release-store.ts';

import { hashDirectory } from './release-manifest.ts';
import { loadUserConfig } from './user-config-file.ts';

const GIT_TIMEOUT_MS = 60_000;
/** rev-parse 的 <rev>^{commit}：只认能剥成提交的版本 */
const COMMIT_PEEL = '^{commit}';
const TAR = '/usr/bin/tar';
const PRIVATE_FILE = 0o600;
const PRIVATE_DIRECTORY = 0o700;

export type UpdateOutcome =
  | {
      readonly kind: 'staged';
      readonly staging: string;
      readonly hash: string;
      readonly commit: string;
      /** 提交说明首行：激活前给人看的就是 commit 与这一行 */
      readonly subject: string;
    }
  | { readonly kind: 'refused'; readonly issue: UpdateIssue };

export interface UpdateRequest {
  /** gitgator 源码仓 */
  readonly repository: string;
  /** 不给就是 HEAD */
  readonly revision: string;
  /** ~/.config/gitgator */
  readonly configDirectory: string;
  /** 暂存目录建在这下面 */
  readonly stagingParent: string;
}

export interface UpdateDependencies {
  readonly git: string;
  readonly gitEnv: Readonly<Record<string, string>>;
  readonly runner: ProcessRunner;
  readonly fileSystem: FileSystem;
  readonly store: ReleaseStore;
  readonly nodeArchive: NodeArchive;
  /** 取 node 官方下载包的字节；sha256 由这里核 */
  readonly downloadNode: (url: string) => Promise<Uint8Array>;
  readonly isPinnedArchive: (content: Uint8Array) => boolean;
}

/** 内部失败带出拒因：到 run 的边界统一删暂存目录 */
class Refusal extends Error {
  readonly issue: UpdateIssue;

  constructor(issue: UpdateIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

export class ReleaseUpdate {
  private readonly dependencies: UpdateDependencies;

  constructor(dependencies: UpdateDependencies) {
    this.dependencies = dependencies;
  }

  private async runGit(
    repository: string,
    args: readonly string[],
  ): Promise<{ ok: boolean; stdout: string; stdoutBytes: Uint8Array; stderr: string }> {
    const { git, gitEnv, runner } = this.dependencies;
    const result = await runner.run(git, ['-C', repository, ...args], {
      env: gitEnv,
      timeoutMs: GIT_TIMEOUT_MS,
      stdin: '',
    });
    return { ...result, ok: result.exitCode === 0 };
  }

  private async resolveCommit(repository: string, revision: string): Promise<string> {
    const result = await this.runGit(repository, [
      'rev-parse',
      '--verify',
      '--quiet',
      '--end-of-options',
      revision + COMMIT_PEEL,
    ]);
    const commit = result.stdout.trim();
    if (commit === '' || !result.ok) {
      throw new Refusal({ code: 'badRevision', revision });
    }
    return commit;
  }

  private async commitSubject(repository: string, commit: string): Promise<string> {
    const result = await this.runGit(repository, ['show', '-s', '--format=%s', commit]);
    if (!result.ok) {
      throw new Refusal({ code: 'badRevision', revision: commit });
    }
    return result.stdout.trim();
  }

  /** git archive 的 tar 流交给 tar 解到暂存目录，再把启动器挪到版本目录里的位置 */
  private async exportTree(repository: string, commit: string, staging: string): Promise<void> {
    const { runner, store } = this.dependencies;
    const archive = await this.runGit(repository, [
      'archive',
      '--format=tar',
      commit,
      ...ARCHIVED_DIRECTORIES,
    ]);
    if (!archive.ok) {
      throw new Refusal({ code: 'archiveFailed', detail: archive.stderr.trim() });
    }
    const extracted = await runner.run(TAR, ['-x', '-f', '-', '-C', staging], {
      stdin: archive.stdoutBytes,
      timeoutMs: GIT_TIMEOUT_MS,
    });
    if (extracted.exitCode !== 0) {
      throw new Refusal({ code: 'archiveFailed', detail: extracted.stderr.trim() });
    }
    for (const [from, to] of LAUNCHERS) {
      if ((await store.kind(path.join(staging, from))) !== 'file') {
        throw new Refusal({ code: 'archiveFailed', detail: `missing ${from}` });
      }
      await store.makeDirectory(path.dirname(path.join(staging, to)), PRIVATE_DIRECTORY);
      await store.rename(path.join(staging, from), path.join(staging, to));
    }
    await store.removeTree(path.join(staging, 'launcher'));
    await store.writeFile(path.join(staging, PACKAGE_JSON_FILE), PACKAGE_JSON, PRIVATE_FILE);
  }

  private async readPolicyInput(file: string): Promise<Uint8Array> {
    try {
      return await this.dependencies.fileSystem.readBytes(file);
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        throw new Refusal({ code: 'policyFileMissing', path: file });
      }
      throw new Error(`cannot read ${file}`, { cause: error });
    }
  }

  private async writePolicy(configDirectory: string, staging: string): Promise<void> {
    const { fileSystem, store } = this.dependencies;
    const loaded = await loadUserConfig(fileSystem, path.join(configDirectory, 'config'));
    if (!loaded.ok) {
      throw new Refusal(
        'missing' in loaded
          ? { code: 'configMissing', path: loaded.missing }
          : { code: 'configInvalid', issues: loaded.issues },
      );
    }
    const keywords = await this.readPolicyInput(path.join(configDirectory, 'keywords'));
    const issue = checkKeywords(keywords);
    if (issue !== undefined) {
      throw new Refusal(issue);
    }
    const allow = await this.readPolicyInput(path.join(configDirectory, 'allow'));
    const policy = path.join(staging, 'policy');
    await store.makeDirectory(policy, PRIVATE_DIRECTORY);
    await store.writeFile(path.join(policy, 'keywords'), keywords, PRIVATE_FILE);
    await store.writeFile(path.join(policy, 'allow'), allow, PRIVATE_FILE);
    for (const [name, text] of renderPolicyFiles(loaded.config)) {
      await store.writeFile(path.join(policy, name), text, PRIVATE_FILE);
    }
  }

  private async writeNodeArchive(staging: string): Promise<void> {
    const { nodeArchive, downloadNode, isPinnedArchive, store } = this.dependencies;
    const content = await downloadNode(nodeArchive.url);
    if (!isPinnedArchive(content)) {
      throw new Refusal({ code: 'nodeChecksum', url: nodeArchive.url });
    }
    await store.writeFile(path.join(staging, NODE_ARCHIVE_FILE), content, PRIVATE_FILE);
  }

  async run(request: UpdateRequest): Promise<UpdateOutcome> {
    const { fileSystem, store } = this.dependencies;
    let staging: string | undefined;
    try {
      const commit = await this.resolveCommit(request.repository, request.revision);
      const subject = await this.commitSubject(request.repository, commit);
      staging = await store.makeTemporaryDirectory(request.stagingParent, 'gitgator-stage-');
      await this.exportTree(request.repository, commit, staging);
      await this.writePolicy(request.configDirectory, staging);
      await this.writeNodeArchive(staging);
      const hash = await hashDirectory(fileSystem, store, staging);
      if (typeof hash !== 'string') {
        throw new Refusal({ code: 'archiveFailed', detail: `irregular entry ${hash.path}` });
      }
      return { kind: 'staged', staging, hash, commit, subject };
    } catch (error) {
      if (staging !== undefined) {
        await store.removeTree(staging);
      }
      if (error instanceof Refusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    }
  }
}
