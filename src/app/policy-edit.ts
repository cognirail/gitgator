// 一步改规则的纯判据：allow / keywords / pass_hosts 的追加、去重与校验，以及「你的配置 vs 已装 policy」逐条是否生效。
// 写文件、导出暂存、activate 由 CLI 编排；这里只算文本（同旧版 bash 实现 cmd_allow 的格式与校验）。
import { parseConfig, type ConfigIssue } from '../domain/config.ts';
import { checkHostPattern } from '../domain/host-pattern.ts';
import { checkKeywords, isCommitSha } from '../domain/release.ts';

export type RuleEditIssue =
  | { readonly code: 'allowRepositoryInvalid'; readonly value: string }
  | { readonly code: 'allowPathInvalid'; readonly value: string }
  | { readonly code: 'allowRuleInvalid'; readonly value: string }
  | { readonly code: 'noteInvalid' }
  | { readonly code: 'keywordInvalid'; readonly value: string }
  | { readonly code: 'passHostInvalid'; readonly value: string }
  | { readonly code: 'passHostMatchesGithub'; readonly value: string }
  | { readonly code: 'configInvalid'; readonly issues: readonly ConfigIssue[] };

export type RuleEdit =
  | {
      readonly ok: true;
      readonly text: string;
      readonly entry: string;
      readonly isDuplicate: boolean;
    }
  | { readonly ok: false; readonly issue: RuleEditIssue };

export interface RuleStatus {
  readonly entry: string;
  readonly isActive: boolean;
}

const ALLOW_REPOSITORY = /^github\.com\/[\w.-]+\/[\w.-]+$/;
const ALLOW_PATH = /^[^\s#]+$/;
const ALLOW_RULE = /^(?:kw|secret):\S+$/;
const PASS_HOSTS_LINE = /^\s*pass_hosts\s*=/;

function contentLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/** 原文末尾补换行再追加（同旧版：文件非空且不以换行结尾先补一个） */
function appendLines(text: string, lines: readonly string[]): string {
  const base = text === '' || text.endsWith('\n') ? text : `${text}\n`;
  return [base, ...lines.map((line) => `${line}\n`)].join('');
}

/** 规范化：仓名不分大小写（扫描器同样按小写比），三列以外的行不算 */
function allowKey(line: string): string | undefined {
  const fields = line.split(/\s+/);
  const [repository, path, rule] = fields;
  return repository !== undefined && path !== undefined && rule !== undefined && fields.length === 3
    ? `${repository.toLowerCase()} ${path} ${rule}`
    : undefined;
}

function allowKeys(text: string): Set<string | undefined> {
  return new Set(contentLines(text).map((line) => allowKey(line)));
}

export function addAllow(
  text: string,
  request: {
    readonly repository: string;
    readonly path: string;
    readonly rule: string;
    readonly note: string | undefined;
    readonly date: string;
  },
): RuleEdit {
  const { repository, path, rule, note, date } = request;
  if (!ALLOW_REPOSITORY.test(repository)) {
    return { ok: false, issue: { code: 'allowRepositoryInvalid', value: repository } };
  }
  if (!ALLOW_PATH.test(path)) {
    return { ok: false, issue: { code: 'allowPathInvalid', value: path } };
  }
  if (!ALLOW_RULE.test(rule)) {
    return { ok: false, issue: { code: 'allowRuleInvalid', value: rule } };
  }
  if (note?.includes('\n') === true) {
    return { ok: false, issue: { code: 'noteInvalid' } };
  }
  const entry = `${repository} ${path} ${rule}`;
  if (allowKeys(text).has(allowKey(entry))) {
    return { ok: true, text, entry, isDuplicate: true };
  }
  const lines = note === undefined ? [entry] : [`# ${date} ${note}`, entry];
  return { ok: true, text: appendLines(text, lines), entry, isDuplicate: false };
}

export function allowStatus(userText: string, installedText: string): readonly RuleStatus[] {
  const installed = allowKeys(installedText);
  return contentLines(userText)
    .filter((line) => allowKey(line) !== undefined)
    .map((entry) => ({ entry, isActive: installed.has(allowKey(entry)) }));
}

/** 一行一个关键字（word:<词> 为整词）；追加后整份过一遍推送时的同一判据 */
export function addKeyword(text: string, keyword: string): RuleEdit {
  const entry = keyword.trim();
  if (entry === '' || entry.startsWith('#') || /[\n\r]/.test(keyword)) {
    return { ok: false, issue: { code: 'keywordInvalid', value: keyword } };
  }
  if (contentLines(text).includes(entry)) {
    return { ok: true, text, entry, isDuplicate: true };
  }
  const next = appendLines(text, [entry]);
  return checkKeywords(new TextEncoder().encode(next)) === undefined
    ? { ok: true, text: next, entry, isDuplicate: false }
    : { ok: false, issue: { code: 'keywordInvalid', value: keyword } };
}

export function keywordStatus(userText: string, installedText: string): readonly RuleStatus[] {
  const installed = new Set(contentLines(installedText));
  return contentLines(userText).map((entry) => ({ entry, isActive: installed.has(entry) }));
}

/** 改 config 里的 pass_hosts（并集，保持原顺序），改完整份重新解析：与 install 问答同一判据 */
export function addPassHost(configText: string, host: string): RuleEdit {
  const entry = host.trim().toLowerCase();
  const shape = checkHostPattern(entry);
  if (shape === 'malformed') {
    return { ok: false, issue: { code: 'passHostInvalid', value: host } };
  }
  if (shape === 'matchesGithub') {
    return { ok: false, issue: { code: 'passHostMatchesGithub', value: host } };
  }
  const parsed = parseConfig(configText);
  if (!parsed.ok) {
    return { ok: false, issue: { code: 'configInvalid', issues: parsed.issues } };
  }
  const current = parsed.config.passHosts ?? [];
  if (current.includes(entry)) {
    return { ok: true, text: configText, entry, isDuplicate: true };
  }
  const kept = configText.split('\n').filter((line) => !PASS_HOSTS_LINE.test(line));
  while (kept.at(-1) === '') {
    kept.pop();
  }
  const next = [...kept, `pass_hosts = ${[...current, entry].join(' ')}`, ''].join('\n');
  const reparsed = parseConfig(next);
  return reparsed.ok
    ? { ok: true, text: next, entry, isDuplicate: false }
    : { ok: false, issue: { code: 'configInvalid', issues: reparsed.issues } };
}

export function passHostStatus(
  hosts: readonly string[],
  installedText: string,
): readonly RuleStatus[] {
  const installed = new Set(contentLines(installedText));
  return hosts.map((entry) => ({ entry, isActive: installed.has(entry) }));
}

/** <state>/release 的内容：activate 记下的已装提交；格式不对当没有 */
export function parseInstalledCommit(text: string): string | undefined {
  const commit = text.trim();
  return isCommitSha(commit) ? commit : undefined;
}
