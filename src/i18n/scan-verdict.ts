// 扫描拦截报告的排版（两种语言共用）：摘要、可见性、命中明细至多 40 条、allow 建议至多 5 条。
import type { ScanVerdict, Visibility } from '../domain/gateway-notice.ts';

export interface ScanVerdictWords {
  readonly summary: (repository: string, count: number) => string;
  readonly visibility: Readonly<Record<Visibility, string>>;
  readonly lfsUnreadable: (sha256: string) => string;
  readonly more: (count: number) => string;
  readonly allowHint: string;
  readonly noAllowHint: string;
}

const MAX_HITS = 40;
const MAX_SUGGESTIONS = 5;

export function renderScanVerdict(verdict: ScanVerdict, words: ScanVerdictWords): string {
  const entries = [
    ...verdict.hits.map(
      (hit) => `${hit.location}:${String(hit.line)}  ${hit.ruleId}  ${hit.match}`,
    ),
    ...verdict.unreadableLfs.map(
      (item) => `${item.location}  lfs-unreadable  ${words.lfsUnreadable(item.sha256)}`,
    ),
  ];
  const suggestions = verdict.suggestions;
  return [
    words.summary(verdict.repository, entries.length),
    `  ${words.visibility[verdict.visibility]}`,
    ...entries.slice(0, MAX_HITS).map((entry) => `  ${entry}`),
    ...overflow(entries.length, MAX_HITS, words),
    '',
    `  ${suggestions.length === 0 ? words.noAllowHint : words.allowHint}`,
    ...suggestions
      .slice(0, MAX_SUGGESTIONS)
      .map((suggestion) => `    gitgator allow add ${verdict.repository} ${suggestion}`),
    ...overflow(suggestions.length, MAX_SUGGESTIONS, words),
  ].join('\n');
}

function overflow(count: number, limit: number, words: ScanVerdictWords): string[] {
  return count > limit ? [`  ${words.more(count - limit)}`] : [];
}
