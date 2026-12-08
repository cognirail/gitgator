import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHECK_LINE_PREFIX, formatCheckLine, parseCheckLine } from './check-record.ts';

void test('记录行：带字段与不带字段的项都能往返', () => {
  for (const record of [
    { key: 'pushRoute', status: 'ok', elapsedMs: 3 },
    { key: 'canaryPush', canary: 'halo/canary', status: 'fail', elapsedMs: 2500 },
    { key: 'remoteRoutes', count: 86, status: 'warn', elapsedMs: 0 },
  ] as const) {
    assert.deepEqual(parseCheckLine(formatCheckLine(record).trimEnd()), record);
  }
});

void test('不是记录行、坏 JSON、不认识的项、字段缺或类型不对、状态与耗时不对：都当普通文字', () => {
  const lines = [
    'progress',
    `${CHECK_LINE_PREFIX}{not json`,
    `${CHECK_LINE_PREFIX}[]`,
    `${CHECK_LINE_PREFIX}{"key":"futureCheck","status":"ok","elapsedMs":1}`,
    `${CHECK_LINE_PREFIX}{"key":"canaryPush","status":"ok","elapsedMs":1}`,
    `${CHECK_LINE_PREFIX}{"key":"remoteRoutes","count":"86","status":"ok","elapsedMs":1}`,
    `${CHECK_LINE_PREFIX}{"key":"pushRoute","status":"done","elapsedMs":1}`,
    `${CHECK_LINE_PREFIX}{"key":"pushRoute","status":"ok"}`,
    `${CHECK_LINE_PREFIX}{"key":"toString","status":"ok","elapsedMs":1}`,
  ];
  for (const line of lines) {
    assert.equal(parseCheckLine(line), undefined, line);
  }
});
