// 第 5 步：真 git 经 TS helper → serve → pre-receive 推到 file:// 上游；GitHub API 用本机替身；令牌运行时拼出。
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { FetchGithubAccount } from '../adapter/fetch-github-account.ts';
import { FetchGithubApi } from '../adapter/fetch-github-api.ts';
import { NodeFileSystem } from '../adapter/node-file-system.ts';
import { NodePathInspector } from '../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../adapter/node-release-store.ts';
import {
  makeCanaryWorld,
  type CanaryWorld,
  type CanaryWorldOptions,
} from '../testing/canary-world.ts';
import { startFakeGithubApi } from '../testing/fake-github-api.ts';
import { fakeClassicToken } from '../testing/fake-tokens.ts';
import { GIT } from '../testing/git-fixture.ts';
import { RecordingProcessRunner } from '../testing/recording-process-runner.ts';
import { MemoryCheckLog } from '../testing/memory-check-log.ts';

import { InstallStepFive, type StepFiveOutcome } from './install-step-five.ts';

const TOKEN = fakeClassicToken();
const WRONG_SCOPES = fakeClassicToken('w');
const OTHER_LOGIN = fakeClassicToken('o');
const USERS = new Map([
  [TOKEN, { login: 'Halo', scopes: 'repo, workflow' }],
  [WRONG_SCOPES, { login: 'Halo', scopes: 'repo' }],
  [OTHER_LOGIN, { login: 'someone', scopes: 'repo, workflow' }],
]);
const api = await startFakeGithubApi({ users: USERS });
const worlds: CanaryWorld[] = [];

after(() => {
  api.close();
  for (const world of worlds) {
    world.remove();
  }
});

function world(options: Omit<CanaryWorldOptions, 'apiBase'> = {}): CanaryWorld {
  const made = makeCanaryWorld({ apiBase: api.base, ...options });
  worlds.push(made);
  return made;
}

async function stepFive(
  where: CanaryWorld,
  token: string | undefined,
  apiBase = api.base,
): Promise<{
  readonly outcome: StepFiveOutcome;
  readonly runner: RecordingProcessRunner;
  readonly checkLog: MemoryCheckLog;
}> {
  const runner = new RecordingProcessRunner(new NodeProcessRunner());
  const checkLog = new MemoryCheckLog();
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
    runner,
    asUser: where.asUser,
    accountFor: (value): FetchGithubAccount => new FetchGithubAccount(apiBase, value, fetch),
    lookupWith: (header): FetchGithubApi =>
      new FetchGithubApi(apiBase, header, new NodeFileSystem(), fetch),
    checkLog,
    now: (): Date => new Date(),
  }).run(token);
  return { outcome, runner, checkLog };
}

function issueCode(outcome: StepFiveOutcome): string {
  return outcome.kind === 'refused' ? outcome.issue.code : 'done';
}

void test('首装：登记令牌、建私有 canary 写回配置、经网关推通、闸门用例过、记下 login 的 canary、写 stage5', async () => {
  const where = world({ upstreams: ['halo/gitgator-canary'] });
  const { outcome, runner, checkLog } = await stepFive(where, TOKEN);
  assert.deepEqual(checkLog.lines(), [
    'ok previousStage',
    'ok userConfig',
    'ok gatewayHome',
    'ok writeToken',
    'ok canaries',
    'ok canaryPush',
    'ok gateSecretBlocked',
    'ok gateWorkflowPushed',
    'ok stageMarker',
  ]);
  assert.deepEqual(outcome, {
    kind: 'done',
    isTokenRegistered: true,
    canaries: ['Halo/gitgator-canary'],
    created: ['Halo/gitgator-canary'],
    branchesLeft: [],
  });
  assert.ok(api.created.includes('Halo/gitgator-canary'));
  assert.match(readFileSync(where.userConfig, 'utf8'), /^canary = Halo\/gitgator-canary$/m);
  for (const name of ['.gh-auth-header', '.git-credentials']) {
    const file = path.join(where.home, name);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(readFileSync(file, 'utf8').includes(TOKEN));
  }
  assert.equal(readFileSync(path.join(where.state, 'canary'), 'utf8'), 'Halo/gitgator-canary\n');
  assert.ok(existsSync(path.join(where.state, 'stage5')));
  assert.equal(runner.isMentioned(TOKEN), false);

  const rerun = await stepFive(where, undefined);
  assert.equal(issueCode(rerun.outcome), 'done');
  assert.equal(rerun.outcome.kind === 'done' && rerun.outcome.isTokenRegistered, false);
  assert.equal(rerun.runner.isMentioned(TOKEN), false);
});

