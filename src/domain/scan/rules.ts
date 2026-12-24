// 扫描规则：密钥格式（所有目的地都查）与关键字（私有仓豁免）。每条规则只回答「这一行命中了什么」。
import { asciiLower, asciiTrim } from './byte-text.ts';

export interface Rule {
  /** secret:<名> 或 kw:<小写关键字>，allow 的规则通配按它匹配 */
  readonly id: string;
  /** 命中返回命中的原文，否则 undefined */
  findMatch(line: string): string | undefined;
}

const SECRET_PATTERNS = {
  // PGP 的私钥头比其他格式多一个 BLOCK
  'secret:private-key': /-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----/,
  'secret:anthropic': /sk-ant-[\w-]{20,}/,
  // 带前缀的新格式正文是 base64url（含 _ 与 -）；无前缀的旧格式只有字母数字
  'secret:openai': /sk-(?:(?:proj|svcacct|admin)-[\w-]{32,}|[A-Za-z0-9]{32,})/,
  'secret:github': /gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{60,}/,
  // glpat 个人令牌、gldt 部署令牌、glrt runner 令牌；glptt 流水线触发令牌的正文是 40 位十六进制
  'secret:gitlab': /gl(?:pat|dt|rt)-[\w-]{20,}|glptt-[0-9a-f]{40}/,
  // AKIA 长期 key；ASIA 是 STS 临时凭据，前后加词边界，不拦以 ASIA 开头的更长大写词
  'secret:aws': /AKIA[0-9A-Z]{16}|\bASIA[0-9A-Z]{16}\b/,
  // xox? 各类令牌、xapp 应用级令牌、webhook 地址（拿到地址就能往频道发消息）。
  // 地址不设长度上限：workflows 与 triggers 的路径比 services 长，截断会让 maskSecrets 漏出尾部
  'secret:slack':
    /xox[abprs]-[A-Za-z0-9-]{10,}|xapp-\d-[A-Za-z0-9]+-\d+-[A-Za-z0-9]+|hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9+/]{43,}/,
  // AIza API key；ya29. OAuth access token（服务账号签发的是 ya29.c.<正文>，尾部可能用 . 补齐，所以字符集含 .）
  'secret:google': /AIza[\w-]{35}|ya29\.[\w.-]{30,}/,
  'secret:npm': /\bnpm_[A-Za-z0-9]{36}\b/,
  // 前缀后的 AgEIcHlwaS5vcmc 是 macaroon 头的 base64，所有 PyPI 上传令牌都带
  'secret:pypi': /pypi-AgEIcHlwaS5vcmc[\w-]{50,}/,
  'secret:huggingface': /\bhf_[A-Za-z0-9]{34}\b/,
  // 只拦线上密钥（sk_live_ 与受限的 rk_live_）；sk_test_ 常出现在示例代码里，不拦
  'secret:stripe': /\b[sr]k_live_[A-Za-z0-9]{10,}/,
} as const satisfies Record<`secret:${string}`, RegExp>;

class SecretRule implements Rule {
  private readonly pattern: RegExp;
  readonly id: string;

  constructor(id: string, pattern: RegExp) {
    this.id = id;
    this.pattern = pattern;
  }

  findMatch(line: string): string | undefined {
    return this.pattern.exec(line)?.[0];
  }
}

/** 大小写不敏感（只折叠 ASCII）；isWholeWord 时前后不能紧挨 ASCII 字母数字 */
class KeywordRule implements Rule {
  private readonly needle: string;
  private readonly isWholeWord: boolean;
  readonly id: string;

  constructor(keyword: string, isWholeWord: boolean) {
    this.needle = asciiLower(keyword);
    this.id = `kw:${this.needle}`;
    this.isWholeWord = isWholeWord;
  }

  findMatch(line: string): string | undefined {
    const haystack = asciiLower(line);
    for (
      let from = haystack.indexOf(this.needle);
      from !== -1;
      from = haystack.indexOf(this.needle, from + 1)
    ) {
      const end = from + this.needle.length;
      if (!this.isWholeWord || (!isWordCharacter(line[from - 1]) && !isWordCharacter(line[end]))) {
        return line.slice(from, end);
      }
    }
    return undefined;
  }
}

function isWordCharacter(character: string | undefined): boolean {
  return character !== undefined && /[A-Za-z0-9]/.test(character);
}

export const SECRET_RULES: readonly Rule[] = Object.entries(SECRET_PATTERNS).map(
  ([id, pattern]) => new SecretRule(id, pattern),
);

export type KeywordParseResult =
  | { readonly ok: true; readonly rules: readonly Rule[] }
  | { readonly ok: false; readonly emptyWordLine: number };

const WHOLE_WORD_PREFIX = 'word:';

/** 关键字表（已按字节串读入）：一行一个，# 开头为注释；word:<词> 只按整词命中，word: 后为空算格式错误 */
export function parseKeywords(text: string): KeywordParseResult {
  const rules: Rule[] = [];
  for (const [index, rawLine] of text.split('\n').entries()) {
    const line = asciiTrim(rawLine);
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    if (!line.startsWith(WHOLE_WORD_PREFIX)) {
      rules.push(new KeywordRule(line, false));
      continue;
    }
    const word = line.slice(WHOLE_WORD_PREFIX.length);
    if (word === '') {
      return { ok: false, emptyWordLine: index + 1 };
    }
    rules.push(new KeywordRule(word, true));
  }
  return { ok: true, rules };
}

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

/** 输出前遮住所有密钥格式：文件名、ref 名、命中原文里都可能带 */
export function maskSecrets(text: string): string {
  let masked = text;
  for (const pattern of Object.values(SECRET_PATTERNS)) {
    masked = masked.replaceAll(
      new RegExp(pattern.source, 'g'),
      (found) => `${found.slice(0, 6)}***`,
    );
  }
  return masked;
}
