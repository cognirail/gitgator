// OpenAI 密钥规则：带前缀的新格式（正文含 _ 与 -）与无前缀的旧格式都要命中。样例在运行时拼出，文件里不放成形的密钥。
import assert from 'node:assert/strict';
import test from 'node:test';

import { maskSecrets, SECRET_RULES } from './rules.ts';

const OPENAI = SECRET_RULES.find((rule) => rule.id === 'secret:openai');

/** 正文每 4 个字符就有一个 _ 或 -：旧规则要求连续 32 个字母数字，命不中 */
function body(length: number): string {
  return 'Ab3_dE6-'.repeat(Math.ceil(length / 8)).slice(0, length);
}

function key(prefix: string, length: number): string {
  return ['sk', prefix, body(length)].join('-');
}

for (const prefix of ['proj', 'svcacct', 'admin']) {
  void test(`secret:openai 命中 sk-${prefix}- 新格式，正文含 _ 与 -`, () => {
    const secret = key(prefix, 156);
    assert.equal(OPENAI?.findMatch(`OPENAI_API_KEY="${secret}"`), secret);
  });
}

void test('secret:openai 命中无前缀的旧格式（纯字母数字）', () => {
  const secret = `sk-${'Ab3dE6gH'.repeat(6)}`;
  assert.equal(OPENAI?.findMatch(`key: ${secret}`), secret);
});

void test('secret:openai 不命中短串与普通连字符标识符', () => {
  assert.equal(OPENAI?.findMatch(key('proj', 31)), undefined);
  assert.equal(OPENAI?.findMatch('class="sk-header sk-footer sk-nav-item"'), undefined);
});

void test('maskSecrets 遮住新格式的 OpenAI 密钥，只留前 6 个字符', () => {
  assert.equal(maskSecrets(`token ${key('svcacct', 156)} end`), 'token sk-svc*** end');
});
