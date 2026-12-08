// update（你的账号）：由来源（git 提交 / npm 包 / 已装版本）把代码导出到不可预测的暂存目录，配上由你的配置生成的 policy
// 与钉值校验过的 node 下载包，算清单哈希给你确认。
import path from 'node:path';

import type { UpdateIssue } from '../domain/admin-issue.ts';
import type { NodeArchive } from '../domain/node-runtime.ts';
import { checkKeywords, NODE_ARCHIVE_FILE, renderPolicyFiles } from '../domain/release.ts';
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';
import type { ReleaseStore } from '../port/release-store.ts';

import { hashDirectory } from './release-manifest.ts';
import {
  PRIVATE_DIRECTORY,
  PRIVATE_FILE,
  UpdateRefusal,
  type ReleaseSource,
  type SourceIdentity,
} from './release-source.ts';
import { loadUserConfig } from './user-config-file.ts';

export type UpdateOutcome =
  | ({
      readonly kind: 'staged';
      readonly staging: string;
      readonly hash: string;
    } & SourceIdentity)
  | { readonly kind: 'refused'; readonly issue: UpdateIssue };

export interface UpdateRequest {
  readonly source: ReleaseSource;
  /** ~/.config/gitgator */
  readonly configDirectory: string;
  /** 暂存目录建在这下面 */
  readonly stagingParent: string;
}

export interface UpdateDependencies {
  readonly fileSystem: FileSystem;
  readonly store: ReleaseStore;
  readonly nodeArchive: NodeArchive;
  /** 取 node 官方下载包的字节；sha256 由这里核 */
  readonly downloadNode: (url: string) => Promise<Uint8Array>;
  readonly isPinnedArchive: (content: Uint8Array) => boolean;
}

export class ReleaseUpdate {
  private readonly dependencies: UpdateDependencies;

  constructor(dependencies: UpdateDependencies) {
    this.dependencies = dependencies;
  }

  private async readPolicyInput(file: string): Promise<Uint8Array> {
    try {
      return await this.dependencies.fileSystem.readBytes(file);
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        throw new UpdateRefusal({ code: 'policyFileMissing', path: file });
      }
      throw new Error(`cannot read ${file}`, { cause: error });
    }
  }

  private async writePolicy(configDirectory: string, staging: string): Promise<void> {
    const { fileSystem, store } = this.dependencies;
    const loaded = await loadUserConfig(fileSystem, path.join(configDirectory, 'config'));
    if (!loaded.ok) {
      throw new UpdateRefusal(
        'missing' in loaded
          ? { code: 'configMissing', path: loaded.missing }
          : { code: 'configInvalid', issues: loaded.issues },
      );
    }
    const keywords = await this.readPolicyInput(path.join(configDirectory, 'keywords'));
    const issue = checkKeywords(keywords);
    if (issue !== undefined) {
      throw new UpdateRefusal(issue);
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
      throw new UpdateRefusal({ code: 'nodeChecksum', url: nodeArchive.url });
    }
    await store.writeFile(path.join(staging, NODE_ARCHIVE_FILE), content, PRIVATE_FILE);
  }

  async run(request: UpdateRequest): Promise<UpdateOutcome> {
    const { fileSystem, store } = this.dependencies;
    let staging: string | undefined;
    try {
      staging = await store.makeTemporaryDirectory(request.stagingParent, 'gitgator-stage-');
      const identity = await request.source.export(staging);
      await this.writePolicy(request.configDirectory, staging);
      await this.writeNodeArchive(staging);
      const hash = await hashDirectory(fileSystem, store, staging);
      if (typeof hash !== 'string') {
        throw new UpdateRefusal({ code: 'archiveFailed', detail: `irregular entry ${hash.path}` });
      }
      return { kind: 'staged', staging, hash, ...identity };
    } catch (error) {
      if (staging !== undefined) {
        await store.removeTree(staging);
      }
      if (error instanceof UpdateRefusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    }
  }
}
