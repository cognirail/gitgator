import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fakeClassicToken, fakeFineGrainedToken } from '../testing/fake-tokens.ts';

import {
  isReadTokenFormat,
  isReadTokenFresh,
  judgeCanaryRead,
  judgeGitPush,
  readTokenRequestUrl,
} from './read-token.ts';

void test('只读令牌只收 fine-grained：classic 与过短的都不收', () => {
  assert.equal(isReadTokenFormat(fakeFineGrainedToken()), true);
  assert.equal(isReadTokenFormat(fakeClassicToken()), false);
  assert.equal(isReadTokenFormat(fakeFineGrainedToken('b', 59)), false);
  assert.equal(isReadTokenFormat(`${fakeFineGrainedToken()} `), false);
});

void test('申请页预填名字、owner 与 contents:read', () => {
  assert.equal(
    readTokenRequestUrl('halo'),
    'https://github.com/settings/personal-access-tokens/new?name=gitgator-read-halo&description=gitgator+read-only&target_name=halo&contents=read',
  );
});

void test('读 canary：非 200、非私有、过期头坏、已过期都不过；没有过期头接受', () => {
  const missing = { state: 'missing' } as const;
  assert.deepEqual(judgeCanaryRead({ status: 404, isPrivate: false, expiry: missing }), {
    ok: false,
    reason: 'readFailed',
    status: 404,
  });
  assert.equal(
    judgeCanaryRead({ status: 200, isPrivate: false, expiry: missing })?.ok === false,
    true,
  );
  assert.deepEqual(judgeCanaryRead({ status: 200, isPrivate: true, expiry: { state: 'bad' } }), {
    ok: false,
    reason: 'expiryBad',
  });
  const expired = { state: 'ok', date: new Date(0), days: -1 } as const;
  assert.deepEqual(judgeCanaryRead({ status: 200, isPrivate: true, expiry: expired }), {
    ok: false,
    reason: 'expired',
  });
  assert.equal(judgeCanaryRead({ status: 200, isPrivate: true, expiry: missing }), undefined);
});

void test('git 直推必须被拒且是权限原因', () => {
  assert.deepEqual(judgeGitPush(true, ''), { ok: false, reason: 'gitWritable' });
  assert.deepEqual(judgeGitPush(false, 'Could not resolve host'), {
    ok: false,
    reason: 'gitUnexpected',
  });
  assert.equal(judgeGitPush(false, 'remote: Write access to repository not granted.'), undefined);
});

function days(value: number): { state: 'ok'; date: Date; days: number } {
  return { state: 'ok', date: new Date(0), days: value };
}

void test('令牌够新：不过期或剩余 ≥ 30 天', () => {
  assert.equal(isReadTokenFresh({ ok: true, expiry: { state: 'missing' } }), true);
  assert.equal(isReadTokenFresh({ ok: true, expiry: days(30) }), true);
  assert.equal(isReadTokenFresh({ ok: true, expiry: days(29) }), false);
  assert.equal(isReadTokenFresh({ ok: false, reason: 'noToken' }), false);
});
