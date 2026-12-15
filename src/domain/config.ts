// ~/.config/gitgator/config 的语法与语义：一行一个 key = value，# 开头为注释；只认下列键，不 source、不求值。
import {
  isGithubOwner,
  isSameOwner,
  parseGithubRepository,
  type GithubRepository,
} from './github.ts';
import { isGitlabHost, parseProjectPattern } from './gitlab.ts';
import { checkHostPattern } from './host-pattern.ts';
import { parseIdentity, type Identity } from './identity.ts';

export const LANGUAGES = ['zh', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

export interface UserConfig {
  readonly owners: readonly string[];
  readonly login: string;
  readonly identity: Identity;
  readonly language: Language;
  /** 原样保留，可以 ~ 开头：展开要知道家目录，由读配置的一方做 */
  readonly scanRoot: string | undefined;
  readonly refuseRemoteHosts: readonly string[];
  /** undefined = 还没问过；空数组 = 问过、不放行任何主机 */
  readonly passHosts: readonly string[] | undefined;
  /** 每个 owner 至多一个私有 canary 仓 */
  readonly canaries: readonly GithubRepository[];
  /** 经网关写的 GitLab 主机（精确主机名，小写） */
  readonly gitlabHosts: readonly string[];
  /** 拒推 tag 的 GitLab 项目通配（<host>/<路径通配>，小写） */
  readonly denyTags: readonly string[];
  /** 放行「自动合并」push option 的 GitLab 项目通配；不在里面的一律拒 */
  readonly allowAutoMerge: readonly string[];
  /** 源码 checkout 的真实绝对路径（install 在源码里跑时写下）；PATH 上的已装版本靠它找 examples 与导出源 */
  readonly source?: string;
}

/** 配置文件里每个键解析后的值；键名即文件里的写法 */
interface ConfigValues {
  readonly owners: readonly string[];
  readonly login: string;
  readonly identity: Identity;
  readonly lang: Language;
  readonly scan_root: string;
  readonly refuse_remote_hosts: readonly string[];
  readonly pass_hosts: readonly string[];
  readonly canary: readonly GithubRepository[];
  readonly source: string;
  readonly gitlab_hosts: readonly string[];
  readonly deny_tags: readonly string[];
  readonly allow_auto_merge: readonly string[];
}
export type ConfigKey = keyof ConfigValues;

export type ConfigIssue =
  | { readonly code: 'malformedLine'; readonly line: number; readonly text: string }
  | { readonly code: 'unknownKey'; readonly line: number; readonly key: string }
  | {
      readonly code: 'invalidValue';
      readonly line: number;
      readonly key: ConfigKey;
      readonly value: string;
    }
  | { readonly code: 'missingRequired'; readonly keys: readonly ConfigKey[] }
  | { readonly code: 'loginNotOwner'; readonly login: string }
  | { readonly code: 'passHostMatchesGithub'; readonly pattern: string }
  | { readonly code: 'canaryOwnerNotListed'; readonly canary: string }
  | { readonly code: 'duplicateCanaryOwner'; readonly owner: string }
  | { readonly code: 'gitlabHostUnknown'; readonly key: ConfigKey; readonly pattern: string };

export type ConfigParseResult =
  | { readonly ok: true; readonly config: UserConfig }
  | { readonly ok: false; readonly issues: readonly ConfigIssue[] };

const OWNER_LIST = /^[A-Za-z0-9-]+( +[A-Za-z0-9-]+)*$/;
const HOST_LIST = /^[A-Za-z0-9][A-Za-z0-9.-]*( +[A-Za-z0-9][A-Za-z0-9.-]*)*$/;
const SCAN_ROOT = /^(~(\/\P{Cc}*)?|\/\P{Cc}*)$/u;
/** 只认绝对路径：它由 install 写下，不展开 ~ */
const SOURCE = /^\/\P{Cc}*$/u;

/** 每个键：原始值（已去首尾空白）→ 解析后的值，不合格返回 undefined */
const PARSERS: { readonly [K in ConfigKey]: (raw: string) => ConfigValues[K] | undefined } = {
  owners: (raw) => (OWNER_LIST.test(raw) ? splitWords(raw) : undefined),
  login: (raw) => (isGithubOwner(raw) ? raw : undefined),
  identity: parseIdentity,
  lang: (raw) => LANGUAGES.find((language) => language === raw),
  scan_root: (raw) => (SCAN_ROOT.test(raw) ? raw : undefined),
  refuse_remote_hosts: (raw) => (HOST_LIST.test(raw) ? splitWords(raw) : undefined),
  pass_hosts: parsePassHosts,
  canary: parseCanaries,
  source: (raw) => (SOURCE.test(raw) ? raw : undefined),
  gitlab_hosts: (raw) => parseWordList(raw.toLowerCase(), isGitlabHost),
  deny_tags: parseProjectPatterns,
  allow_auto_merge: parseProjectPatterns,
};

const REQUIRED_KEYS = ['owners', 'login', 'identity'] as const satisfies readonly ConfigKey[];
const DEFAULT_LANGUAGE: Language = 'zh';
const KEY_PATTERN = /^[a-z_]+$/;
const COMMENT_MARK = '#';

type Draft = { -readonly [K in ConfigKey]?: ConfigValues[K] };

export function parseConfig(text: string): ConfigParseResult {
  const draft: Draft = {};
  const issues: ConfigIssue[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    const issue = applyLine(draft, line, index + 1);
    if (issue !== undefined) {
      issues.push(issue);
    }
  }
  return issues.length > 0 ? { ok: false, issues } : buildConfig(draft);
}

/** 同一个键出现多次时后写的生效 */
function applyLine(draft: Draft, line: string, lineNumber: number): ConfigIssue | undefined {
  const trimmed = line.trim();
  if (trimmed === '' || trimmed.startsWith(COMMENT_MARK)) {
    return undefined;
  }
  const separator = trimmed.indexOf('=');
  const key = trimmed.slice(0, Math.max(separator, 0)).trimEnd();
  if (separator === -1 || !KEY_PATTERN.test(key)) {
    return { code: 'malformedLine', line: lineNumber, text: line };
  }
  if (!isConfigKey(key)) {
    return { code: 'unknownKey', line: lineNumber, key };
  }
  const value = trimmed.slice(separator + 1).trimStart();
  return writeValue(draft, key, value) === undefined
    ? { code: 'invalidValue', line: lineNumber, key, value }
    : undefined;
}

/** 解析成功则写进 draft 并返回解析值，不合格返回 undefined、不写 */
function writeValue<K extends ConfigKey>(
  draft: Draft,
  key: K,
  raw: string,
): ConfigValues[K] | undefined {
  const parsed = PARSERS[key](raw);
  if (parsed !== undefined) {
    draft[key] = parsed;
  }
  return parsed;
}

function isConfigKey(key: string): key is ConfigKey {
  return Object.hasOwn(PARSERS, key);
}

function buildConfig(draft: Draft): ConfigParseResult {
  const { owners, login, identity } = draft;
  if (owners === undefined || login === undefined || identity === undefined) {
    return {
      ok: false,
      issues: [
        { code: 'missingRequired', keys: REQUIRED_KEYS.filter((key) => draft[key] === undefined) },
      ],
    };
  }
  const canaries = draft.canary ?? [];
  const passHosts = draft.pass_hosts;
  const issues = [
    ...checkLoginIsOwner(login, owners),
    ...checkPassHosts(passHosts ?? []),
    ...checkCanaries(canaries, owners),
    ...checkProjectHosts(draft),
  ];
  if (issues.length > 0) {
    return { ok: false, issues };
  }
  return {
    ok: true,
    config: {
      owners,
      login,
      identity,
      language: draft.lang ?? DEFAULT_LANGUAGE,
      scanRoot: draft.scan_root,
      refuseRemoteHosts: draft.refuse_remote_hosts ?? [],
      passHosts,
      canaries,
      gitlabHosts: draft.gitlab_hosts ?? [],
      denyTags: draft.deny_tags ?? [],
      allowAutoMerge: draft.allow_auto_merge ?? [],
      ...(draft.source === undefined ? {} : { source: draft.source }),
    },
  };
}

/** 空值合法：问过、不放行任何主机；主机名不分大小写，统一存小写 */
function parsePassHosts(raw: string): readonly string[] | undefined {
  const patterns = splitWords(raw.toLowerCase());
  return patterns.every((pattern) => checkHostPattern(pattern) !== 'malformed')
    ? patterns
    : undefined;
}

/** 空值合法；每一项都要过 isValid */
function parseWordList(
  raw: string,
  isValid: (word: string) => boolean,
): readonly string[] | undefined {
  const words = splitWords(raw);
  return words.every((word) => isValid(word)) ? words : undefined;
}

function parseProjectPatterns(raw: string): readonly string[] | undefined {
  return parseWordList(raw.toLowerCase(), (word) => parseProjectPattern(word) !== undefined);
}

/** deny_tags、allow_auto_merge 的主机必须在 gitlab_hosts 里：写错主机会让规则悄悄不生效 */
function checkProjectHosts(draft: Draft): ConfigIssue[] {
  const hosts = draft.gitlab_hosts ?? [];
  const keys = ['deny_tags', 'allow_auto_merge'] as const;
  return keys.flatMap((key) =>
    (draft[key] ?? [])
      .filter((pattern) => !hosts.includes(pattern.slice(0, pattern.indexOf('/'))))
      .map((pattern) => ({ code: 'gitlabHostUnknown' as const, key, pattern })),
  );
}

function parseCanaries(raw: string): readonly GithubRepository[] | undefined {
  const canaries = splitWords(raw).map((reference) => parseGithubRepository(reference));
  return canaries.length > 0 && canaries.every((canary) => canary !== undefined)
    ? canaries
    : undefined;
}

function checkLoginIsOwner(login: string, owners: readonly string[]): ConfigIssue[] {
  return owners.some((owner) => isSameOwner(owner, login))
    ? []
    : [{ code: 'loginNotOwner', login }];
}

function checkPassHosts(passHosts: readonly string[]): ConfigIssue[] {
  return passHosts
    .filter((pattern) => checkHostPattern(pattern) === 'matchesGithub')
    .map((pattern) => ({ code: 'passHostMatchesGithub', pattern }));
}

function checkCanaries(
  canaries: readonly GithubRepository[],
  owners: readonly string[],
): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const seen = new Set<string>();
  for (const canary of canaries) {
    const owner = canary.owner.toLowerCase();
    if (owners.every((listed) => !isSameOwner(listed, owner))) {
      issues.push({ code: 'canaryOwnerNotListed', canary: `${canary.owner}/${canary.name}` });
    } else if (seen.has(owner)) {
      issues.push({ code: 'duplicateCanaryOwner', owner: canary.owner });
    }
    seen.add(owner);
  }
  return issues;
}

function splitWords(value: string): string[] {
  return value.split(' ').filter((word) => word !== '');
}

const SOURCE_LINE = /^[ \t]*source[ \t]*=.*$/m;

/** 配置文本里的 source 改成（或补上）给定 checkout；已是同值返回 undefined（不用写） */
export function withSourceLine(text: string, source: string): string | undefined {
  const line = `source = ${source}`;
  const current = SOURCE_LINE.exec(text)?.[0];
  if (current?.trim() === line) {
    return undefined;
  }
  if (current !== undefined) {
    return text.replace(SOURCE_LINE, () => line);
  }
  const head = text === '' || text.endsWith('\n') ? text : `${text}\n`;
  return `${head}${line}\n`;
}
