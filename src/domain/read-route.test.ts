import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  formatRouteSnapshot,
  isProbePassed,
  isReadRouteOn,
  judgeApiProbe,
  judgeHttpsProbe,
  judgeSshProbe,
  keySnapshot,
  parseKeySnapshot,
  READ_HELPER,
  READ_INSTEAD_OF,
  READ_USE_HTTP_PATH,
  type ReadRouteValues,
} from './read-route.ts';

const HELPER = '/usr/local/libexec/gitgator/git-credential-gitgator';

function route(helpers: readonly string[]): ReadRouteValues {
  return {
    [READ_INSTEAD_OF]: ['git@github.com:'],
    [READ_HELPER]: helpers,
    [READ_USE_HTTP_PATH]: ['true'],
  };
}

void test('读路由：helper 必须恰为「空值 + 本工具 helper」', () => {
  assert.equal(isReadRouteOn(route(['', HELPER]), HELPER), true);
  assert.equal(isReadRouteOn(route([HELPER]), HELPER), false);
  assert.equal(isReadRouteOn(route(['', HELPER, 'osxkeychain']), HELPER), false);
  assert.equal(isReadRouteOn({ ...route(['', HELPER]), [READ_INSTEAD_OF]: [] }, HELPER), false);
});

void test('快照：没有的键写 -，多值逐行', () => {
  const snapshot = formatRouteSnapshot({
    [READ_INSTEAD_OF]: [],
    [READ_HELPER]: ['', 'osxkeychain'],
    [READ_USE_HTTP_PATH]: ['true'],
  });
  assert.equal(
    snapshot,
    [
      `${READ_INSTEAD_OF}\t-`,
      `${READ_HELPER}\t=`,
      `${READ_HELPER}\t=osxkeychain`,
      `${READ_USE_HTTP_PATH}\t=true`,
      '',
    ].join('\n'),
  );
});

void test('ssh / https 直推判据', () => {
  assert.equal(judgeSshProbe(true, ''), 'ok');
  assert.equal(judgeSshProbe(false, 'git@github.com: Permission denied (publickey).'), 'info');
  assert.equal(judgeSshProbe(false, 'ERROR: Permission to a/b.git denied to c.'), 'no');
  assert.equal(judgeSshProbe(false, 'Connection timed out'), 'other');
  assert.equal(judgeHttpsProbe(false, 'fatal: could not read Username'), 'info');
  assert.equal(judgeHttpsProbe(false, 'The requested URL returned error: 403'), 'no');
  assert.equal(judgeHttpsProbe(false, 'SSL error'), 'other');
});

void test('API 直写判据：404 只有已证实 canary 私有时才算写不进', () => {
  assert.equal(judgeApiProbe(201, false, false), 'ok');
  assert.equal(judgeApiProbe(401, false, false), 'no');
  assert.equal(judgeApiProbe(403, false, false), 'no');
  assert.equal(judgeApiProbe(403, true, false), 'ratelimit');
  assert.equal(judgeApiProbe(404, false, true), 'no');
  assert.equal(judgeApiProbe(404, false, false), 'other');
  assert.equal(judgeApiProbe('network', false, true), 'other');
});

void test('allow 要写得进、deny 要写不进；info 两边都不算失败', () => {
  assert.equal(isProbePassed('allow', 'ok'), true);
  assert.equal(isProbePassed('allow', 'no'), false);
  assert.equal(isProbePassed('deny', 'no'), true);
  assert.equal(isProbePassed('deny', 'ok'), false);
  assert.equal(isProbePassed('deny', 'info'), true);
  assert.equal(isProbePassed('deny', 'ratelimit'), false);
});

void test('快照按键切段、还原成值：- 是没有这个键，空值保留，缺段或认不出返回 undefined', () => {
  const text = formatRouteSnapshot({
    [READ_INSTEAD_OF]: [],
    [READ_HELPER]: ['', 'osxkeychain'],
    [READ_USE_HTTP_PATH]: ['true'],
  });
  const helper = keySnapshot(text, READ_HELPER);
  assert.equal(helper, `${READ_HELPER}\t=\n${READ_HELPER}\t=osxkeychain\n`);
  assert.deepEqual(parseKeySnapshot(helper, READ_HELPER), ['', 'osxkeychain']);
  assert.deepEqual(parseKeySnapshot(keySnapshot(text, READ_INSTEAD_OF), READ_INSTEAD_OF), []);
  assert.equal(parseKeySnapshot('', READ_HELPER), undefined);
  assert.equal(parseKeySnapshot(`${READ_HELPER}\tx\n`, READ_HELPER), undefined);
});
