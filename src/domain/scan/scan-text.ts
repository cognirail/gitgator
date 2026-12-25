// 扫一段文本：目的地旧版本里原样已有的行不报（已在目的地上，拦了也收不回）；allow 放过的规则不报。
import { findSecrets, placeholderFor } from '../gator-rules/index.ts';
import { maskSecrets, type Rule } from './rules.ts';

export interface Hit {
  /** 人读的位置：路径 (短 oid)、commit 短 oid、ref 名等 */
  readonly location: string;
  readonly line: number;
  readonly ruleId: string;
  /** 关键字是命中的原文；密钥是占位符，原文不出这一层 */
  readonly match: string;
}

export interface TextScan {
  readonly location: string;
  /** 字节串（见 byte-text.ts） */
  readonly text: string;
  readonly rules: readonly Rule[];
  readonly oldLines?: ReadonlySet<string> | undefined;
  readonly allowedRules?: readonly RegExp[] | undefined;
}

interface Line {
  readonly number: number;
  readonly text: string;
}

/** 一批最多这么多字符（单独一行更长时自成一批）：findSecrets 的时间上限按批算，大文件不会因为大而超时 */
const BATCH_LENGTH = 1024 * 1024;

function* toBatches(lines: readonly Line[]): Generator<readonly Line[]> {
  let batch: Line[] = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.text.length > BATCH_LENGTH && batch.length > 0) {
      yield batch;
      batch = [];
      length = 0;
    }
    batch.push(line);
    length += line.text.length + 1;
  }
  yield batch;
}

/** 行号 → 这一行命中的密钥规则。没查完就抛错，由网关按拒推处理 */
function findSecretLines(lines: readonly Line[], location: string): Map<number, Set<string>> {
  const found = new Map<number, Set<string>>();
  for (const batch of toBatches(lines)) {
    const { complete, findings } = findSecrets(batch.map((line) => line.text).join('\n'));
    if (!complete) {
      throw new Error(`${maskSecrets(location)}: the secret scan did not finish in time`);
    }
    let index = 0;
    let lineEnd = batch[0]?.text.length ?? 0;
    // findings 按位置排好，行号只往前走
    for (const { ruleId, start } of findings) {
      while (start > lineEnd) {
        index++;
        lineEnd += 1 + (batch[index]?.text.length ?? 0);
      }
      const number = batch[index]?.number ?? 0;
      found.set(number, (found.get(number) ?? new Set()).add(ruleId));
    }
  }
  return found;
}

export function scanText(scan: TextScan): Hit[] {
  const isAllowed = (ruleId: string): boolean =>
    (scan.allowedRules ?? []).some((allowed) => allowed.test(ruleId));
  const rules = scan.rules.filter((rule) => !isAllowed(rule.id));
  const lines = scan.text
    .split('\n')
    .map((text, index) => ({ number: index + 1, text }))
    .filter((line) => scan.oldLines?.has(line.text) !== true);
  const secretLines = findSecretLines(lines, scan.location);
  return lines.flatMap(({ number, text }) => {
    const matches = new Map<string, string>();
    for (const rule of rules) {
      const match = rule.findMatch(text);
      if (match !== undefined) {
        matches.set(rule.id, rule.id.startsWith('kw:') ? match : placeholderFor(rule.id));
      }
    }
    const secretIds = secretLines.get(number) ?? [];
    for (const ruleId of secretIds) {
      if (!isAllowed(ruleId)) {
        matches.set(ruleId, placeholderFor(ruleId));
      }
    }
    return [...matches].map(([ruleId, match]) => ({
      location: scan.location,
      line: number,
      ruleId,
      match,
    }));
  });
}
