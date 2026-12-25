// 密钥规则的正例与反例。样例在运行时拼出，文件里不放成形的密钥（否则这个文件自己就推不上去）。
import assert from 'node:assert/strict';
import test from 'node:test';

import { maskSecrets, SECRET_RULES } from './rules.ts';

function findMatch(ruleId: string, line: string): string | undefined {
  const rule = SECRET_RULES.find((candidate) => candidate.id === ruleId);
  if (rule === undefined) {
    assert.fail(`规则表里没有 ${ruleId}`);
  }
  return rule.findMatch(line);
}

function repeatTo(unit: string, length: number): string {
  return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
}

const mixed = (length: number): string => repeatTo('Ab3dE6gH9j', length);
const upper = (length: number): string => repeatTo('AB3DE6GH9J', length);
const hex = (length: number): string => repeatTo('0a1b2c3d4e', length);
const digits = (length: number): string => repeatTo('1234567890', length);
/** 每 4 个字符就有一个 _ 或 -：base64url 正文 */
const base64url = (length: number): string => repeatTo('Ab3_dE6-', length);
const join = (...parts: readonly string[]): string => parts.join('');
const keyHeader = (kind: string): string => join('-----BEGIN ', kind, '-----');
const PYPI_PREFIX = join('py', 'pi-', 'AgEIcHlwaS5vcmc');
const WORKFLOW_WEBHOOK = join(
  'hooks.slack',
  '.com/workflows/T',
  upper(10),
  '/A',
  upper(10),
  '/',
  digits(18),
  '/',
  mixed(24),
);

interface Sample {
  readonly name: string;
  readonly ruleId: string;
  readonly value: string;
}

const HITS: readonly Sample[] = [
  { name: 'RSA 私钥头', ruleId: 'secret:private-key', value: keyHeader('RSA PRIVATE KEY') },
  { name: 'EC 私钥头', ruleId: 'secret:private-key', value: keyHeader('EC PRIVATE KEY') },
  { name: 'OpenSSH 私钥头', ruleId: 'secret:private-key', value: keyHeader('OPENSSH PRIVATE KEY') },
  { name: 'PKCS8 私钥头', ruleId: 'secret:private-key', value: keyHeader('PRIVATE KEY') },
  { name: 'PGP 私钥头', ruleId: 'secret:private-key', value: keyHeader('PGP PRIVATE KEY BLOCK') },
  { name: 'AWS 长期 key', ruleId: 'secret:aws', value: join('AK', 'IA', upper(16)) },
  { name: 'AWS 临时 key', ruleId: 'secret:aws', value: join('AS', 'IA', upper(16)) },
  { name: 'GitHub 个人令牌', ruleId: 'secret:github', value: join('gh', 'p_', mixed(36)) },
  { name: 'GitHub OAuth 令牌', ruleId: 'secret:github', value: join('gh', 'o_', mixed(36)) },
  { name: 'GitHub App 令牌', ruleId: 'secret:github', value: join('gh', 's_', mixed(36)) },
  {
    name: 'GitHub fine-grained 令牌',
    ruleId: 'secret:github',
    value: join('github', '_pat_', mixed(82)),
  },
  { name: 'GitLab 个人令牌', ruleId: 'secret:gitlab', value: join('gl', 'pat-', mixed(20)) },
  { name: 'GitLab 部署令牌', ruleId: 'secret:gitlab', value: join('gl', 'dt-', mixed(20)) },
  { name: 'GitLab runner 令牌', ruleId: 'secret:gitlab', value: join('gl', 'rt-', mixed(20)) },
  { name: 'GitLab 流水线触发令牌', ruleId: 'secret:gitlab', value: join('gl', 'ptt-', hex(40)) },
  {
    name: 'Slack bot 令牌',
    ruleId: 'secret:slack',
    value: join('xo', 'xb-', '1234567890-', mixed(24)),
  },
  {
    name: 'Slack 应用级令牌',
    ruleId: 'secret:slack',
    value: join('xa', 'pp-', '1-', upper(11), '-1234567890123-', hex(64)),
  },
  {
    name: 'Slack webhook 地址',
    ruleId: 'secret:slack',
    value: join('hooks.slack', '.com/services/T', upper(8), '/B', upper(8), '/', mixed(24)),
  },
  {
    name: 'Slack workflow webhook 地址（路径比 services 长）',
    ruleId: 'secret:slack',
    value: WORKFLOW_WEBHOOK,
  },
  { name: 'Google API key', ruleId: 'secret:google', value: join('AI', 'za', mixed(35)) },
  {
    name: 'Google OAuth access token',
    ruleId: 'secret:google',
    value: join('ya', '29.', base64url(60)),
  },
  {
    name: 'Google 服务账号的 access token（ya29.c.，尾部用 . 补齐）',
    ruleId: 'secret:google',
    value: join('ya', '29.', 'c.', base64url(60), '....'),
  },
  {
    name: 'Anthropic API key',
    ruleId: 'secret:anthropic',
    value: join('sk-', 'ant-api03-', base64url(93), 'AA'),
  },
  {
    name: 'Anthropic admin key',
    ruleId: 'secret:anthropic',
    value: join('sk-', 'ant-admin01-', base64url(93), 'AA'),
  },
  { name: 'OpenAI 项目 key', ruleId: 'secret:openai', value: join('sk-', 'proj-', base64url(156)) },
  {
    name: 'OpenAI 服务账号 key',
    ruleId: 'secret:openai',
    value: join('sk-', 'svcacct-', base64url(156)),
  },
  {
    name: 'OpenAI admin key',
    ruleId: 'secret:openai',
    value: join('sk-', 'admin-', base64url(156)),
  },
  { name: 'OpenAI 无前缀旧格式', ruleId: 'secret:openai', value: join('s', 'k-', mixed(48)) },
  { name: 'npm 令牌', ruleId: 'secret:npm', value: join('np', 'm_', mixed(36)) },
  { name: 'PyPI 上传令牌', ruleId: 'secret:pypi', value: join(PYPI_PREFIX, base64url(70)) },
  { name: 'Hugging Face 令牌', ruleId: 'secret:huggingface', value: join('h', 'f_', mixed(34)) },
  { name: 'Stripe 线上密钥', ruleId: 'secret:stripe', value: join('sk_', 'live_', mixed(24)) },
  { name: 'Stripe 线上受限密钥', ruleId: 'secret:stripe', value: join('rk_', 'live_', mixed(24)) },
];

