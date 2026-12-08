import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatCheckLine, parseCheckLine } from '../domain/check-record.ts';
import { StreamCheckLog } from './stream-check-log.ts';

void test('一条记录写一行；root 入口用的协议行能原样解析回来', () => {
  const written: string[] = [];
  const log = new StreamCheckLog((text) => {
    written.push(text);
  }, formatCheckLine);
  const record = {
    key: 'gateClone',
    canary: 'halo/canary',
    status: 'fail',
    elapsedMs: 1200,
  } as const;
  log.record(record);
  const [line = ''] = written;
  assert.equal(written.length, 1);
  assert.ok(line.endsWith('\n'));
  assert.deepEqual(parseCheckLine(line.trimEnd()), record);
});
