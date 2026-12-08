// gh-read：你日常账号（和 agent）的只读 gh 入口。权限边界在 GitHub 服务端（只读 PAT）；
// 这里的子命令清单只是让误用当场报错，不是安全边界。
import { isSameOwner } from './github.ts';

export type GhReadIssue =
  | { readonly code: 'ghr.ownerValueMissing' }
  | { readonly code: 'ghr.apiWriteFlag'; readonly flag: string }
  | { readonly code: 'ghr.notReadOnly'; readonly command: string; readonly subcommand: string }
  | { readonly code: 'ghr.noOrigin' }
  | { readonly code: 'ghr.originNotGithub' }
  | { readonly code: 'ghr.configUnreadable'; readonly config: string }
  | { readonly code: 'ghr.ownerNotConfigured'; readonly owner: string; readonly config: string }
  | { readonly code: 'ghr.tokenMissing'; readonly owner: string }
  | { readonly code: 'ghr.ghMissing' };

export type GhReadArguments =
  | { readonly ok: true; readonly owner: string | undefined; readonly ghArgs: readonly string[] }
  | { readonly ok: false; readonly issue: GhReadIssue };

const OWNER_FLAG = '--owner';
/** 子命令 + 二级子命令；'*' = 二级任意（含没有） */
const READ_ONLY = new Map<string, ReadonlySet<string> | '*'>([
  ['api', '*'],
  ['search', '*'],
  ['repo', new Set(['view', 'list'])],
  ['issue', new Set(['list', 'view'])],
  ['pr', new Set(['list', 'view', 'diff', 'checks'])],
  ['release', new Set(['list', 'view'])],
]);
/** api 只允许 GET：改方法、带请求体的参数一律拒（-f / -F 连写值也算） */
const API_WRITE_EXACT = new Set(['-X', '-f', '-F']);
const API_WRITE_PREFIXES = ['--method', '--field', '--raw-field', '--input', '-f', '-F'];

function isApiWriteFlag(argument: string): boolean {
  return (
    API_WRITE_EXACT.has(argument) ||
    API_WRITE_PREFIXES.some((prefix) => argument.startsWith(prefix))
  );
}

/** 只认最前面的 --owner <owner>；其余原样交给 gh */
export function parseGhReadArguments(args: readonly string[]): GhReadArguments {
  let owner: string | undefined;
  let rest = args;
  if (rest[0] === OWNER_FLAG) {
    owner = rest[1];
    if (owner === undefined) {
      return { ok: false, issue: { code: 'ghr.ownerValueMissing' } };
    }
    rest = rest.slice(2);
  }
  const command = rest[0] ?? '';
  const subcommand = rest[1] ?? '';
  const allowed = READ_ONLY.get(command);
  if (allowed === undefined || (allowed !== '*' && !allowed.has(subcommand))) {
    return { ok: false, issue: { code: 'ghr.notReadOnly', command, subcommand } };
  }
  if (command === 'api') {
    const flag = rest.slice(1).find((argument) => isApiWriteFlag(argument));
    if (flag !== undefined) {
      return { ok: false, issue: { code: 'ghr.apiWriteFlag', flag } };
    }
  }
  return { ok: true, owner, ghArgs: rest };
}

const GITHUB_ORIGIN =
  /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^/@]*@)?github\.com\/)([^/]+)\//;

/** origin 的三种 GitHub 写法取 owner：git@github.com:o/r、ssh://git@github.com/o/r、https://[user@]github.com/o/r */
export function ownerFromOrigin(url: string): string | undefined {
  return GITHUB_ORIGIN.exec(url)?.[1];
}

/** 按配置 owners 的写法规范大小写；不在 owners 里返回 undefined */
export function canonicalOwner(owner: string, owners: readonly string[]): string | undefined {
  return owners.find((candidate) => isSameOwner(candidate, owner));
}
