// update、install 导出代码的来源目录的唯一解析：git 源码仓，或 npm 包目录。PATH 上的 gitgator 是已装版本（无 .git、无 examples），
// 所以先看 launcher 所在目录，不是就读你配置里的 source。source 只决定从哪导出，不决定信任：信任仍是 activate 的 rules-only 字节比对与 root 复哈希。
import path from 'node:path';

import type { ConfigIssue } from '../domain/config.ts';
import { PACKAGE_JSON_FILE, PACKAGE_NAME, RELEASE_INFO_FILE } from '../domain/release.ts';
import type { FileSystem } from '../port/file-system.ts';
import type { PathInspector } from '../port/path-inspector.ts';

import { loadUserConfig } from './user-config-file.ts';

const GIT_DIRECTORY = '.git';

export type SourceCheckoutIssue = NotSourceCheckout | ConfigInvalid;

/** 配置读得到但不合格（如写了已装版本还不认识的键）：直接报哪一条，不当成没写 source */
interface ConfigInvalid {
  readonly code: 'configInvalid';
  readonly issues: readonly ConfigIssue[];
}

interface NotSourceCheckout {
  readonly code: 'notSourceCheckout';
  /** launcher 所在目录（不是来源目录） */
  readonly launcher: string;
  /** 该写 source 的配置文件 */
  readonly config: string;
  /** 配置里 source 的值（有但不合格时） */
  readonly source?: string;
}

/** git：源码仓，按提交导出；package：npm 包目录，按 release.json 的版本从 registry 导出 */
export type SourceKind = 'git' | 'package';

export type SourceCheckout =
  | {
      readonly ok: true;
      readonly path: string;
      readonly kind: SourceKind;
      readonly isLauncher: boolean;
    }
  | { readonly ok: false; readonly issue: SourceCheckoutIssue };

interface Dependencies {
  readonly inspector: PathInspector;
  readonly fileSystem: FileSystem;
}

/** .git 是目录（普通仓）或文件（git worktree）都算 */
async function hasGit(inspector: PathInspector, directory: string): Promise<boolean> {
  const status = await inspector.status(path.join(directory, GIT_DIRECTORY));
  return status?.kind === 'directory' || status?.kind === 'file';
}

/** package.json 的 name 是 gitgator 且带 release.json（只有发布包里才有） */
async function isPackage(dependencies: Dependencies, directory: string): Promise<boolean> {
  const { inspector, fileSystem } = dependencies;
  const info = await inspector.status(path.join(directory, RELEASE_INFO_FILE));
  if (info?.kind !== 'file') {
    return false;
  }
  try {
    const manifest: unknown = JSON.parse(
      await fileSystem.readText(path.join(directory, PACKAGE_JSON_FILE)),
    );
    return (
      typeof manifest === 'object' &&
      manifest !== null &&
      (manifest as Record<string, unknown>).name === PACKAGE_NAME
    );
  } catch {
    // 读不出或不是 JSON：不是发布包，由调用方给 notSourceCheckout
    return false;
  }
}

async function kindOf(
  dependencies: Dependencies,
  directory: string,
): Promise<SourceKind | undefined> {
  if (await hasGit(dependencies.inspector, directory)) {
    return 'git';
  }
  return (await isPackage(dependencies, directory)) ? 'package' : undefined;
}

/**
 * 1) launcher 所在目录是 git 仓或 npm 包 → 它（返回真实路径，供 install 写进 source）；
 * 2) 否则配置里的 source：须是目录本身（lstat 不是链接）、真实路径等于写下的值（路径上任何一级都不经链接），且是 git 仓或 npm 包；
 * 3) 都不是 → notSourceCheckout。
 */
export async function resolveSourceCheckout(
  dependencies: Dependencies,
  launcher: string,
  configFile: string,
): Promise<SourceCheckout> {
  const { inspector, fileSystem } = dependencies;
  const launcherKind = await kindOf(dependencies, launcher);
  if (launcherKind !== undefined) {
    return {
      ok: true,
      path: (await inspector.realPath(launcher)) ?? launcher,
      kind: launcherKind,
      isLauncher: true,
    };
  }
  const loaded = await loadUserConfig(fileSystem, configFile);
  if (!loaded.ok && 'issues' in loaded) {
    return { ok: false, issue: { code: 'configInvalid', issues: loaded.issues } };
  }
  const source = loaded.ok ? loaded.config.source : undefined;
  if (source === undefined) {
    return { ok: false, issue: { code: 'notSourceCheckout', launcher, config: configFile } };
  }
  const status = await inspector.status(source);
  const isPlainDirectory =
    status?.kind === 'directory' && (await inspector.realPath(source)) === source;
  const kind = isPlainDirectory ? await kindOf(dependencies, source) : undefined;
  return kind === undefined
    ? { ok: false, issue: { code: 'notSourceCheckout', launcher, config: configFile, source } }
    : { ok: true, path: source, kind, isLauncher: false };
}
