import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isOwnLink, linkTarget, PRODUCTION_LAYOUT } from './install-layout.ts';
import { LAUNCHERS } from './release.ts';

void test('PATH 链接都指向 release 根下的同名启动器', () => {
  const launchers = new Set(LAUNCHERS.values());
  for (const link of PRODUCTION_LAYOUT.links) {
    const target = linkTarget(PRODUCTION_LAYOUT.entry, link);
    assert.ok(target.startsWith(`${PRODUCTION_LAYOUT.entry}/`));
    assert.ok(launchers.has(target.slice(PRODUCTION_LAYOUT.entry.length + 1)), target);
  }
  assert.deepEqual(PRODUCTION_LAYOUT.links, [
    '/usr/local/bin/git-remote-gitgator',
    '/usr/local/bin/gitgator',
    '/usr/local/bin/gh-read',
  ]);
});

void test('链接归属：readlink 恰为 <入口>/<同名>', () => {
  const entry = '/usr/local/libexec/gitgator';
  const link = '/usr/local/bin/gh-read';
  assert.equal(isOwnLink(`${entry}/gh-read`, entry, link), true);
  assert.equal(isOwnLink(`${entry}/gitgator`, entry, link), false);
  assert.equal(isOwnLink(`${entry}/../gitgator/gh-read`, entry, link), false);
  assert.equal(isOwnLink(undefined, entry, link), false);
});
