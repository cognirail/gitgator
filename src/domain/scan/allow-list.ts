// allow 清单：一行 <仓> <路径通配> <规则通配>，只放过该仓这些路径的文件内容命中。通配 ** 跨目录，* 与 ? 不跨 /。
import { asciiLower, asciiTrim } from '../gator-rules/index.ts';

export interface AllowEntry {
  readonly path: RegExp;
  readonly rule: RegExp;
}

export type AllowListParseResult =
  | { readonly ok: true; readonly entries: readonly AllowEntry[] }
  | { readonly ok: false; readonly badLine: number };

/** 只留仓标识等于 repositoryId（不分大小写）的条目；任何一行不是三列就整份不可用 */
export function parseAllowList(text: string, repositoryId: string): AllowListParseResult {
  const entries: AllowEntry[] = [];
  const wanted = asciiLower(repositoryId);
  for (const [index, rawLine] of text.split('\n').entries()) {
    const line = asciiTrim(rawLine);
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    const fields = line.split(/[\t\n\v\f\r ]+/);
    const [repository, path, rule] = fields;
    if (
      repository === undefined ||
      path === undefined ||
      rule === undefined ||
      fields.length !== 3
    ) {
      return { ok: false, badLine: index + 1 };
    }
    if (asciiLower(repository) === wanted) {
      entries.push({ path: globToRegExp(path), rule: globToRegExp(rule) });
    }
  }
  return { ok: true, entries };
}

/** 文件 path 上被放过的规则通配 */
export function allowedRulesFor(entries: readonly AllowEntry[], path: string): readonly RegExp[] {
  return entries.filter((entry) => entry.path.test(path)).map((entry) => entry.rule);
}

const GLOB_TOKENS = { '**': '.*', '*': '[^/]*', '?': '[^/]' } as const satisfies Record<
  string,
  string
>;

export function globToRegExp(glob: string): RegExp {
  const source = glob
    .split(/(\*\*|\*|\?)/)
    .map((part) => (isGlobToken(part) ? GLOB_TOKENS[part] : escapeRegExp(part)))
    .join('');
  return new RegExp(`^${source}$`);
}

function isGlobToken(part: string): part is keyof typeof GLOB_TOKENS {
  return Object.hasOwn(GLOB_TOKENS, part);
}

function escapeRegExp(text: string): string {
  return text.replaceAll(/[$()*+.?[\\\]^{|}/-]/g, String.raw`\$&`);
}
