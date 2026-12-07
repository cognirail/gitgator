import assert from 'node:assert/strict';
import { test } from 'node:test';

import { READ_HELPER, READ_INSTEAD_OF, READ_USE_HTTP_PATH } from '../domain/read-route.ts';
import {
  DENIED,
  fakeGate,
  MemoryGitConfig,
  MemoryLocalFiles,
  PUSHED,
  READABLE,
  TEST_USER_CONFIG as CONFIG,
} from '../testing/fake-canary-ports.ts';
import { fakeClassicToken, fakeFineGrainedToken } from '../testing/fake-tokens.ts';

import { runReadGate } from './read-gate.ts';
import { ReadTokenSetup } from './read-token.ts';

const HOME = '/Users/halo';
const HELPER = '/usr/local/libexec/gitgator/git-credential-gitgator';
const GOOD_WRITE = { status: 403, isRateLimited: false } as const;

function setup(answer: string | undefined): ReturnType<typeof fakeGate> & {
  readonly app: ReadTokenSetup;
  readonly gitConfig: MemoryGitConfig;
  readonly files: MemoryLocalFiles;
  readonly asked: string[];
} {
  const world = fakeGate();
  const gitConfig = new MemoryGitConfig();
  const files = new MemoryLocalFiles();
  files.files.set('/var/db/gitgator/stage5', '');
  const asked: string[] = [];
  const app = new ReadTokenSetup({
    config: CONFIG,
    home: HOME,
    state: '/var/db/gitgator',
    credentialHelper: HELPER,
    gitConfig,
    files,
    keychain: world.tokens,
    gate: world.gate,
    askToken: (owner: string, url: string): Promise<string | undefined> => {
      asked.push(`${owner} ${url}`);
      return Promise.resolve(answer);
    },
  });
  return { ...world, app, gitConfig, files, asked };
}

void test('read gate：读得到私有 canary、API 403、git 被拒才过', async () => {
  const { contents, push, gate } = fakeGate();
  const token = fakeFineGrainedToken();
  assert.deepEqual(await runReadGate(gate, CONFIG, 'halo'), { ok: false, reason: 'noToken' });
  assert.deepEqual(await runReadGate(gate, CONFIG, 'other', token), {
    ok: false,
    reason: 'noCanary',
  });
  assert.deepEqual(await runReadGate(gate, CONFIG, 'halo', fakeClassicToken()), {
    ok: false,
    reason: 'notFineGrained',
  });
  contents.behaviors.set(token, { read: READABLE, write: { status: 201, isRateLimited: false } });
  assert.deepEqual(await runReadGate(gate, CONFIG, 'halo', token), {
    ok: false,
    reason: 'apiWritable',
    status: 201,
  });
  contents.behaviors.set(token, { read: READABLE, write: GOOD_WRITE });
  push.tokenPush = PUSHED;
  assert.deepEqual(await runReadGate(gate, CONFIG, 'halo', token), {
    ok: false,
    reason: 'gitWritable',
  });
  push.tokenPush = DENIED;
  assert.deepEqual(await runReadGate(gate, CONFIG, 'halo', token), {
    ok: true,
    expiry: { state: 'missing' },
  });
  assert.deepEqual(contents.calls.at(-1), 'write halo/gitgator-canary gg-read-gate-1796601600');
});

void test('没有第 5 步标记就拒绝，不碰 gitconfig', async () => {
  const { app, files, gitConfig } = setup(undefined);
  files.files.delete('/var/db/gitgator/stage5');
  assert.deepEqual(await app.run(), { kind: 'refused', issue: { code: 'stageFiveMissing' } });
  assert.equal(gitConfig.values.size, 0);
});

void test('新令牌：先开读路由（留备份与快照），候选过 gate 后存 Keychain 并读回', async () => {
  const token = fakeFineGrainedToken('e');
  const { app, tokens, contents, gitConfig, files, asked } = setup(token);
  files.files.set(`${HOME}/.gitconfig`, '[user]\n');
  gitConfig.values.set(READ_HELPER, ['osxkeychain']);
  contents.behaviors.set(token, { read: READABLE, write: GOOD_WRITE });
  assert.deepEqual(await app.run(), { kind: 'done', kept: [], issued: ['halo'] });
  assert.equal(tokens.tokens.get('halo'), token);
  assert.deepEqual(asked, [
    'halo https://github.com/settings/personal-access-tokens/new?name=gitgator-read-halo&description=gitgator+read-only&target_name=halo&contents=read',
  ]);
  assert.deepEqual(gitConfig.values.get(READ_HELPER), ['', HELPER]);
  assert.deepEqual(gitConfig.values.get(READ_INSTEAD_OF), ['git@github.com:']);
  assert.deepEqual(gitConfig.values.get(READ_USE_HTTP_PATH), ['true']);
  assert.equal(files.files.get(`${HOME}/.gitconfig.gitgator-backup`), '[user]\n');
  assert.match(files.files.get(`${HOME}/.gitconfig.gitgator-orig`) ?? '', /helper\t=osxkeychain/);
  assert.match(files.files.get(`${HOME}/.gitconfig.gitgator-wrote`) ?? '', /useHttpPath\t=true/);
});

void test('已有令牌够新就保留，不再问；没有 gitconfig 时留 .absent 标记', async () => {
  const token = fakeFineGrainedToken('f');
  const { app, tokens, contents, asked, files } = setup(undefined);
  tokens.tokens.set('halo', token);
  contents.behaviors.set(token, { read: READABLE, write: GOOD_WRITE });
  assert.deepEqual(await app.run(), { kind: 'done', kept: ['halo'], issued: [] });
  assert.deepEqual(asked, []);
  assert.equal(files.files.get(`${HOME}/.gitconfig.gitgator-backup.absent`), '');
});

void test('候选令牌 gate 不过、Keychain 写失败都拒绝；拒因里没有令牌', async () => {
  const token = fakeFineGrainedToken('g');
  const failing = setup(token);
  const refused = await failing.app.run();
  assert.equal(refused.kind === 'refused' && refused.issue.code, 'readGateFailed');
  assert.equal(JSON.stringify(refused).includes(token), false);

  const saving = setup(token);
  saving.contents.behaviors.set(token, { read: READABLE, write: GOOD_WRITE });
  saving.tokens.isSaveFailing = true;
  assert.deepEqual(await saving.app.run(), {
    kind: 'refused',
    issue: { code: 'keychainWriteFailed', owner: 'halo' },
  });

  const classic = setup(fakeClassicToken());
  assert.deepEqual(await classic.app.run(), {
    kind: 'refused',
    issue: {
      code: 'readGateFailed',
      owner: 'halo',
      verdict: { ok: false, reason: 'notFineGrained' },
    },
  });
});
