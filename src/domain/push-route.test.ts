import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  exactValuePattern,
  isOwnHelperLink,
  isPushRouteOn,
  PUSH_PREFIXES,
  pushRouteKey,
} from './push-route.ts';

function routes(
  override: Readonly<Record<string, readonly string[] | undefined>> = {},
): Map<string, readonly string[] | undefined> {
  const values = new Map<string, readonly string[] | undefined>(
    PUSH_PREFIXES.map((prefix) => [pushRouteKey(prefix), [prefix]]),
  );
  for (const [key, value] of Object.entries(override)) {
    values.set(key, value);
  }
  return values;
}

void test('四个键各恰好一个值、等于前缀本身才算改写在', () => {
  assert.equal(isPushRouteOn(routes()), true);
  const scp = pushRouteKey('git@');
  const ssh = pushRouteKey('ssh://');
  const https = pushRouteKey('https://');
  assert.equal(isPushRouteOn(routes({ [scp]: undefined })), false);
  assert.equal(isPushRouteOn(routes({ [ssh]: ['ssh://', 'ssh://'] })), false);
  assert.equal(isPushRouteOn(routes({ [https]: ['http://'] })), false);
});

void test('helper 链接归属：readlink 恰为 <入口>/git-remote-gitgator', () => {
  const entry = '/usr/local/libexec/gitgator';
  assert.equal(isOwnHelperLink(`${entry}/git-remote-gitgator`, entry), true);
  assert.equal(isOwnHelperLink(`${entry}/../gitgator/git-remote-gitgator`, entry), false);
  assert.equal(isOwnHelperLink(undefined, entry), false);
});

void test('值正则逐字转义：. 与 / 不当通配', () => {
  const pattern = new RegExp(exactValuePattern('https://'));
  assert.equal(pattern.test('https://'), true);
  assert.equal(pattern.test('https:/x'), false);
  assert.equal(new RegExp(exactValuePattern('git@a.b')).test('git@aXb'), false);
});
