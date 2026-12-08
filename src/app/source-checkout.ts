// 源码 checkout 的唯一解析：update、install、规则命令从这里导出、读 examples。PATH 上的 gitgator 是已装版本（无 .git、无 examples），
// 所以先看 launcher 所在仓，不是就读你配置里的 source。source 只决定从哪导出，不决定信任：信任仍是 activate 的 rules-only 字节比对与 root 复哈希。
import path from 'node:path';

import type { FileSystem } from '../port/file-system.ts';
import type { PathInspector } from '../port/path-inspector.ts';

import { loadUserConfig } from './user-config-file.ts';

const GIT_DIRECTORY = '.git';

export interface SourceCheckoutIssue {
  readonly code: 'notSourceCheckout';
  /** launcher 所在目录（不是 checkout） */
  readonly launcher: string;
  /** 该写 source 的配置文件 */
  readonly config: string;
  /** 配置里 source 的值（有但不合格时） */
  readonly source?: string;
}

export type SourceCheckout =
  | { readonly ok: true; readonly path: string; readonly isLauncher: boolean }
  | { readonly ok: false; readonly issue: SourceCheckoutIssue };

/** .git 是目录（普通仓）或文件（git worktree）都算 */
async function hasGit(inspector: PathInspector, directory: string): Promise<boolean> {
  const status = await inspector.status(path.join(directory, GIT_DIRECTORY));
  return status?.kind === 'directory' || status?.kind === 'file';
}

/**
 * 1) launcher 所在仓有 .git → 它（返回真实路径，供 install 写进 source）；
 * 2) 否则配置里的 source：须是目录本身（lstat 不是链接）、真实路径等于写下的值（路径上任何一级都不经链接），且含 .git；
 * 3) 都不是 → notSourceCheckout。
 */
export async function resolveSourceCheckout(
  dependencies: { readonly inspector: PathInspector; readonly fileSystem: FileSystem },
  launcher: string,
  configFile: string,
): Promise<SourceCheckout> {
  const { inspector, fileSystem } = dependencies;
  if (await hasGit(inspector, launcher)) {
    return { ok: true, path: (await inspector.realPath(launcher)) ?? launcher, isLauncher: true };
  }
  const loaded = await loadUserConfig(fileSystem, configFile);
  const source = loaded.ok ? loaded.config.source : undefined;
  if (source === undefined) {
    return { ok: false, issue: { code: 'notSourceCheckout', launcher, config: configFile } };
  }
  const status = await inspector.status(source);
  const isPlainDirectory =
    status?.kind === 'directory' && (await inspector.realPath(source)) === source;
  return isPlainDirectory && (await hasGit(inspector, source))
    ? { ok: true, path: source, isLauncher: false }
    : { ok: false, issue: { code: 'notSourceCheckout', launcher, config: configFile, source } };
}
