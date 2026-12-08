import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { UserConfig } from '../domain/config.ts';
import type { GithubRepository } from '../domain/github.ts';
import { READ_HELPER, READ_INSTEAD_OF, READ_USE_HTTP_PATH } from '../domain/read-route.ts';
import type { PushAttempt } from '../port/canary-push.ts';
import {
  MemoryGitConfig,
  MemoryLocalFiles,
  PUSHED,
  TEST_NOW,
  TEST_USER_CONFIG as CONFIG,
} from '../testing/fake-canary-ports.ts';
import { FakeProcessRunner } from '../testing/fake-process-runner.ts';
import { MemoryPathInspector } from '../testing/memory-path-inspector.ts';
import { MemoryCheckLog } from '../testing/memory-check-log.ts';

import { UserShell } from './canary-user.ts';
import { InstallStepSix } from './install-step-six.ts';

const HOME = '/Users/halo';
const HELPER = '/usr/local/libexec/gitgator/git-credential-gitgator';
const GH = '/opt/homebrew/bin/gh';

function world(options: { config?: UserConfig; pushed?: PushAttempt } = {}): {
  readonly step: InstallStepSix;
  readonly files: MemoryLocalFiles;
  readonly gitConfig: MemoryGitConfig;
  readonly runner: FakeProcessRunner;
  readonly pushed: string[];
  readonly checkLog: MemoryCheckLog;
} {
  const files = new MemoryLocalFiles();
  files.files.set('/var/db/gitgator/stage5', '');
  files.files.set(`${HOME}/.gitgator-probe-allow`, '');
  const gitConfig = new MemoryGitConfig();
  gitConfig.values.set(READ_INSTEAD_OF, ['git@github.com:']);
  gitConfig.values.set(READ_HELPER, ['', HELPER]);
  gitConfig.values.set(READ_USE_HTTP_PATH, ['true']);
  // gh logout 失败也不拦；find-internet-password 找到
  const runner = new FakeProcessRunner([{ exitCode: 1 }, { exitCode: 0 }]);
  const pushed: string[] = [];
  const checkLog = new MemoryCheckLog();
  const step = new InstallStepSix({
    config: options.config ?? CONFIG,
    state: '/var/db/gitgator',
    home: HOME,
    credentialHelper: HELPER,
    security: '/usr/bin/security',
    files,
    inspector: new MemoryPathInspector({ [GH]: { mode: 0o755 } }),
    gitConfig,
    shell: new UserShell(runner, ['/usr/bin/env', '-i']),
    pushViaGateway: (canary: GithubRepository): Promise<PushAttempt> => {
      pushed.push(canary.slug);
      return Promise.resolve(options.pushed ?? PUSHED);
    },
    checkLog,
    now: (): Date => TEST_NOW,
  });
  return { step, files, gitConfig, runner, pushed, checkLog };
}

void test('prepare：前置都在就退出 gh 登录、报告 internet password；finish 推 canary 后写标记', async () => {
  const { step, files, runner, pushed, checkLog } = world();
  assert.deepEqual(await step.prepare(), { kind: 'ready', isInternetPasswordFound: true });
  assert.deepEqual(checkLog.lines(), [
    'ok previousStage',
    'ok probeMarker',
    'ok readRoute',
    'ok canaryPerOwner',
    'ok ghLogout',
  ]);
  assert.deepEqual(runner.runs[0]?.args.slice(1), [
    GH,
    'auth',
    'logout',
    '--hostname',
    'github.com',
  ]);
  assert.deepEqual(await step.finish(), { kind: 'done' });
  assert.deepEqual(checkLog.lines().slice(-2), ['ok canaryPush', 'ok stageMarker']);
  assert.deepEqual(pushed, ['halo/gitgator-canary']);
  assert.equal(files.files.get('/var/db/gitgator/stage6'), '2026-12-07T00:00:00.000Z\n');
});

void test('prepare 拒绝：没 probe allow、读路由没开、owner 没 canary', async () => {
  const noProbe = world();
  noProbe.files.files.delete(`${HOME}/.gitgator-probe-allow`);
  assert.deepEqual(await noProbe.step.prepare(), {
    kind: 'refused',
    issue: { code: 'probeAllowMissing', marker: `${HOME}/.gitgator-probe-allow` },
  });

  const routeOff = world();
  routeOff.gitConfig.values.set(READ_HELPER, [HELPER]);
  assert.deepEqual(await routeOff.step.prepare(), {
    kind: 'refused',
    issue: { code: 'readRouteOff' },
  });
  assert.deepEqual(routeOff.checkLog.lines(), [
    'ok previousStage',
    'ok probeMarker',
    'fail readRoute',
  ]);

  const noCanary = world({ config: { ...CONFIG, owners: ['halo', 'acme'] } });
  assert.deepEqual(await noCanary.step.prepare(), {
    kind: 'refused',
    issue: { code: 'canaryMissing', owner: 'acme' },
  });
  assert.equal(noCanary.runner.runs.length, 0);
});

void test('finish：经网关推不上就拒绝、不写标记', async () => {
  const { step, files } = world({ pushed: { isPushed: false, output: 'blocked\n' } });
  assert.deepEqual(await step.finish(), {
    kind: 'refused',
    issue: { code: 'canaryPushFailed', canary: 'halo/gitgator-canary', detail: 'blocked' },
  });
  assert.equal(files.files.has('/var/db/gitgator/stage6'), false);
});
