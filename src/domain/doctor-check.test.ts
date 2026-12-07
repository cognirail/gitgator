import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  isGatewayUnlogged,
  isLocalUrl,
  isRoutedRemote,
  localTimestamp,
  orderFixes,
  recentRecords,
  stripIdentityTime,
} from './doctor-check.ts';

void test('修复项按固定顺序去重', () => {
  assert.deepEqual(orderFixes(['readToken', 'install7', 'readToken', 'install5']), [
    'install7',
    'install5',
    'readToken',
  ]);
});

void test('本地地址：file://、不含冒号、冒号前有 /', () => {
  assert.equal(isLocalUrl('file:///x.git'), true);
  assert.equal(isLocalUrl('../x.git'), true);
  assert.equal(isLocalUrl('./a:b'), true);
  assert.equal(isLocalUrl('git@github.com:a/b.git'), false);
  assert.equal(isLocalUrl('https://github.com/a/b.git'), false);
});

void test('推送目的地合格：gitgator::、本地、或 helper 判放行', () => {
  assert.equal(isRoutedRemote('gitgator::https://github.com/a/b.git', undefined), true);
  assert.equal(isRoutedRemote('https://other.example/a.git', 'pass'), true);
  assert.equal(isRoutedRemote('https://github.com/a/b.git', 'gateway'), false);
  assert.equal(isRoutedRemote('https://github.com/a/b.git', undefined), false);
});

void test('7 天内的日志行按 ts 前 19 位比；坏行与没有 ts 的行不算', () => {
  const now = new Date(2026, 11, 7, 12, 0, 0);
  const recent = JSON.stringify({ ts: `${localTimestamp(now)}+0800`, route: 'gateway' });
  const old = JSON.stringify({
    ts: `${localTimestamp(new Date(2026, 10, 1))}+0800`,
    route: 'gateway',
  });
  const records = recentRecords(
    [recent, old, 'not json', '{"route":"gateway"}', ''].join('\n'),
    now,
    7,
  );
  assert.equal(records.length, 1);
  assert.equal(isGatewayUnlogged(records, []), true);
  assert.equal(isGatewayUnlogged(records, records), false);
  assert.equal(isGatewayUnlogged([], []), false);
});

void test('提交身份去掉末尾时间戳', () => {
  assert.equal(
    stripIdentityTime('Halo <halo@example.com> 1765000000 +0800\n'),
    'Halo <halo@example.com>',
  );
});
