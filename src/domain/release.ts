// 一个网关版本的文件集：update 以你的账号导出到暂存目录，activate 由 root 核对后组装成版本目录 <releases>/<哈希>。
// 暂存目录的布局就是版本目录去掉 runtime/ 与 conf、多一个 node 下载包；清单哈希覆盖暂存目录里的全部文件。
import { createHash } from 'node:crypto';

import { formatIdentity } from './identity.ts';
import type { UserConfig } from './config.ts';
import { parseKeywords } from './scan/rules.ts';
import { toByteText } from './scan/byte-text.ts';

/** 暂存目录里的 node 官方下载包（进清单哈希；root 只从里面解出 bin/node） */
export const NODE_ARCHIVE_FILE = 'node.tar.gz';
export const RUNTIME_NODE = 'runtime/node';
export const PACKAGE_JSON_FILE = 'package.json';
export const PACKAGE_JSON = '{ "type": "module" }\n';
/** 仓里 launcher/ 下的启动器 → 版本目录里的位置 */
export const LAUNCHERS: ReadonlyMap<string, string> = new Map([
  ['launcher/gitgator-serve', 'gitgator-serve'],
  ['launcher/gitgator', 'gitgator'],
  ['launcher/gh-read', 'gh-read'],
  ['launcher/hooks/pre-receive', 'hooks/pre-receive'],
  ['launcher/git-remote-gitgator', 'git-remote-gitgator'],
  ['launcher/git-credential-gitgator', 'git-credential-gitgator'],
]);
/** update 从提交里导出的目录 */
export const ARCHIVED_DIRECTORIES = ['src', 'launcher'] as const;

/** npm 上的包名；包目录 = package.json 的 name 是它且带 release.json */
export const PACKAGE_NAME = 'gitgator';
/** 发布时由 CI 写进包根的版本信息：版本号、发布的提交与说明首行（update 确认页照旧显示提交与说明） */
export const RELEASE_INFO_FILE = 'release.json';
export const NPM_REGISTRY = 'https://registry.npmjs.org/';

export interface ReleaseInfo {
  readonly version: string;
  readonly commit: string;
  readonly subject: string;
}

const PACKAGE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** release.json 的内容；字段缺、类型不对、版本号或提交不合格都返回 undefined */
export function parseReleaseInfo(text: string): ReleaseInfo | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // 坏文件按「不是发布包」处理，由调用方给拒因
    return undefined;
  }
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const { version, commit, subject } = value as Record<string, unknown>;
  return typeof subject === 'string' &&
    typeof version === 'string' &&
    typeof commit === 'string' &&
    PACKAGE_VERSION.test(version) &&
    isCommitSha(commit)
    ? { version, commit, subject }
    : undefined;
}

const SRI_SHA512 = 'sha512-';

/** registry 给的 dist.integrity（SRI，只认 sha512）与字节是否一致；不是 sha512 的一律不认 */
export function isIntegrityMatch(content: Uint8Array, integrity: string): boolean {
  if (!integrity.startsWith(SRI_SHA512)) {
    return false;
  }
  const expected = Buffer.from(integrity.slice(SRI_SHA512.length), 'base64');
  const actual = createHash('sha512').update(content).digest();
  return expected.equals(actual);
}

const EXECUTABLES: ReadonlySet<string> = new Set([...LAUNCHERS.values(), RUNTIME_NODE]);
const DIRECTORY_MODE = 0o755;
const EXECUTABLE_MODE = 0o755;
const FILE_MODE = 0o644;

/** 版本目录里每个条目的权限：目录与启动器、解释器 755，其余 644 */
export function releaseMode(relativePath: string, isDirectory: boolean): number {
  if (isDirectory) {
    return DIRECTORY_MODE;
  }
  return EXECUTABLES.has(relativePath) ? EXECUTABLE_MODE : FILE_MODE;
}

const MANIFEST_HASH = /^[0-9a-f]{16}$/;

export function isManifestHash(text: string): boolean {
  return MANIFEST_HASH.test(text);
}

const COMMIT_SHA = /^[0-9a-f]{40}$/;

export function isCommitSha(text: string): boolean {
  return COMMIT_SHA.test(text);
}

/** <state>/release：activate 成功后由 root 写入已装版本的提交 SHA，改规则时 update 以它为 rev（不顺带升级代码） */
export const RELEASE_STATE_FILE = 'release';
/** 版本目录里的策略目录：改规则（activate --rules-only）只许这里变 */
export const POLICY_DIRECTORY = 'policy';

export type PolicyInputIssue =
  { readonly code: 'keywordsEmpty' } | { readonly code: 'keywordWordEmpty'; readonly line: number };

/** 与推送时的加载同一判据：没有有效关键字、或 word: 后为空，在出可确认的哈希之前就拒 */
export function checkKeywords(content: Uint8Array): PolicyInputIssue | undefined {
  const parsed = parseKeywords(toByteText(content));
  if (!parsed.ok) {
    return { code: 'keywordWordEmpty', line: parsed.emptyWordLine };
  }
  return parsed.rules.length === 0 ? { code: 'keywordsEmpty' } : undefined;
}

function lines(items: readonly string[]): string {
  return items.map((item) => `${item}\n`).join('');
}

/** 由用户配置生成的 policy 文件（keywords、allow 原样拷贝，不在这里） */
export function renderPolicyFiles(config: UserConfig): ReadonlyMap<string, string> {
  return new Map([
    ['owners', lines(config.owners)],
    ['identity', `${formatIdentity(config.identity)}\n`],
    ['lang', `${config.language}\n`],
    ['pass_hosts', lines(config.passHosts ?? [])],
    ['refuse_remote_hosts', lines(config.refuseRemoteHosts)],
    ['gitlab_hosts', lines(config.gitlabHosts)],
    ['deny_tags', lines(config.denyTags)],
    ['allow_auto_merge', lines(config.allowAutoMerge)],
  ]);
}
