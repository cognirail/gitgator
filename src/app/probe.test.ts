import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PushAttempt } from '../port/canary-push.ts';
import {
  canaryRepository,
  fakeGate,
  MemoryLocalFiles,
  PUSHED,
  READABLE,
  TEST_NOW,
  TEST_USER_CONFIG as CONFIG,
} from '../testing/fake-canary-ports.ts';
import { fakeClassicToken, fakeFineGrainedToken } from '../testing/fake-tokens.ts';

import { Probe } from './probe.ts';

const HOME = '/Users/halo';
const FORBIDDEN = { status: 403, isRateLimited: false } as const;

function world(
  ghToken: string | undefined,
  gatewayPush: PushAttempt = PUSHED,
): ReturnType<typeof fakeGate> & { readonly probe: Probe; readonly files: MemoryLocalFiles } {
  const gate = fakeGate();
  const files = new MemoryLocalFiles();
  const probe = new Probe({
    config: CONFIG,
    home: HOME,
    files,
    push: gate.push,
    ghToken: (): Promise<string | undefined> => Promise.resolve(ghToken),
    contents: gate.gate.contents,
    gate: gate.gate,
    pushViaGateway: (): Promise<PushAttempt> => Promise.resolve(gatewayPush),
    now: (): Date => TEST_NOW,
  });
  return { ...gate, probe, files };
}

void test('allow：ssh 推得进、https 没凭据只记 info、没 gh 令牌 API 记 info → 通过并写标记', async () => {
  const { probe, push, files } = world(undefined);
  push.directPush.ssh = PUSHED;
  push.directPush.https = { isPushed: false, output: 'fatal: could not read Username' };
  assert.deepEqual(await probe.run('allow'), {
    kind: 'passed',
    results: [
      { owner: 'halo', channel: 'ssh', outcome: 'ok' },
      { owner: 'halo', channel: 'https', outcome: 'info' },
      { owner: 'halo', channel: 'api', outcome: 'info' },
    ],
  });
  assert.equal(files.files.has(`${HOME}/.gitgator-probe-allow`), true);
});

void test('deny：API 还写得进就失败，不写标记；拒因里没有令牌', async () => {
  const gh = fakeClassicToken('h');
  const { probe, contents, files } = world(gh);
  contents.behaviors.set(gh, { read: READABLE, write: { status: 201, isRateLimited: false } });
  const report = await probe.run('deny');
  assert.equal(report.kind === 'refused' && report.issue.code, 'probeFailed');
  assert.equal(JSON.stringify(report).includes(gh), false);
  assert.equal(files.files.has(`${HOME}/.gitgator-probe-deny`), false);
});

void test('deny：三路都写不进后还要 read gate 过、经网关推得上', async () => {
  const gh = fakeClassicToken('i');
  const read = fakeFineGrainedToken('j');
  const denied = world(gh);
  denied.files.files.set(`${HOME}/.gitgator-probe-allow`, '');
  denied.contents.behaviors.set(gh, {
    read: READABLE,
    write: { status: 404, isRateLimited: false },
  });
  assert.deepEqual(await denied.probe.run('deny'), {
    kind: 'refused',
    issue: { code: 'readGateFailed', owner: 'halo', verdict: { ok: false, reason: 'noToken' } },
  });

  const blocked = world(undefined, { isPushed: false, output: 'scan hit\n' });
  blocked.tokens.tokens.set('halo', read);
  blocked.contents.behaviors.set(read, { read: READABLE, write: FORBIDDEN });
  assert.deepEqual(await blocked.probe.run('deny'), {
    kind: 'refused',
    issue: { code: 'canaryPushFailed', canary: 'halo/gitgator-canary', detail: 'scan hit' },
  });

  const passing = world(undefined);
  passing.tokens.tokens.set('halo', read);
  passing.contents.behaviors.set(read, { read: READABLE, write: FORBIDDEN });
  const report = await passing.probe.run('deny');
  assert.equal(report.kind, 'passed');
  assert.equal(passing.files.files.has(`${HOME}/.gitgator-probe-deny`), true);
});

void test('deny：各 owner 经网关同时推，全部结束后按 owner 顺序报第一个推不上的；read gate 已核过就不再核', async () => {
  const config = {
    ...CONFIG,
    owners: ['halo', 'acme', 'beta'],
    canaries: [
      canaryRepository('halo/gitgator-canary'),
      canaryRepository('acme/gitgator-canary'),
      canaryRepository('beta/gitgator-canary'),
    ],
  };
  const started: string[] = [];
  const finished: string[] = [];
  const { promise: allStarted, resolve: release } = Promise.withResolvers<undefined>();
  const gate = fakeGate();
  const probe = new Probe({
    config,
    home: HOME,
    files: new MemoryLocalFiles(),
    push: gate.push,
    ghToken: (): Promise<string | undefined> => Promise.resolve(undefined),
    contents: gate.gate.contents,
    gate: gate.gate,
    pushViaGateway: async (canary): Promise<PushAttempt> => {
      started.push(canary.owner);
      if (started.length === config.owners.length) {
        release(undefined);
      }
      // 三路都开始了才结束：串行推会卡在这里
      await allStarted;
      finished.push(canary.owner);
      return canary.owner === 'halo' ? PUSHED : { isPushed: false, output: `${canary.owner} no\n` };
    },
    now: (): Date => TEST_NOW,
  });
  // 没存只读令牌：要是还核 read gate 会报 readGateFailed
  const report = await probe.run('deny', { isReadGateDone: true });
  assert.deepEqual(report, {
    kind: 'refused',
    issue: { code: 'canaryPushFailed', canary: 'acme/gitgator-canary', detail: 'acme no' },
  });
  assert.equal(finished.length, 3);
});
