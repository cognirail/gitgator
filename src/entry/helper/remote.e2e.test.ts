// 端到端：真 git push → pushInsteadOf 改写成 gitgator:: → TS remote helper → serve → pre-receive → 本地 file:// 上游。
// conf 里 GG_SUDO=0：helper 直调 serve，不经 sudo。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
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

function install(): InstalledGateway {
  const fixture = new GitFixture();
  fixtures.push(fixture);
  return installGateway(fixture, {
    apiBase: api.base,
    passHosts: 'gitlab.example.com\n',
    refuseRemoteHosts: 'corp.example.net\n',
  });
}

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** 异步跑：替身 API 在本进程里，同步 spawn 会卡住它的事件循环 */
function run(gateway: InstalledGateway, command: string, args: readonly string[]): Promise<Run> {
  const env = {
    ...gateway.fixture.env,
    PATH: `${gateway.library}:${gateway.fixture.env.PATH ?? '/usr/bin:/bin'}`,
  };
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: gateway.fixture.repository, env });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

/** 与 install 写进全局 gitconfig 的改写同形，这里只对这一次推送生效 */
function pushVia(gateway: InstalledGateway, url: string): Promise<Run> {
  return run(gateway, GIT, [
    '-c',
    'url.gitgator::https://.pushInsteadOf=https://',
    'push',
    url,
    'main',
  ]);
}

function upstreamHead(gateway: InstalledGateway): string {
  return gateway.fixture.git('--git-dir', gateway.upstream, 'rev-parse', 'refs/heads/main');
}

void test('推 github.com 的仓经 helper 进网关，扫描通过后转推到上游', async () => {
  const gateway = install();
  gateway.fixture.write('b.txt', 'clean\n');
  const head = gateway.fixture.commit('add b');
  const result = await pushVia(gateway, 'https://github.com/Halo/demo.git');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(upstreamHead(gateway), head);
  const lines = readFileSync(gateway.log, 'utf8').trim().split('\n');
  assert.match(lines.at(-1) ?? '', /"verdict":"allow"/);
});

void test('经 helper 推的内容命中关键字照样被网关拦下，上游不动', async () => {
  const gateway = install();
  const before = upstreamHead(gateway);
  gateway.fixture.write('b.txt', 'launch ProjectX\n');
  gateway.fixture.commit('add b');
  const result = await pushVia(gateway, 'https://github.com/Halo/demo.git');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /拦截/);
  assert.equal(upstreamHead(gateway), before);
});

void test('不在放行名单的主机、不在 owners 的 GitHub 仓：helper 直接拒推', async () => {
  const gateway = install();
  const stranger = await pushVia(gateway, 'https://unknown.example.org/a/b.git');
  assert.notEqual(stranger.status, 0);
  assert.match(stranger.stderr, /unknown\.example\.org 不在放行名单/);
  const other = await pushVia(gateway, 'https://github.com/someone/demo.git');
  assert.notEqual(other.status, 0);
  assert.match(other.stderr, /someone 不在 owners/);
});

void test('--route 只输出分流结果，与真推送同一判据', async () => {
  const gateway = install();
  const helper = path.join(gateway.library, 'git-remote-gitgator');
  const routes = await Promise.all([
    run(gateway, helper, ['--route', 'https://github.com/Halo/demo.git']),
    run(gateway, helper, ['--route', 'https://gitlab.example.com/a/b.git']),
    run(gateway, helper, ['--route', 'https://unknown.example.org/a/b.git']),
  ]);
  assert.deepEqual(
    routes.map((route) => route.stdout.split('\t', 1)[0]),
    ['gateway', 'pass', 'refuse'],
  );
  const [gatewayRoute] = routes;
  assert.equal(gatewayRoute.stdout, 'gateway\tgithub.com/Halo/demo\n');
});

void test('同仓还有 refuse_remote_hosts 里主机的 remote：拒推 GitHub', async () => {
  const gateway = install();
  gateway.fixture.git('remote', 'add', 'corp', 'https://corp.example.net/x/y.git');
  const result = await pushVia(gateway, 'https://github.com/Halo/demo.git');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /corp\.example\.net/);
});
