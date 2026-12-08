// 只改规则时的来源：从已装版本目录（root 所有）照拷代码，不碰源码仓也不碰 npm。去掉 conf、runtime/ 与 policy/，
// 剩下的正是暂存目录要的代码；activate --rules-only 仍逐字节核对代码没变。
import path from 'node:path';

import { GATEWAY_CONFIG_FILE } from '../domain/gateway-config.ts';
import { POLICY_DIRECTORY, RUNTIME_NODE } from '../domain/release.ts';
import type { FileSystem } from '../port/file-system.ts';
import type { ReleaseStore } from '../port/release-store.ts';

import {
  PRIVATE_DIRECTORY,
  PRIVATE_FILE,
  UpdateRefusal,
  type ReleaseSource,
  type SourceIdentity,
} from './release-source.ts';

const SKIPPED_TOP: ReadonlySet<string> = new Set([
  GATEWAY_CONFIG_FILE,
  path.dirname(RUNTIME_NODE),
  POLICY_DIRECTORY,
]);

export interface InstalledSourceDependencies {
  readonly fileSystem: FileSystem;
  readonly store: ReleaseStore;
}

export class InstalledReleaseSource implements ReleaseSource {
  private readonly dependencies: InstalledSourceDependencies;
  private readonly entry: string;
  private readonly commit: string;

  /** entry：已装版本的固定入口；commit：<state>/release 记下的已装提交 */
  constructor(dependencies: InstalledSourceDependencies, entry: string, commit: string) {
    this.dependencies = dependencies;
    this.entry = entry;
    this.commit = commit;
  }

  async export(staging: string): Promise<SourceIdentity> {
    const { fileSystem, store } = this.dependencies;
    const entries = await fileSystem.walk(this.entry);
    for (const entry of entries) {
      if (SKIPPED_TOP.has(entry.path.split('/', 1)[0] ?? '')) {
        continue;
      }
      const target = path.join(staging, entry.path);
      if (entry.kind === 'directory') {
        await store.makeDirectory(target, PRIVATE_DIRECTORY);
      } else if (entry.kind === 'file') {
        const content = await store.readRegularFile(path.join(this.entry, entry.path));
        await store.writeFile(target, content, PRIVATE_FILE);
      } else {
        throw new UpdateRefusal({ code: 'archiveFailed', detail: `irregular entry ${entry.path}` });
      }
    }
    return { commit: this.commit };
  }
}
