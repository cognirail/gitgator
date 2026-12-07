// 生产 adapter 的集成测试：真文件系统（临时目录）与真子进程（当前 node）。
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { FileNotFoundError } from '../port/file-system.ts';
import { OutputLimitError } from '../port/process-runner.ts';
import { MemoryFileSystem } from '../testing/memory-file-system.ts';

import { NodeFileSystem } from './node-file-system.ts';
import { NodeProcessRunner } from './node-process-runner.ts';

let root = '';

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'gitgator-test-'));
  await mkdir(path.join(root, 'b/c'), { recursive: true });
  await writeFile(path.join(root, 'a.txt'), 'hello');
  await writeFile(path.join(root, 'b/c/d.txt'), 'x');
  await symlink('a.txt', path.join(root, 'link'));
});

after(async () => {
  await rm(root, { recursive: true, force: true });
});

void test('NodeFileSystem reads text and maps ENOENT to FileNotFoundError', async () => {
  const fileSystem = new NodeFileSystem();
  assert.equal(await fileSystem.readText(path.join(root, 'a.txt')), 'hello');
  await assert.rejects(fileSystem.readText(path.join(root, 'missing')), FileNotFoundError);
});

void test('walk of a missing directory throws FileNotFoundError in both the real and the memory file system', async () => {
  await assert.rejects(new NodeFileSystem().walk(path.join(root, 'missing')), FileNotFoundError);
  await assert.rejects(new MemoryFileSystem({ '/a/x': '1' }).walk('/b'), FileNotFoundError);
});

void test('NodeFileSystem walks recursively, sorted, without following links', async () => {
  assert.deepEqual(await new NodeFileSystem().walk(root), [
    { path: 'a.txt', kind: 'file' },
    { path: 'b', kind: 'directory' },
    { path: 'b/c', kind: 'directory' },
    { path: 'b/c/d.txt', kind: 'file' },
    { path: 'link', kind: 'symlink' },
  ]);
});

void test('NodeProcessRunner passes stdin, captures output and exit code', async () => {
  const script =
    'process.stdin.pipe(process.stdout); process.stderr.write("e"); process.exitCode = 3;';
  const result = await new NodeProcessRunner().run(process.execPath, ['-e', script], {
    stdin: 'in',
    timeoutMs: 10_000,
  });
  assert.equal(result.exitCode, 3);
  assert.equal(result.stdout, 'in');
  assert.deepEqual([...result.stdoutBytes], [...Buffer.from('in')]);
  assert.equal(result.stderr, 'e');
  assert.equal(result.timedOut, false);
});

void test('NodeProcessRunner kills the child and rejects when output exceeds the cap', async () => {
  await assert.rejects(
    new NodeProcessRunner().run(
      process.execPath,
      ['-e', 'process.stdout.write("x".repeat(1024 * 1024))'],
      { timeoutMs: 10_000, maxOutputBytes: 1024 },
    ),
    OutputLimitError,
  );
});

void test('NodeProcessRunner reports the exit of a child that never reads a large stdin', async () => {
  const result = await new NodeProcessRunner().run(process.execPath, ['-e', 'process.exit(4)'], {
    stdin: 'x'.repeat(4 * 1024 * 1024),
    timeoutMs: 10_000,
  });
  assert.equal(result.exitCode, 4);
});

void test('NodeProcessRunner kills the child at the deadline', async () => {
  const result = await new NodeProcessRunner().run(
    process.execPath,
    ['-e', 'setTimeout(() => {}, 60_000)'],
    {
      timeoutMs: 200,
    },
  );
  assert.equal(result.timedOut, true);
  assert.equal(result.exitCode, undefined);
});

void test('NodeProcessRunner rejects when the program cannot start', async () => {
  await assert.rejects(
    new NodeProcessRunner().run(path.join(root, 'no-such-program'), [], { timeoutMs: 1000 }),
    /cannot start/,
  );
});
