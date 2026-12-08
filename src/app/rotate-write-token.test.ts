// rotate：先真跑第 5 步得到可信 canary，再换令牌。上游是 file://，推送不走 HTTP 凭据：
// 这里证明推的是 root 临时仓里的提交、推到 login 的 canary、切换顺序与失败回滚，不证明 GitHub 认可新令牌（见方案外审 #15）。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { FetchGithubAccount } from '../adapter/fetch-github-account.ts';
import { FetchGithubApi } from '../adapter/fetch-github-api.ts';
import { NodeFileSystem } from '../adapter/node-file-system.ts';
import { NodePathInspector } from '../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../adapter/node-release-store.ts';
import { makeCanaryWorld, type CanaryWorld } from '../testing/canary-world.ts';
import { startFakeGithubApi } from '../testing/fake-github-api.ts';
import { fakeClassicToken } from '../testing/fake-tokens.ts';
import { GIT } from '../testing/git-fixture.ts';
import { RecordingProcessRunner } from '../testing/recording-process-runner.ts';
import { MemoryCheckLog } from '../testing/memory-check-log.ts';

import { writeCanaryState } from './canary-state.ts';
import { InstallStepFive } from './install-step-five.ts';
import { RotateWriteToken, type RotateOutcome } from './rotate-write-token.ts';

const OLD_TOKEN = fakeClassicToken();
const NEW_TOKEN = fakeClassicToken('n');
const USERS = new Map([
  [OLD_TOKEN, { login: 'Halo', scopes: 'repo, workflow' }],
  [NEW_TOKEN, { login: 'Halo', scopes: 'repo, workflow' }],
]);
const cleanups: (() => void)[] = [];

after(() => {
  for (const cleanup of cleanups) {
    cleanup();
  }
});

/** 每个环境一个替身 API：建过的 canary 不串到下一个测试 */
/** 各用例共用；用到的用例在 finally 里清掉 */
const TRANSFERRED = new Map<string, string>();

async function newWorld(
  upstreams: readonly string[],
  owners: readonly string[] = ['Halo'],
): Promise<CanaryWorld & { readonly apiBase: string }> {
  const api = await startFakeGithubApi({ users: USERS, transferred: TRANSFERRED });
  const where = makeCanaryWorld({ apiBase: api.base, upstreams, owners });
  cleanups.push(
    () => {
      api.close();
    },
    () => {
      where.remove();
    },
  );
  return { ...where, apiBase: api.base };
}

function accountsAt(apiBase: string): (token: string) => FetchGithubAccount {
  return (token) => new FetchGithubAccount(apiBase, token, fetch);
}

async function installedWorld(
  owners: readonly string[] = ['Halo'],
): Promise<CanaryWorld & { readonly apiBase: string }> {
  const where = await newWorld(['halo/gitgator-canary', 'org/gitgator-canary'], owners);
  const outcome = await new InstallStepFive({
    paths: {
      state: where.state,
      home: where.home,
      userConfig: where.userConfig,
      workParent: where.root,
      userGit: GIT,
    },
    store: new NodeReleaseStore(false),
    inspector: new NodePathInspector(),
    runner: new NodeProcessRunner(),
    asUser: where.asUser,
    accountFor: accountsAt(where.apiBase),
    lookupWith: (header): FetchGithubApi =>
      new FetchGithubApi(where.apiBase, header, new NodeFileSystem(), fetch),
    checkLog: new MemoryCheckLog(),
    now: (): Date => new Date(),
  }).run(OLD_TOKEN);
  assert.equal(outcome.kind, 'done', JSON.stringify(outcome));
  return where;
}

async function rotate(
  where: CanaryWorld & { readonly apiBase: string },
  token: string,
): Promise<{ readonly outcome: RotateOutcome; readonly runner: RecordingProcessRunner }> {
  const runner = new RecordingProcessRunner(new NodeProcessRunner());
  const outcome = await new RotateWriteToken({
    paths: {
      state: where.state,
      home: where.home,
      userConfig: where.userConfig,
      git: GIT,
      upstreamBase: `file://${where.upstreamRoot}/`,
    },
    store: new NodeReleaseStore(false),
    inspector: new NodePathInspector(),
    runner,
    asUser: where.asUser,
    accountFor: accountsAt(where.apiBase),
    lookupWith: (header): FetchGithubApi =>
      new FetchGithubApi(where.apiBase, header, new NodeFileSystem(), fetch),
    now: (): Date => new Date(2026, 11, 7, 9, 8, 7),
  }).run(token);
  return { outcome, runner };
}

function upstreamBranches(where: CanaryWorld, owner = 'halo'): string {
  const upstream = path.join(where.upstreamRoot, owner, 'gitgator-canary.git');
  return execFileSync(
    GIT,
    ['--git-dir', upstream, 'for-each-ref', '--format=%(refname)', 'refs/heads/gg-rotate-*'],
    {
      encoding: 'utf8',
    },
  );
}

