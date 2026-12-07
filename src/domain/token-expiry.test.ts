import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseTokenExpiry } from './token-expiry.ts';

const NOW = new Date('2026-12-07T00:00:00Z');

void test('没有过期头 = 不过期；格式不对或偏移超过 14 小时 = bad', () => {
  assert.deepEqual(parseTokenExpiry(null, NOW), { state: 'missing' });
  assert.deepEqual(parseTokenExpiry('2027-01-01', NOW), { state: 'bad' });
  assert.deepEqual(parseTokenExpiry('2027-01-01 00:00:00 +1500', NOW), { state: 'bad' });
  assert.deepEqual(parseTokenExpiry('2027-01-01 00:00:00 +0060', NOW), { state: 'bad' });
});

void test('UTC 与带偏移的时间换算到同一时刻，天数向下取整，过期为负', () => {
  const utc = parseTokenExpiry('2027-01-06 12:00:00 UTC', NOW);
  assert.deepEqual(utc, { state: 'ok', date: new Date('2027-01-06T12:00:00Z'), days: 30 });
  const offset = parseTokenExpiry('2027-01-06 20:00:00 +0800 ', NOW);
  assert.deepEqual(offset, { state: 'ok', date: new Date('2027-01-06T12:00:00Z'), days: 30 });
  const expired = parseTokenExpiry('2026-12-06 23:00:00 UTC', NOW);
  assert.equal(expired.state === 'ok' && expired.days, -1);
});
