// npm 来源：本地包目录只用来定版本号（release.json）；代码从 registry 重新下载同版本 tarball、按 dist.integrity（sha512）
// 核对后导出，不读本地包目录里的 src。本机同账号进程改了全局 node_modules，update 也导不进去。
import path from 'node:path';

import {
  isIntegrityMatch,
  PACKAGE_NAME,
  parseReleaseInfo,
  RELEASE_INFO_FILE,
} from '../domain/release.ts';
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';
import type { PackageRegistry } from '../port/package-registry.ts';
import type { ProcessRunner } from '../port/process-runner.ts';
import type { ReleaseStore } from '../port/release-store.ts';

import {
  placeLaunchers,
  UpdateRefusal,
  type ReleaseSource,
  type SourceIdentity,
} from './release-source.ts';

const TAR = '/usr/bin/tar';
const TAR_TIMEOUT_MS = 60_000;
/** npm tarball 里每个条目都在 package/ 下；只解版本目录要的代码与发布信息 */
const PACKED_MEMBERS = ['package/src', 'package/launcher', `package/${RELEASE_INFO_FILE}`];

export interface PackageSourceDependencies {
  readonly fileSystem: FileSystem;
  readonly runner: ProcessRunner;
  readonly store: ReleaseStore;
  readonly registry: PackageRegistry;
}

export class PackageReleaseSource implements ReleaseSource {
  private readonly dependencies: PackageSourceDependencies;
  private readonly directory: string;

  /** directory：本地 npm 包目录（package.json 的 name 是 gitgator 且带 release.json） */
  constructor(dependencies: PackageSourceDependencies, directory: string) {
    this.dependencies = dependencies;
    this.directory = directory;
  }

  private async localVersion(): Promise<string> {
    const file = path.join(this.directory, RELEASE_INFO_FILE);
    let text: string;
    try {
      text = await this.dependencies.fileSystem.readText(file);
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        throw new UpdateRefusal({ code: 'packageInfoInvalid', path: file });
      }
      throw new Error(`cannot read ${file}`, { cause: error });
    }
    const info = parseReleaseInfo(text);
    if (info === undefined) {
      throw new UpdateRefusal({ code: 'packageInfoInvalid', path: file });
    }
    return info.version;
  }

  private async download(version: string): Promise<Uint8Array> {
    const { registry } = this.dependencies;
    let content: Uint8Array;
    try {
      const published = await registry.version(PACKAGE_NAME, version);
      if (published === undefined) {
        throw new UpdateRefusal({ code: 'packageNotPublished', version });
      }
      content = await registry.download(published.tarball);
      if (!isIntegrityMatch(content, published.integrity)) {
        throw new UpdateRefusal({ code: 'packageIntegrity', version });
      }
    } catch (error) {
      if (error instanceof UpdateRefusal) {
        throw error;
      }
      throw new UpdateRefusal({
        code: 'packageRegistry',
        detail: error instanceof Error ? error.message : String(error),
      });
    }
    return content;
  }

  async export(staging: string): Promise<SourceIdentity> {
    const { runner, store } = this.dependencies;
    const version = await this.localVersion();
    const tarball = await this.download(version);
    const extracted = await runner.run(
      TAR,
      ['-x', '-f', '-', '-C', staging, '--strip-components', '1', ...PACKED_MEMBERS],
      { stdin: tarball, timeoutMs: TAR_TIMEOUT_MS },
    );
    if (extracted.exitCode !== 0) {
      throw new UpdateRefusal({ code: 'archiveFailed', detail: extracted.stderr.trim() });
    }
    // 确认页显示的版本、提交与说明取自核对过的 tarball，不取本地包目录
    const infoFile = path.join(staging, RELEASE_INFO_FILE);
    const info = parseReleaseInfo(new TextDecoder().decode(await store.readRegularFile(infoFile)));
    if (info?.version !== version) {
      throw new UpdateRefusal({ code: 'packageInfoInvalid', path: infoFile });
    }
    await store.removeTree(infoFile);
    await placeLaunchers(store, staging);
    return { commit: info.commit, subject: info.subject, version };
  }
}