void test('没有 stage4 标记就拒绝', async () => {
  const { outcome } = await stepFive(world({ isStageFourDone: false }), TOKEN);
  assert.equal(issueCode(outcome), 'stageFourMissing');
});

void test('令牌缺、格式不对、scope 不对、login 不同：拒绝且不落任何凭据文件，拒因不含令牌', async () => {
  const where = world();
  const cases: [string | undefined, string][] = [
    [undefined, 'tokenRequired'],
    ['not-a-token', 'tokenFormat'],
    [WRONG_SCOPES, 'tokenRejected'],
    [OTHER_LOGIN, 'tokenRejected'],
  ];
  for (const [token, code] of cases) {
    const { outcome, runner } = await stepFive(where, token);
    assert.equal(issueCode(outcome), code);
    if (token !== undefined) {
      assert.equal(JSON.stringify(outcome).includes(token), false);
      assert.equal(runner.isMentioned(token), false);
    }
  }
  for (const name of [
    '.gh-auth-header',
    '.gh-auth-header.new',
    '.git-credentials',
    '.git-credentials.new',
  ]) {
    assert.equal(existsSync(path.join(where.home, name)), false, name);
  }
});

void test('配置里的 canary 是公开仓：拒绝', async () => {
  const { outcome } = await stepFive(world({ extraConfig: 'canary = halo/demo\n' }), TOKEN);
  assert.deepEqual(outcome, {
    kind: 'refused',
    issue: { code: 'canaryNotPrivate', canary: 'halo/demo' },
  });
});

void test('配置里的 canary 在 GitHub 上已删（404）：按原名重建，配置不改', async () => {
  const where = world({ extraConfig: 'canary = Halo/my-canary\n', upstreams: ['halo/my-canary'] });
  const before = readFileSync(where.userConfig, 'utf8');
  const { outcome } = await stepFive(where, TOKEN);
  assert.equal(issueCode(outcome), 'done');
  assert.ok(api.created.includes('Halo/my-canary'));
  assert.equal(readFileSync(where.userConfig, 'utf8'), before);
});

void test('上游 canary 推不上：拒绝并带网关输出', async () => {
  const { outcome } = await stepFive(world(), TOKEN);
  assert.equal(issueCode(outcome), 'canaryPushFailed');
});

void test('第二个 owner 建仓 403：首仓已写回配置，修好权限重跑不再建 -2', async () => {
  // Org 下建仓先 403，删掉表示修好权限；独立替身 API，不受别的测试建过的仓影响
  const forbiddenOwners = new Set(['org']);
  const own = await startFakeGithubApi({ users: USERS, forbiddenOwners });
  after(() => {
    own.close();
  });
  const where = makeCanaryWorld({
    apiBase: own.base,
    owners: ['Halo', 'Org'],
    upstreams: ['halo/gitgator-canary', 'org/gitgator-canary'],
  });
  worlds.push(where);
  const first = await stepFive(where, TOKEN, own.base);
  assert.deepEqual(first.outcome, {
    kind: 'refused',
    issue: { code: 'canaryCreateFailed', canary: 'Org/gitgator-canary', status: 403 },
  });
  assert.match(readFileSync(where.userConfig, 'utf8'), /^canary = Halo\/gitgator-canary$/m);
  forbiddenOwners.delete('org');
  const rerun = await stepFive(where, undefined, own.base);
  assert.equal(issueCode(rerun.outcome), 'done');
  assert.deepEqual(own.created, ['Halo/gitgator-canary', 'Org/gitgator-canary']);
  assert.match(
    readFileSync(where.userConfig, 'utf8'),
    /^canary = Halo\/gitgator-canary Org\/gitgator-canary$/m,
  );
});
