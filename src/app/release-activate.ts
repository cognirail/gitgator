// activate（root）：暂存目录整份拷进 root 区、重算哈希等于你确认的值，解出钉值校验过的 node，
// 组装版本目录 <releases>/<哈希> 并核执行链，最后原子换掉固定入口的链接。任何一步失败都不碰入口。
// 改规则（isRulesOnly）另加一道：root 区副本里 policy/ 以外的文件必须与当前已装版本逐字节相同，挡住夹带代码。
// 换入口后把提交 SHA 记进 <state>/release，改规则时 update 以它为 rev。
import path from 'node:path';

import {
  formatGatewayConfig,
  GATEWAY_CONFIG_FILE,
  type GatewayConfig,
} from '../domain/gateway-config.ts';
import type { ActivateIssue } from '../domain/admin-issue.ts';
import { ENTRY_NEXT_SUFFIX, LEGACY_RELEASE, type InstallLayout } from '../domain/install-layout.ts';
import type { NodeArchive } from '../domain/node-runtime.ts';
import {
  isCommitSha,
  isManifestHash,
  NODE_ARCHIVE_FILE,
  POLICY_DIRECTORY,
  RELEASE_STATE_FILE,
  releaseMode,
  RUNTIME_NODE,
} from '../domain/release.ts';
import type { FileSystem } from '../port/file-system.ts';
import type { ProcessRunner } from '../port/process-runner.ts';
import type { ReleaseStore } from '../port/release-store.ts';

import { findIrregular, hashDirectory } from './release-manifest.ts';

const TAR = '/usr/bin/tar';
const TAR_TIMEOUT_MS = 120_000;
const PRIVATE_DIRECTORY = 0o700;
const PRIVATE_FILE = 0o600;
const SHARED_DIRECTORY = 0o755;
const STAGING = 'staging';
const EXTRACT = 'extract';
const STATE_FILE_MODE = 0o644;

export type ActivateOutcome =
  | {
      readonly kind: 'activated';
      readonly release: string;
      readonly removed: readonly string[];
      /** 删不掉、留在 releases 下的旧版本（不影响入口） */
      readonly left: readonly string[];
      /** <state>/release 写成功没有；没写上时下次改规则会要求先跑 update */
      readonly isCommitRecorded: boolean;
    }
  | { readonly kind: 'refused'; readonly issue: ActivateIssue };

export interface ActivateRequest {
  readonly hash: string;
  /** update 打印的暂存目录（绝对路径） */
  readonly staging: string;
  /** 暂存目录导出自的提交（40 位十六进制），换入口后记进 <state>/release */
  readonly commit: string;
  /** 改规则：policy/ 以外必须与已装版本相同 */
  readonly isRulesOnly: boolean;
}

export interface ActivateDependencies {
  readonly layout: InstallLayout;
  /** 写进版本目录的 conf */
  readonly config: GatewayConfig;
  readonly fileSystem: FileSystem;
  readonly store: ReleaseStore;
  readonly runner: ProcessRunner;
  readonly nodeArchive: NodeArchive;
  readonly isPinnedArchive: (content: Uint8Array) => boolean;
  /** 用候选版本自己的 node 核候选版本的执行链（不依赖写令牌）；返回失败说明，空 = 通过 */
  readonly verifyCandidate: (release: string) => Promise<readonly string[]>;
}

class Refusal extends Error {
  readonly issue: ActivateIssue;

