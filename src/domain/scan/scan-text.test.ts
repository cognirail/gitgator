// scanText 把两种查法合在一起：自有规则按行查，betterleaks 规则成批查。样例在运行时拼出，文件里不放成形的密钥。
import assert from 'node:assert/strict';
import test from 'node:test';

import { SECRET_RULES } from './rules.ts';
import { scanText, type TextScan } from './scan-text.ts';

const AWS = ['AK', 'IA', 'Q'.repeat(16)].join('');
const GITHUB = ['gh', 'p_', 'Ab3dE6gH9j'.repeat(4).slice(0, 36)].join('');
/** 只有 betterleaks 规则认识的格式 */
const DIGITALOCEAN = ['do', 'p_v1_', '3f9a1c7e5b2d8064'.repeat(4)].join('');
const KEY_HEAD = ['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' ');

function scan(text: string, options: Partial<TextScan> = {}): string[] {
  return scanText({ location: 'a.txt', text, rules: SECRET_RULES, ...options }).map(
    (hit) => `${hit.line} ${hit.ruleId} ${hit.match}`,
  );
}

const DIGITALOCEAN_HIT = 'secret:digitalocean-pat mock_digitalocean_pat_masked';

void test('betterleaks 规则的命中带对行号，原文不出现', () => {
  assert.deepEqual(scan(`clean\n\n${DIGITALOCEAN}\ntail\n${AWS}`), [
    `3 ${DIGITALOCEAN_HIT}`,
    '5 secret:aws mock_aws_masked',
  ]);
});

void test('旧版本已有的行不报，行号仍按新文件数', () => {
  const oldLines = new Set([DIGITALOCEAN, 'old']);
  assert.deepEqual(scan(`old\n${DIGITALOCEAN}\nnew ${DIGITALOCEAN}`, { oldLines }), [
    `3 ${DIGITALOCEAN_HIT}`,
  ]);
});

void test('allow 放过一条规则，同一行的另一条照报', () => {
  assert.deepEqual(scan(`${AWS} ${GITHUB} ${DIGITALOCEAN}`, { allowedRules: [/^secret:aws$/] }), [
    '1 secret:github mock_github_masked',
    `1 ${DIGITALOCEAN_HIT}`,
  ]);
  assert.deepEqual(scan(DIGITALOCEAN, { allowedRules: [/^secret:.*$/] }), []);
});

void test('私钥块里的第二个开头也报：第一个开头是旧内容时不能漏', () => {
  const second = `${KEY_HEAD} `;
  assert.deepEqual(scan(`${KEY_HEAD}\nbody\n${second}`), [
    '1 secret:private-key mock_private_key_masked',
    '3 secret:private-key mock_private_key_masked',
  ]);
  assert.deepEqual(scan(`${KEY_HEAD}\nbody\n${second}`, { oldLines: new Set([KEY_HEAD]) }), [
    '3 secret:private-key mock_private_key_masked',
  ]);
});

void test('大文件分批查：每批里的命中都对得上行号', () => {
  const lines = Array.from({ length: 40_000 }, () => 'plain text '.repeat(6));
  const at = [0, 15_886, 15_887, 15_888, 31_000, 39_999];
  for (const index of at) {
    lines[index] = DIGITALOCEAN;
  }
  assert.deepEqual(
    scan(lines.join('\n')),
    at.map((index) => `${index + 1} ${DIGITALOCEAN_HIT}`),
  );
});
