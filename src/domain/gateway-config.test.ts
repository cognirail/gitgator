import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatGatewayConfig, parseGatewayConfig, type GatewayConfig } from './gateway-config.ts';

const CONFIG: GatewayConfig = {
  library: '/usr/local/libexec/gitgator',
  home: '/Users/gitgator',
  git: '/Library/Developer/CommandLineTools/usr/bin/git',
  path: '/Library/Developer/CommandLineTools/usr/bin:/usr/bin:/bin',
  upstreamBase: 'https://github.com/',
  apiBase: 'https://api.github.com',
  isChainChecked: true,
  log: '/var/log/gitgator/push.jsonl',
  isServeViaSudo: true,
  security: '/usr/bin/security',
  gitlabUpstreamBase: 'https://',
  gitlabApiBase: 'https://',
};

/** 换掉 conf 文本里的一段字面量（替换值不当模式解释） */
function swap(text: string, from: string, to: string): string {
  return text.split(from).join(to);
}

void test('写出与读回互逆', () => {
  assert.deepEqual(parseGatewayConfig(formatGatewayConfig(CONFIG)), { ok: true, config: CONFIG });
});

void test('注释与空行跳过；file:// 上游给测试用', () => {
  const upstreamBase = 'file:///tmp/github/';
  const parsed = parseGatewayConfig(
    `# comment\n\n${formatGatewayConfig({ ...CONFIG, upstreamBase })}`,
  );
  assert.ok(parsed.ok);
  assert.equal(parsed.config.upstreamBase, upstreamBase);
});

void test('未知键、缺键、坏值、没有等号都整份不认', () => {
  const base = formatGatewayConfig(CONFIG);
  assert.deepEqual(parseGatewayConfig(`${base}GG_CURL=/usr/bin/curl\n`), {
    ok: false,
    issue: { code: 'unknownKey', key: 'GG_CURL' },
  });
  assert.deepEqual(parseGatewayConfig(base.replace(/GG_LOG=.*\n/, '')), {
    ok: false,
    issue: { code: 'missingKey', key: 'GG_LOG' },
  });
  assert.deepEqual(parseGatewayConfig(base.replace('GG_GIT=/', 'GG_GIT=')), {
    ok: false,
    issue: { code: 'badValue', key: 'GG_GIT' },
  });
  assert.deepEqual(parseGatewayConfig(base.replace('GG_CHAIN_CHECK=1', 'GG_CHAIN_CHECK=yes')), {
    ok: false,
    issue: { code: 'badValue', key: 'GG_CHAIN_CHECK' },
  });
  assert.deepEqual(parseGatewayConfig(swap(base, 'GG_SUDO=1', 'GG_SUDO=true')), {
    ok: false,
    issue: { code: 'badValue', key: 'GG_SUDO' },
  });
  assert.deepEqual(parseGatewayConfig('GG_HOME\n'), {
    ok: false,
    issue: { code: 'badLine', line: 1 },
  });
});

void test('缺 GitLab 键（旧版写的 conf）整份不认，不补缺省值', () => {
  const base = formatGatewayConfig(CONFIG);
  const withoutUpstream = base.replace(/GG_GITLAB_UPSTREAM_BASE=.*\n/, '');
  const withoutApi = base.replace(/GG_GITLAB_API_BASE=.*(\n|$)/, '');
  assert.deepEqual(parseGatewayConfig(withoutUpstream), {
    ok: false,
    issue: { code: 'missingKey', key: 'GG_GITLAB_UPSTREAM_BASE' },
  });
  assert.deepEqual(parseGatewayConfig(withoutApi), {
    ok: false,
    issue: { code: 'missingKey', key: 'GG_GITLAB_API_BASE' },
  });
  assert.deepEqual(parseGatewayConfig(withoutApi.replace(/GG_GITLAB_UPSTREAM_BASE=.*\n/, '')), {
    ok: false,
    issue: { code: 'missingKey', key: 'GG_GITLAB_UPSTREAM_BASE' },
  });
});

void test('上游只认 github.com 根或本地 file:// 目录，PATH 每段都要是绝对路径', () => {
  const base = formatGatewayConfig(CONFIG);
  for (const upstream of [
    'https://evil.example/',
    'https://github.com.evil/',
    'ssh://github.com/',
  ]) {
    const parsed = parseGatewayConfig(swap(base, 'https://github.com/', upstream));
    assert.deepEqual(
      parsed,
      { ok: false, issue: { code: 'badValue', key: 'GG_UPSTREAM_BASE' } },
      upstream,
    );
  }
  const relative = parseGatewayConfig(base.replace(':/usr/bin:', ':usr/bin:'));
  assert.deepEqual(relative, { ok: false, issue: { code: 'badValue', key: 'GG_PATH' } });
});

void test('API 根只认 api.github.com 或本机回环端口', () => {
  const base = formatGatewayConfig(CONFIG);
  const loopback = ['http', '://127.0.0.1:8080'].join('');
  assert.ok(parseGatewayConfig(swap(base, 'https://api.github.com', loopback)).ok);
  const remote = ['http', '://10.0.0.1:80'].join('');
  for (const api of ['https://api.github.com.evil', 'https://evil.example', remote]) {
    const parsed = parseGatewayConfig(swap(base, 'https://api.github.com', api));
    assert.deepEqual(parsed, { ok: false, issue: { code: 'badValue', key: 'GG_API_BASE' } }, api);
  }
});
