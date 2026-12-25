// 扫描规则：密钥格式（所有目的地都查）与关键字（私有仓豁免）。每条规则只回答「这一行命中了什么」。
// 检测本身在 ../gator-rules/（gator-rules 仓的副本，不在这里改）；这里只管选哪些规则、怎么打码。
import { HIDDEN_RULE_ID, OWN_PATTERNS, placeholderFor, redact } from '../gator-rules/index.ts';

export interface Rule {
  /** secret:<名> 或 kw:<小写关键字>，allow 的规则通配按它匹配 */
  readonly id: string;
  /** 命中返回命中的原文，否则 undefined */
  findMatch(line: string): string | undefined;
}

/**
 * 自有规则在 findSecrets 之外按行再查一遍：findSecrets 把重叠的命中合成一个，
 * 私钥块里的第二个开头也并进第一个；只靠它，allow 放过其中一条或第一行是旧内容时会漏拦。
 */
export const SECRET_RULES: readonly Rule[] = Object.entries(OWN_PATTERNS).map(([id, pattern]) => ({
  id,
  findMatch: (line: string) => pattern.exec(line)?.[0],
}));

/** 私有仓只查密钥格式；关键字与密钥同 id 时后者优先（不会被关键字顶替） */
export function selectRules(keywordRules: readonly Rule[], isPrivate: boolean): readonly Rule[] {
  const byId = new Map<string, Rule>();
  for (const rule of [...(isPrivate ? [] : keywordRules), ...SECRET_RULES]) {
    byId.set(rule.id, rule);
  }
  return byId
    .values()
    .toArray()
    .toSorted((left, right) => (left.id < right.id ? -1 : Number(left.id > right.id)));
}

/** 输出前遮住所有密钥格式：文件名、ref 名、上游的输出里都可能带。没查完就整段不给 */
export function maskSecrets(text: string): string {
  const result = redact(text);
  return result.complete ? result.text : placeholderFor(HIDDEN_RULE_ID);
}
