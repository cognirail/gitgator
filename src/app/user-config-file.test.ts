import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { FileSystem } from '../port/file-system.ts';
import { MemoryFileSystem } from '../testing/memory-file-system.ts';

import { loadUserConfig } from './user-config-file.ts';

const PATH = '/home/u/.config/gitgator/config';

void test('loadUserConfig parses an existing file', async () => {
  const fileSystem = new MemoryFileSystem({
    [PATH]: 'owners = a\nlogin = a\nidentity = A <a@example.com>\n',
  });
  const result = await loadUserConfig(fileSystem, PATH);
  assert.ok(result.ok);
});

void test('loadUserConfig reports a missing file separately from bad content', async () => {
  assert.deepEqual(await loadUserConfig(new MemoryFileSystem({}), PATH), {
    ok: false,
    missing: PATH,
  });
});

void test('loadUserConfig wraps other read errors with the path and keeps the cause', async () => {
  const cause = new Error('EACCES');
  const failing: FileSystem = {
    readText: () => Promise.reject(cause),
    readBytes: () => Promise.reject(cause),
    walk: () => Promise.reject(cause),
    makeDirectory: () => Promise.reject(cause),
    removeFile: () => Promise.reject(cause),
  };
  await assert.rejects(loadUserConfig(failing, PATH), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /config/);
    assert.equal(error.cause, cause);
    return true;
  });
});
