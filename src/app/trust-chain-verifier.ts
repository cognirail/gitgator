// 执行链校验：网关安装目录整树（运行时代码、conf、规则）、正在执行的 node、git 与它带凭据时调用的子程序。
// git 先核本身，过了才执行它取 exec-path：没过的 git 一次都不跑。
import path from 'node:path';

import { isTrustedStatus, selfAndAncestors, type ChainIssue } from '../domain/trust-chain.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import type { ProcessRunner } from '../port/process-runner.ts';

/** git 带凭据联网与收推送时会执行的子程序（在 git --exec-path 下） */
const GIT_HELPERS = [
  'git-remote-https',
  'git-credential-store',
  'git-receive-pack',
  'git-upload-pack',
] as const;
const EXEC_PATH_TIMEOUT_MS = 10_000;

export interface ChainTargets {
  /** 网关安装目录（当前版本目录的真实路径）：整树都要可信，且里面不许有链接 */
  readonly library: string;
  /** 固定入口（指向版本目录的链接）：给了就要求它解析到 library；激活前核候选版本时不给 */
  readonly entry?: string;
  /** 正在执行网关代码的 node */
  readonly runtime: string;
  readonly git: string;
}

export class TrustChainVerifier {
  private readonly inspector: PathInspector;
  private readonly runner: ProcessRunner;

  constructor(inspector: PathInspector, runner: ProcessRunner) {
    this.inspector = inspector;
    this.runner = runner;
  }

  /** 解析真实路径后核自身与每层祖先；同一层只报一次，但结论记着：后面经过它的文件同样算不可信 */
  private async checkFile(
    file: string,
    verdicts: Map<string, boolean>,
    issues: ChainIssue[],
  ): Promise<boolean> {
    const real = await this.inspector.realPath(file);
    if (real === undefined) {
      issues.push({ code: 'missing', path: file });
      return false;
    }
    let isTrusted = true;
    for (const layer of selfAndAncestors(real)) {
      const known = verdicts.get(layer);
      if (known !== undefined) {
        isTrusted &&= known;
        continue;
      }
      const status = await this.inspector.status(layer);
      if (status === undefined) {
        issues.push({ code: 'missing', path: layer });
        return false;
      }
      const isLayerTrusted = isTrustedStatus(status);
      verdicts.set(layer, isLayerTrusted);
      if (!isLayerTrusted) {
        issues.push({
          code: 'writable',
          path: layer,
          uid: status.uid,
          gid: status.gid,
          mode: status.mode,
          via: file,
        });
        isTrusted = false;
      }
    }
    return isTrusted;
  }

  /** 安装目录逐层往下：每个条目自身可信、不是链接（链接能把校验过的名字指到别处） */
  private async checkLibrary(directory: string, issues: ChainIssue[]): Promise<void> {
    const names = await this.inspector.list(directory);
    for (const name of names) {
      const entry = path.join(directory, name);
      const status = await this.inspector.status(entry);
      if (status === undefined) {
        continue;
      }
      if (status.kind === 'symlink') {
        issues.push({ code: 'linkInLibrary', path: entry });
        continue;
      }
      if (!isTrustedStatus(status)) {
        issues.push({
          code: 'writable',
          path: entry,
          uid: status.uid,
          gid: status.gid,
          mode: status.mode,
          via: entry,
        });
      }
      if (status.kind === 'directory') {
        await this.checkLibrary(entry, issues);
      }
    }
  }

  private async gitExecPath(git: string): Promise<string | undefined> {
    const result = await this.runner.run(git, ['--exec-path'], {
      env: { PATH: '/usr/bin:/bin' },
      timeoutMs: EXEC_PATH_TIMEOUT_MS,
      stdin: '',
    });
    const execPath = result.stdout.trim();
    return result.exitCode === 0 && path.isAbsolute(execPath) ? execPath : undefined;
  }

  async verify(targets: ChainTargets): Promise<readonly ChainIssue[]> {
    const issues: ChainIssue[] = [];
    const checked = new Map<string, boolean>();
    if (
      targets.entry !== undefined &&
      (await this.inspector.realPath(targets.entry)) !== targets.library
    ) {
      issues.push({ code: 'entryElsewhere', path: targets.entry, library: targets.library });
    }
    if (await this.checkFile(targets.library, checked, issues)) {
      await this.checkLibrary(targets.library, issues);
    }
    await this.checkFile(targets.runtime, checked, issues);
    if (!(await this.checkFile(targets.git, checked, issues))) {
      return issues;
    }
    const execPath = await this.gitExecPath(targets.git);
    if (execPath === undefined) {
      issues.push({ code: 'execPathFailed', git: targets.git });
      return issues;
    }
    for (const helper of GIT_HELPERS) {
      await this.checkFile(path.join(execPath, helper), checked, issues);
    }
    return issues;
  }
}
