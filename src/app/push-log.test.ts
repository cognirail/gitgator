import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryFileSystem } from '../testing/memory-file-system.ts';

import { formatLogLine, recentLogLines } from './push-log.ts';

function push(ts: string): string {
  return `{"ts":"${ts}","verdict":"pass"}`;
}

void test('两份日志连同 .1 合并，按时间倒序取前 n 条；文件不在当空', async () => {
  const fileSystem = new MemoryFileSystem({
    '/log/push.jsonl': `${push('2026-12-07T10:00:00')}\n${push('2026-12-07T12:00:00')}\n`,
    '/log/push.jsonl.1': `${push('2026-12-06T09:00:00')}\n`,
    '/state/route.jsonl': `${push('2026-12-07T11:00:00')}\n`,
  });
  const lines = await recentLogLines(fileSystem, ['/log/push.jsonl', '/state/route.jsonl'], 3);
  assert.deepEqual(
    lines.map((line) => line.slice(7, 26)),
    ['2026-12-07T12:00:00', '2026-12-07T11:00:00', '2026-12-07T10:00:00'],
  );
  assert.deepEqual(await recentLogLines(fileSystem, ['/nowhere'], 5), []);
});

void test('摘要格式与旧版 printf 一致：非 github 主机带前缀、stage 非 done 才显示、命中最多列 3 条', () => {
  const line = JSON.stringify({
    ts: '2026-12-07T10:00:00',
    route: 'gateway',
    verdict: 'block',
    host: 'github.com',
    repo: 'halo/demo',
    stage: 'scan',
    commits: 2,
    hit: ['a', 'b', 'c', 'd'],
    reason: 'x',
  });
  assert.equal(
    formatLogLine(line),
    '2026-12-07T10:00:00  gateway block halo/demo  stage=scan  commits=2  hits=4 (a; b; c)  x',
  );
  assert.equal(
    formatLogLine('{"ts":"t","route":"pass","host":"gitlab.com","repo":"g/r","stage":"done"}'),
    't  pass          gitlab.com/g/r',
  );
  assert.equal(formatLogLine('not json'), undefined);
});