  constructor(issue: ActivateIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

export class ReleaseActivate {
  private readonly dependencies: ActivateDependencies;

  constructor(dependencies: ActivateDependencies) {
    this.dependencies = dependencies;
  }

  private get rootStaging(): string {
    return path.join(this.dependencies.layout.state, STAGING);
  }

  /** 逐个不跟随链接地读你的暂存目录，写进只有 root 能进的副本；之后只认副本 */
  private async copyStaging(staging: string): Promise<void> {
    const { fileSystem, store, layout } = this.dependencies;
    // 遍历只看子项：暂存目录本身是链接时会顺着它读到别处，先按 lstat 拒掉
    if ((await store.kind(staging)) !== 'directory') {
      throw new Refusal({ code: 'stagingIrregular', path: '.' });
    }
    let entries;
    try {
      entries = await fileSystem.walk(staging);
    } catch {
      throw new Refusal({ code: 'stagingUnreadable', staging });
    }
    const irregular = findIrregular(entries);
    if (irregular !== undefined) {
      throw new Refusal({ code: 'stagingIrregular', path: irregular.path });
    }
    await store.removeTree(this.rootStaging);
    await store.makeDirectory(layout.state, SHARED_DIRECTORY);
    await store.makeDirectory(this.rootStaging, PRIVATE_DIRECTORY);
    for (const entry of entries) {
      const target = path.join(this.rootStaging, entry.path);
      if (entry.kind === 'directory') {
        await store.makeDirectory(target, PRIVATE_DIRECTORY);
        continue;
      }
      let content: Uint8Array;
      try {
        content = await store.readRegularFile(path.join(staging, entry.path));
      } catch {
        throw new Refusal({ code: 'stagingIrregular', path: entry.path });
      }
      await store.writeFile(target, content, PRIVATE_FILE);
    }
  }

  /** 普通文件的相对路径，去掉 policy/ 与 isSkipped 命中的条目 */
  private async codeFiles(
    directory: string,
    isSkipped: (relative: string) => boolean,
  ): Promise<string[]> {
    const entries = await this.dependencies.fileSystem.walk(directory);
    return entries
      .filter((entry) => entry.kind === 'file')
      .map((entry) => entry.path)
      .filter((relative) => relative.split('/', 1)[0] !== POLICY_DIRECTORY && !isSkipped(relative));
  }

  /** root 区副本（去掉下载包）与固定入口指向的版本目录（去掉 conf、runtime/）逐字节比，差异路径全部列出 */
  private async ensureCodeUnchanged(): Promise<void> {
    const { store, layout } = this.dependencies;
    const runtime = path.dirname(RUNTIME_NODE);
    let installed: string[];
    try {
      installed = await this.codeFiles(
        layout.entry,
        (relative) => relative === GATEWAY_CONFIG_FILE || relative.split('/', 1)[0] === runtime,
      );
    } catch {
      throw new Refusal({ code: 'rulesOnlyNothingInstalled', entry: layout.entry });
    }
    const staged = await this.codeFiles(
      this.rootStaging,
      (relative) => relative === NODE_ARCHIVE_FILE,
    );
    const changed = new Set([
      ...installed.filter((relative) => !staged.includes(relative)),
      ...staged.filter((relative) => !installed.includes(relative)),
    ]);
    for (const relative of staged) {
      if (installed.includes(relative)) {
        const left = await store.readRegularFile(path.join(this.rootStaging, relative));
        const right = await store.readRegularFile(path.join(layout.entry, relative));
        if (Buffer.compare(left, right) !== 0) {
          changed.add(relative);
        }
      }
    }
    if (changed.size > 0) {
      throw new Refusal({
        code: 'rulesOnlyCodeChanged',
        paths: [...changed].toSorted((left, right) => left.localeCompare(right)),
      });
    }
  }

  /** 入口已换：记录失败不改变结论，只在结果里标出 */
  private async recordCommit(commit: string): Promise<boolean> {
    const { store, layout } = this.dependencies;
    const file = path.join(layout.state, RELEASE_STATE_FILE);
    try {
      await store.writeFile(file, `${commit}\n`, STATE_FILE_MODE);
      await store.setRootOwner(file);
      return true;
    } catch {
      return false;
    }
  }

  private async extractNode(): Promise<Uint8Array> {
    const { store, runner, nodeArchive, isPinnedArchive } = this.dependencies;
    const archive = path.join(this.rootStaging, NODE_ARCHIVE_FILE);
    if (!isPinnedArchive(await store.readRegularFile(archive))) {
      throw new Refusal({ code: 'nodeChecksum' });
    }
    const extract = path.join(this.rootStaging, EXTRACT);
    await store.makeDirectory(extract, PRIVATE_DIRECTORY);
    const result = await runner.run(
      TAR,
      ['-x', '-z', '-f', archive, '-C', extract, nodeArchive.binary],
      { timeoutMs: TAR_TIMEOUT_MS },
    );
    if (result.exitCode !== 0) {
      throw new Refusal({ code: 'nodeExtractFailed', detail: result.stderr.trim() });
    }
    try {
      return await store.readRegularFile(path.join(extract, nodeArchive.binary));
    } catch {
      throw new Refusal({ code: 'nodeExtractFailed', detail: nodeArchive.binary });
    }
  }

  /** 副本去掉下载包，加上 runtime/node 与 conf；全部按版本目录权限写、属主交给 root */
  private async assemble(hash: string, node: Uint8Array): Promise<string> {
    const { fileSystem, store, config, layout } = this.dependencies;
    await store.makeDirectory(layout.releases, SHARED_DIRECTORY);
    await store.setRootOwner(layout.releases);
    // 每次新建唯一目录：重装同一版本也不会先删掉入口正指着的目录
    const release = await store.makeTemporaryDirectory(layout.releases, `${hash}-`);
    await store.makeDirectory(release, SHARED_DIRECTORY);
    const entries = await fileSystem.walk(this.rootStaging);
    for (const entry of entries) {
      if (entry.path === NODE_ARCHIVE_FILE || entry.path.split('/', 1)[0] === EXTRACT) {
        continue;
      }
      const target = path.join(release, entry.path);
      if (entry.kind === 'directory') {
        await store.makeDirectory(target, releaseMode(entry.path, true));
        continue;
      }
      const content = await store.readRegularFile(path.join(this.rootStaging, entry.path));
      await store.writeFile(target, content, releaseMode(entry.path, false));
    }
    await store.makeDirectory(path.join(release, path.dirname(RUNTIME_NODE)), SHARED_DIRECTORY);
    await store.writeFile(path.join(release, RUNTIME_NODE), node, releaseMode(RUNTIME_NODE, false));
    await store.writeFile(
      path.join(release, GATEWAY_CONFIG_FILE),
      formatGatewayConfig(config),
      releaseMode(GATEWAY_CONFIG_FILE, false),
    );
    await store.setRootOwner(release);
    const assembled = await fileSystem.walk(release);
    for (const entry of assembled) {
      await store.setRootOwner(path.join(release, entry.path));
    }
    return release;
  }

  /** 新链接先建在旁边再 rename 盖过去：入口始终存在。旧版的真目录只能先挪走，这一次有毫秒级空窗 */
  private async switchEntry(release: string): Promise<void> {
    const { store, layout } = this.dependencies;
    const next = `${layout.entry}${ENTRY_NEXT_SUFFIX}`;
    const current = await store.kind(layout.entry);
    if (current === 'file' || current === 'other') {
      throw new Refusal({ code: 'entryIsFile', entry: layout.entry });
    }
    await store.removeTree(next);
    await store.makeSymlink(path.relative(path.dirname(layout.entry), release), next);
    await store.setRootOwner(next);
    if (current !== 'directory') {
      await store.rename(next, layout.entry);
      return;
    }
    const legacy = path.join(layout.releases, LEGACY_RELEASE);
    await store.removeTree(legacy);
    await store.rename(layout.entry, legacy);
    try {
      await store.rename(next, layout.entry);
    } catch (error) {
      // 新链接没放进去：旧目录挪回原位，入口不空着
      await store.rename(legacy, layout.entry);
      throw error;
    }
  }

  /** 入口已换成新版：删旧版失败不改变结论，只列出留下的目录 */
  private async removeStale(names: readonly string[]): Promise<readonly string[]> {
    const { store, layout } = this.dependencies;
    const left: string[] = [];
    for (const name of names) {
      try {
        await store.removeTree(path.join(layout.releases, name));
      } catch {
        left.push(name);
      }
    }
    return left;
  }

  async run(request: ActivateRequest): Promise<ActivateOutcome> {
    const { hash, staging, commit, isRulesOnly } = request;
    const { fileSystem, store, layout, verifyCandidate } = this.dependencies;
    try {
      if (!isManifestHash(hash)) {
        throw new Refusal({ code: 'badHash', hash });
      }
      if (!isCommitSha(commit)) {
        throw new Refusal({ code: 'badCommit', commit });
      }
      if (!path.isAbsolute(staging)) {
        throw new Refusal({ code: 'stagingNotAbsolute', staging });
      }
      await this.copyStaging(staging);
      const actual = await hashDirectory(fileSystem, store, this.rootStaging);
      if (actual !== hash) {
        throw new Refusal({
          code: 'hashMismatch',
          expected: hash,
          actual: typeof actual === 'string' ? actual : actual.path,
        });
      }
      if (isRulesOnly) {
        await this.ensureCodeUnchanged();
      }
      const node = await this.extractNode();
      const release = await this.assemble(hash, node);
      const rejection = await verifyCandidate(release);
      if (rejection.length > 0) {
        await store.removeTree(release);
        throw new Refusal({ code: 'candidateRejected', lines: rejection });
      }
      const name = path.basename(release);
      const existing = await store.list(layout.releases);
      const stale = existing.filter((other) => other !== name);
      await this.switchEntry(release);
      const isCommitRecorded = await this.recordCommit(commit);
      const left = await this.removeStale(stale);
      return {
        kind: 'activated',
        release,
        removed: stale.filter((other) => !left.includes(other)),
        left,
        isCommitRecorded,
      };
    } catch (error) {
      if (error instanceof Refusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    } finally {
      await store.removeTree(this.rootStaging);
    }
  }
}
