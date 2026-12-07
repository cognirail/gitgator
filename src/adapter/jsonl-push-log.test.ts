import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { formatLocalTime, JsonlPushLog, type ErrorSink } from './jsonl-push-log.ts';

const CLOCK = (): Date => new Date(2026, 11, 7, 9, 5, 3);
const ROTATE_ABOVE = 5 * 1024 * 1024;

async function withDirectory(body: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), 'gitgator-log-'));
  try {
    await body(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function collectInto(errors: string[]): ErrorSink {
  return (message) => {
    errors.push(message);
  };
}

void test('一行一条 JSON，ts 是第一个键，其余键按字典序', async () => {
  await withDirectory(async (directory) => {
    const file = path.join(directory, 'push.jsonl');
    const errors: string[] = [];
    await new JsonlPushLog(file, CLOCK, collectInto(errors)).append({
      verdict: 'allow',
      ref: ['refs/heads/main'],
      commits: 2,
    });
    const line = await readFile(file, 'utf8');
    assert.equal(
      line,
      `{"ts":"${formatLocalTime(CLOCK())}","commits":2,"ref":["refs/heads/main"],"verdict":"allow"}\n`,
    );
    assert.match(line, /^\{"ts":"2026-12-07T09:05:03[+-]\d{4}"/);
    assert.deepEqual(errors, []);
  });
});

void test('超过 5 MB 先轮转成 .1 再写', async () => {
  await withDirectory(async (directory) => {
    const file = path.join(directory, 'push.jsonl');
    await writeFile(file, 'x'.repeat(ROTATE_ABOVE + 1));
    await new JsonlPushLog(file, CLOCK, collectInto([])).append({ verdict: 'deny' });
    const rotated = await stat(`${file}.1`);
    assert.equal(rotated.size, ROTATE_ABOVE + 1);
    assert.match(await readFile(file, 'utf8'), /"verdict":"deny"/);
  });
});

void test('写失败只报一行，不抛', async () => {
  await withDirectory(async (directory) => {
    const errors: string[] = [];
    const file = path.join(directory, 'missing', 'push.jsonl');
    await new JsonlPushLog(file, CLOCK, collectInto(errors)).append({ verdict: 'allow' });
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? '', /^\[gitgator\] log /);
  });
});