void test('换令牌：root 临时仓的提交直推通过后，旧 header 进 pending-revoke，.new 换成正式名', async () => {
  const where = await installedWorld();
  // 上次失败留下的暂存文件（含一个链接）：删掉重建，不跟随
  writeFileSync(path.join(where.home, '.git-credentials.new'), 'stale\n');
  symlinkSync(where.userConfig, path.join(where.home, '.gh-auth-header.new'));
  const { outcome, runner } = await rotate(where, NEW_TOKEN);
  assert.deepEqual(outcome, {
    kind: 'done',
    canary: 'Halo/gitgator-canary',
    retiredHeader: '20261207090807.header',
    isBranchLeft: false,
  });
  assert.ok(readFileSync(path.join(where.home, '.gh-auth-header'), 'utf8').includes(NEW_TOKEN));
  assert.ok(readFileSync(path.join(where.home, '.git-credentials'), 'utf8').includes(NEW_TOKEN));
  const pending = path.join(where.home, 'pending-revoke');
  assert.equal(statSync(pending).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(pending), ['20261207090807.header']);
  assert.ok(readFileSync(path.join(pending, '20261207090807.header'), 'utf8').includes(OLD_TOKEN));
  assert.equal(existsSync(path.join(where.home, '.git-credentials.new')), false);
  assert.equal(upstreamBranches(where), '');
  // 临时仓建在 state 下，用完删掉
  assert.deepEqual(
    readdirSync(where.state).filter((name) => name.startsWith('rotate-')),
    [],
  );
  assert.equal(readFileSync(where.userConfig, 'utf8').includes(NEW_TOKEN), false);
  assert.equal(runner.isMentioned(NEW_TOKEN), false);
});

void test('直推失败：删掉两个 .new，正式凭据不动，拒因不含令牌', async () => {
  const where = await installedWorld();
  rmSync(path.join(where.upstreamRoot, 'halo', 'gitgator-canary.git'), {
    recursive: true,
    force: true,
  });
  const { outcome, runner } = await rotate(where, NEW_TOKEN);
  assert.equal(outcome.kind === 'refused' && outcome.issue.code, 'directPushFailed');
  assert.equal(JSON.stringify(outcome).includes(NEW_TOKEN), false);
  assert.equal(runner.isMentioned(NEW_TOKEN), false);
  for (const name of ['.gh-auth-header.new', '.git-credentials.new']) {
    assert.equal(existsSync(path.join(where.home, name)), false, name);
  }
  assert.ok(readFileSync(path.join(where.home, '.gh-auth-header'), 'utf8').includes(OLD_TOKEN));
});

void test('登记的 canary 已改成公开：拒绝直推，删掉两个 .new，正式凭据不动', async () => {
  const where = await installedWorld();
  // 夹具里 halo/demo 是公开仓：把可信状态指过去，模拟登记后被改成公开
  await writeCanaryState(new NodeReleaseStore(false), where.state, {
    owner: 'Halo',
    name: 'demo',
    slug: 'Halo/demo',
  });
  const { outcome } = await rotate(where, NEW_TOKEN);
  assert.deepEqual(outcome, {
    kind: 'refused',
    issue: { code: 'canaryNotOwnPrivate', canary: 'Halo/demo' },
  });
  for (const name of ['.gh-auth-header.new', '.git-credentials.new']) {
    assert.equal(existsSync(path.join(where.home, name)), false, name);
  }
  assert.ok(readFileSync(path.join(where.home, '.gh-auth-header'), 'utf8').includes(OLD_TOKEN));
});

void test('登记的 canary 已转让给别人（旧地址重定向到新仓）：按现名比对 owner，拒绝直推', async () => {
  const where = await installedWorld();
  TRANSFERRED.set('halo/gitgator-canary', 'Other/gitgator-canary');
  try {
    const { outcome } = await rotate(where, NEW_TOKEN);
    assert.deepEqual(outcome, {
      kind: 'refused',
      issue: { code: 'canaryNotOwnPrivate', canary: 'Halo/gitgator-canary' },
    });
    assert.equal(existsSync(path.join(where.home, '.gh-auth-header.new')), false);
  } finally {
    TRANSFERRED.clear();
  }
});

void test('没有第 5 步写的可信 canary 状态就拒绝；令牌不合格先拒', async () => {
  const where = await newWorld([]);
  const missing = await rotate(where, NEW_TOKEN);
  assert.deepEqual(missing.outcome, { kind: 'refused', issue: { code: 'noCanaryState' } });
  const malformed = await rotate(where, 'not-a-token');
  assert.deepEqual(malformed.outcome, { kind: 'refused', issue: { code: 'tokenFormat' } });
});

void test('owners 里组织排在前面：rotate 仍推 login 本人的 canary，不碰缓存仓', async () => {
  const where = await installedWorld(['Org', 'Halo']);
  rmSync(path.join(where.home, 'repos'), { recursive: true, force: true });
  const { outcome } = await rotate(where, NEW_TOKEN);
  assert.equal(outcome.kind === 'done' && outcome.canary, 'Halo/gitgator-canary');
  assert.equal(upstreamBranches(where, 'halo'), '');
  assert.equal(upstreamBranches(where, 'org'), '');
});
