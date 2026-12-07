// 逐行扫一段文本：目的地旧版本里原样已有的行不报（已在目的地上，拦了也收不回）；allow 放过的规则不报。
import type { Rule } from './rules.ts';

export interface Hit {
  /** 人读的位置：路径 (短 oid)、commit 短 oid、ref 名等 */
  readonly location: string;
  readonly line: number;
  readonly ruleId: string;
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

export function scanText(scan: TextScan): Hit[] {
  const hits: Hit[] = [];
  const rules = scan.rules.filter((rule) =>
    (scan.allowedRules ?? []).every((allowed) => !allowed.test(rule.id)),
  );
  for (const [index, line] of scan.text.split('\n').entries()) {
    if (scan.oldLines?.has(line) === true) {
      continue;
    }
    for (const rule of rules) {
      const match = rule.findMatch(line);
      if (match !== undefined) {
        hits.push({ location: scan.location, line: index + 1, ruleId: rule.id, match });
      }
    }
  }
  return hits;
}