const MISSES: readonly Sample[] = [
  {
    name: 'PGP 公钥头',
    ruleId: 'secret:private-key',
    value: keyHeader('PGP PUBLIC KEY BLOCK'),
  },
  {
    name: 'ASIA 开头的更长大写词',
    ruleId: 'secret:aws',
    value: join('AS', 'IA', 'PACIFICSOUTHEAST1'),
  },
  { name: 'GitLab 部署令牌差一位', ruleId: 'secret:gitlab', value: join('gl', 'dt-', mixed(19)) },
  { name: 'GitLab 触发令牌差一位', ruleId: 'secret:gitlab', value: join('gl', 'ptt-', hex(39)) },
  { name: 'xapp 开头的普通标识符', ruleId: 'secret:slack', value: 'xapp-config-loader' },
  {
    name: 'Slack webhook 地址差一位',
    ruleId: 'secret:slack',
    value: join('hooks.slack', '.com/services/', mixed(42)),
  },
  { name: 'ya29. 后正文差一位', ruleId: 'secret:google', value: join('ya', '29.', mixed(29)) },
  { name: 'npm 环境变量名', ruleId: 'secret:npm', value: 'npm_config_registry' },
  { name: 'npm 令牌差一位', ruleId: 'secret:npm', value: join('np', 'm_', mixed(35)) },
  { name: 'npm_ 后更长的串', ruleId: 'secret:npm', value: join('np', 'm_', mixed(37)) },
  { name: 'PyPI 令牌正文差一位', ruleId: 'secret:pypi', value: join(PYPI_PREFIX, mixed(49)) },
  { name: 'huggingface_hub 的函数名', ruleId: 'secret:huggingface', value: 'hf_hub_download' },
  {
    name: 'Hugging Face 令牌差一位',
    ruleId: 'secret:huggingface',
    value: join('h', 'f_', mixed(33)),
  },
  { name: 'Stripe 测试密钥', ruleId: 'secret:stripe', value: join('sk_', 'test_', mixed(24)) },
  { name: 'Stripe 线上密钥差一位', ruleId: 'secret:stripe', value: join('sk_', 'live_', mixed(9)) },
  {
    name: 'OpenAI 新格式差一位',
    ruleId: 'secret:openai',
    value: join('sk-', 'proj-', base64url(31)),
  },
  {
    name: 'sk- 开头的 CSS 类名',
    ruleId: 'secret:openai',
    value: 'class="sk-header sk-footer sk-nav-item"',
  },
];

for (const sample of HITS) {
  void test(`${sample.ruleId} 命中：${sample.name}`, () => {
    assert.equal(findMatch(sample.ruleId, `value = "${sample.value}"`), sample.value);
  });
}

for (const sample of MISSES) {
  void test(`${sample.ruleId} 不命中：${sample.name}`, () => {
    assert.equal(findMatch(sample.ruleId, `value = "${sample.value}"`), undefined);
  });
}

void test('每条密钥规则至少有一个正例', () => {
  const covered = new Set(HITS.map((sample) => sample.ruleId));
  assert.deepEqual(
    SECRET_RULES.map((rule) => rule.id).filter((id) => !covered.has(id)),
    [],
  );
});

void test('maskSecrets 把密钥换成占位符，前后文字不动', () => {
  const secret = join('sk-', 'svcacct-', base64url(156));
  assert.equal(maskSecrets(`token ${secret} end`), 'token mock_openai_masked end');
  assert.equal(maskSecrets(`url https://${WORKFLOW_WEBHOOK} end`), 'url mock_slack_masked end');
});
