// 端到端：真 git push → serve 入口 → 缓存仓 receive-pack → pre-receive 启动器 → 转推到本地 file:// 上游。
// 安装目录是临时拷贝（src + conf + policy + 启动器），不经 sudo、不校验执行链（conf 里关掉）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { after, test } from 'node:test';

import { formatGatewayConfig, GATEWAY_CONFIG_FILE } from '../../domain/gateway-config.ts';
import { GIT, GitFixture } from '../../testing/git-fixture.ts';

const SOURCE = path.resolve(import.meta.dirname, '..', '..');
const fixtures: GitFixture[] = [];

/** 本机替身 GitHub API：仓公开、不是 fork；不碰真 GitHub */
const api = createServer((request, response) => {
  const isRepository = request.url === '/repos/halo/demo';
  response.writeHead(isRepository ? 200 : 404, { 'content-type': 'application/json' });
  response.end(isRepository ? JSON.stringify({ private: false, fork: false }) : '{}');
});
await new Promise<void>((resolve) => {
  api.listen(0, '127.0.0.1', resolve);
});
const address = api.address();
if (address === null || typeof address !== 'object') {
  throw new Error('fake GitHub API is not listening on a TCP port');
}
const API_BASE = `http://127.0.0.1:${String(address.port)}`;

after(() => {
  api.close();
  for (const fixture of fixtures) {
    fixture.remove();
  }
});

interface Gateway {
  readonly fixture: GitFixture;
  readonly upstream: string;
  readonly log: string;
  readonly wrapper: string;
}

function install(): Gateway {
  const fixture = new GitFixture();
  fixtures.push(fixture);
  const root = realpathSync(fixture.root);
  const library = path.join(root, 'lib');
  cpSync(SOURCE, path.join(library, 'src'), { recursive: true });
  writeFileSync(path.join(library, 'package.json'), '{ "type": "module" }\n');
  const log = path.join(root, 'push.jsonl');
  const config = formatGatewayConfig({
    home: path.join(root, 'home'),
    git: GIT,
    path: '/usr/bin:/bin',
    upstreamBase: `file://${root}/upstream/`,
    apiBase: API_BASE,
    isChainChecked: false,
    log,
  });
  writeFileSync(path.join(library, GATEWAY_CONFIG_FILE), config);
  mkdirSync(path.join(library, 'policy'));
  const policy = {
    owners: 'Halo\n',
    identity: 't <t@example.com>\n',
    keywords: 'projectx\n',
    allow: '',
  };
  for (const [name, text] of Object.entries(policy)) {
    writeFileSync(path.join(library, 'policy', name), text);
  }
  mkdirSync(path.join(library, 'hooks'));
  const hook = path.join(library, 'hooks', 'pre-receive');
  writeFileSync(hook, `#!${process.execPath}\nimport('../src/entry/gateway/pre-receive.ts');\n`);
  chmodSync(hook, 0o755);
  mkdirSync(path.join(root, 'home'));
  // 推送方经 sudo 调 serve；这里用包装脚本代替，git push 追加的路径参数丢掉
  const wrapper = path.join(root, 'serve-wrapper');
  const serve = path.join(library, 'src', 'entry', 'gateway', 'serve.ts');
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec env -i '${process.execPath}' '${serve}' receive github.com/Halo/demo\n`,
  );
  chmodSync(wrapper, 0o755);
  fixture.write('a.txt', 'hello\n');
  fixture.commit('init');
  const upstream = path.join(root, 'upstream', 'halo', 'demo.git');
  fixture.git('clone', '-q', '--bare', fixture.repository, upstream);
  return { fixture, upstream, log, wrapper };
}

/** 异步跑：替身 API 在本进程里，同步 spawn 会卡住它的事件循环 */
function push(gateway: Gateway): Promise<{ status: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const args = ['push', `--receive-pack=${gateway.wrapper}`, gateway.upstream, 'main'];
    const child = spawn(GIT, args, { cwd: gateway.fixture.repository, env: gateway.fixture.env });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (status) => {
      resolve({ status, stderr });
    });
  });
}

function upstreamHead(gateway: Gateway): string {
  return gateway.fixture.git('--git-dir', gateway.upstream, 'rev-parse', 'refs/heads/main');
}

function lastLog(gateway: Gateway): Record<string, unknown> {
  const lines = readFileSync(gateway.log, 'utf8').trim().split('\n');
  const parsed: unknown = JSON.parse(lines.at(-1) ?? '{}');
  assert.ok(typeof parsed === 'object' && parsed !== null);
  return parsed as Record<string, unknown>;
}

void test('干净的提交经网关转推到上游，日志记 allow', async () => {
  const gateway = install();
  gateway.fixture.write('b.txt', 'clean\n');
  const head = gateway.fixture.commit('add b');
  const result = await push(gateway);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(upstreamHead(gateway), head);
  const record = lastLog(gateway);
  assert.equal(record.verdict, 'allow');
  assert.equal(record.forward, 'ok');
  assert.equal(record.repo, 'Halo/demo');
});

void test('命中关键字被拦：上游不动，推送者看到拦截报告，日志只记类别', async () => {
  const gateway = install();
  const before = upstreamHead(gateway);
  gateway.fixture.write('b.txt', 'launch ProjectX\n');
  gateway.fixture.commit('add b');
  const result = await push(gateway);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /拦截/);
  assert.equal(upstreamHead(gateway), before);
  const record = lastLog(gateway);
  assert.equal(record.verdict, 'deny');
  assert.equal(record.stage, 'scan');
  assert.deepEqual(record.hit, [
    'keyword b.txt (' + gateway.fixture.git('rev-parse', 'HEAD:b.txt').slice(0, 8) + '):1',
  ]);
});

void test('提交身份不符被拒，上游不动', async () => {
  const gateway = install();
  const before = upstreamHead(gateway);
  gateway.fixture.write('b.txt', 'clean\n');
  gateway.fixture.commit('add b', 'someone@example.com');
  const result = await push(gateway);
  assert.notEqual(result.status, 0);
  assert.equal(upstreamHead(gateway), before);
  assert.equal(lastLog(gateway).stage, 'identity');
});
