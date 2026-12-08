import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fakeFineGrainedToken } from '../testing/fake-tokens.ts';

import { planGhRead, type GhReadDependencies } from './gh-read.ts';

const CONFIG = '/Users/halo/.config/gitgator/config';

function world(
  override: Partial<{ origin: string | undefined; owners: readonly string[] | undefined }> = {},
): GhReadDependencies & { readonly asked: string[] } {
  const asked: string[] = [];
  const origin = 'origin' in override ? override.origin : 'git@github.com:acme/x.git';
  const owners = 'owners' in override ? override.owners : ['AcMe'];
  return {
    asked,
    originUrl: () => Promise.resolve(origin),
    owners: () => Promise.resolve(owners),
    configFile: CONFIG,
    tokens: {
      find: (owner): Promise<string | undefined> => {
        asked.push(owner);
        return Promise.resolve(owner === 'AcMe' ? fakeFineGrainedToken() : undefined);
      },
    },
  };
}

void test('owner 取自 origin、按 owners 规范大小写后取令牌', async () => {
  const w = world();
  assert.deepEqual(await planGhRead(w, ['pr', 'list']), {
    kind: 'run',
    owner: 'AcMe',
    ghArgs: ['pr', 'list'],
    token: fakeFineGrainedToken(),
  });
  assert.deepEqual(w.asked, ['AcMe']);
});

void test('--owner 优先于 origin，没有 origin 也能跑', async () => {
  const plan = await planGhRead(world({ origin: undefined }), ['--owner', 'ACME', 'repo', 'view']);
  assert.equal(plan.kind, 'run');
});

void test('参数不合格时不读配置、不碰 Keychain', async () => {
  const w = world();
  const plan = await planGhRead(w, ['repo', 'delete']);
  assert.deepEqual(plan, {
    kind: 'refused',
    issue: { code: 'ghr.notReadOnly', command: 'repo', subcommand: 'delete' },
  });
  assert.deepEqual(w.asked, []);
});

void test('拒绝路径：无 origin / origin 非 GitHub / 配置读不出 / 不在 owners / 无令牌', async () => {
  const cases: readonly [GhReadDependencies, string[], unknown][] = [
    [world({ origin: undefined }), ['pr', 'list'], { code: 'ghr.noOrigin' }],
    [
      world({ origin: 'https://gitlab.com/acme/x' }),
      ['pr', 'list'],
      { code: 'ghr.originNotGithub' },
    ],
    [
      world({ owners: undefined }),
      ['pr', 'list'],
      { code: 'ghr.configUnreadable', config: CONFIG },
    ],
    [
      world({ owners: ['other'] }),
      ['pr', 'list'],
      { code: 'ghr.ownerNotConfigured', owner: 'acme', config: CONFIG },
    ],
    [world({ owners: ['Acme'] }), ['pr', 'list'], { code: 'ghr.tokenMissing', owner: 'Acme' }],
  ];
  for (const [dependencies, args, issue] of cases) {
    assert.deepEqual(await planGhRead(dependencies, args), { kind: 'refused', issue });
  }
});
