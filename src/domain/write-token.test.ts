import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fakeClassicToken, fakeFineGrainedToken } from '../testing/fake-tokens.ts';

import {
  canaryName,
  gitCredentialsText,
  isTokenFormat,
  judgeWriteToken,
  pendingRevokeName,
} from './write-token.ts';

void test('令牌格式：classic 恰 36 位、fine-grained 至少 60 位，其余拒', () => {
  assert.equal(isTokenFormat(fakeClassicToken()), true);
  assert.equal(isTokenFormat(fakeFineGrainedToken()), true);
  assert.equal(isTokenFormat(`${fakeClassicToken()}x`), false);
  assert.equal(isTokenFormat(`${fakeClassicToken()}\n`), false);
  assert.equal(isTokenFormat(fakeFineGrainedToken('b', 59)), false);
  assert.equal(isTokenFormat(''), false);
});

void test('写令牌判决：非 200、scope 不恰好、login 大小写不同都拒', () => {
  const ok = { status: 200, scopes: 'repo, workflow', login: 'Halo' } as const;
  assert.deepEqual(judgeWriteToken(ok, 'Halo'), { ok: true });
  assert.deepEqual(judgeWriteToken({ status: 401 }, 'Halo'), {
    ok: false,
    reason: 'status',
    status: 401,
  });
  assert.deepEqual(judgeWriteToken({ ...ok, scopes: 'repo, workflow, admin:org' }, 'Halo'), {
    ok: false,
    reason: 'scopes',
    scopes: 'repo, workflow, admin:org',
  });
  assert.deepEqual(judgeWriteToken(ok, 'halo'), { ok: false, reason: 'login', login: 'Halo' });
});

void test('凭据文件内容与 canary 名、pending-revoke 文件名', () => {
  assert.equal(gitCredentialsText('Halo', 'T'), 'https://Halo:T@github.com\n');
  assert.equal(canaryName(1), 'gitgator-canary');
  assert.equal(canaryName(3), 'gitgator-canary-3');
  assert.equal(pendingRevokeName(new Date(2026, 11, 7, 9, 5, 3)), '20261207090503.header');
});
