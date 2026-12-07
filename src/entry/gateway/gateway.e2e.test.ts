// 端到端：真 git push → serve 入口 → 缓存仓 receive-pack → pre-receive 启动器 → 转推到本地 file:// 上游。
// 安装目录是临时拷贝（src + conf + policy + 启动器），不经 sudo、不校验执行链（conf 里关掉）。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { startFakeGithubApi } from '../../testing/fake-github-api.ts';
import { GIT, GitFixture } from '../../testing/git-fixture.ts';
import { installGateway, type InstalledGateway } from '../../testing/installed-gateway.ts';

const fixtures: GitFixture[] = [];
const api = await startFakeGithubApi();

after(() => {
  api.close();
  for (const fixture of fixtures) {
    fixture.remove();
  }
});

interface Gateway extends InstalledGateway {
  readonly wrapper: string;
}

function install(): Gateway {
  const fixture = new GitFixture();
  fixtures.push(fixture);
  const installed = installGateway(fixture, { apiBase: api.base });
  // 推送方经 sudo 调 serve；这里用包装脚本代替，git push 追加的路径参数丢掉
  const wrapper = path.join(installed.library, '..', 'serve-wrapper');
  const serve = path.join(installed.library, 'src', 'entry', 'gateway', 'serve.ts');
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec env -i '${process.execPath}' '${serve}' receive github.com/Halo/demo\n`,
  );
  chmodSync(wrapper, 0o755);
  return { ...installed, wrapper };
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

void test('网关启动器在 node 启动前清空环境：调用方的 NODE_OPTIONS 不生效', () => {
  const gateway = install();
  const marker = path.join(gateway.fixture.root, 'sentinel-ran');
  const sentinel = path.join(gateway.fixture.root, 'sentinel.cjs');
  writeFileSync(sentinel, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '');\n`);
  const env = { ...gateway.fixture.env, NODE_OPTIONS: `--require ${sentinel}` };
  // 对照：同样的变量交给不经 env -i 的 node，哨兵确实会跑
  spawnSync(process.execPath, ['-e', ''], { env });
  assert.equal(existsSync(marker), true);
  rmSync(marker);
  spawnSync(path.join(gateway.library, 'gitgator-serve'), ['check'], { env });
  assert.equal(existsSync(marker), false);
});
