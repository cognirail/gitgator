import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryFileSystem } from '../testing/memory-file-system.ts';
import { MemoryPathInspector, type MemoryPathEntry } from '../testing/memory-path-inspector.ts';

import { resolveSourceCheckout } from './source-checkout.ts';

const LAUNCHER = '/usr/local/libexec/gitgator';
const CONFIG = '/h/.config/gitgator/config';
const BASE = 'login = halo\nowners = halo\nidentity = Halo <h@example.com>\n';
const DIRECTORY: MemoryPathEntry = { kind: 'directory' };

function resolve(
  entries: Readonly<Record<string, MemoryPathEntry>>,
  config: string | undefined,
): ReturnType<typeof resolveSourceCheckout> {
  return resolveSourceCheckout(
    {
      inspector: new MemoryPathInspector(entries),
      fileSystem: new MemoryFileSystem(config === undefined ? {} : { [CONFIG]: config }),
    },
    LAUNCHER,
    CONFIG,
  );
}

void test('launcher 所在仓有 .git（目录或 worktree 的文件）就用它', async () => {
  for (const git of [DIRECTORY, { kind: 'file' } as const]) {
    assert.deepEqual(await resolve({ [`${LAUNCHER}/.git`]: git }, undefined), {
      ok: true,
      path: LAUNCHER,
      isLauncher: true,
    });
  }
});

void test('已装版本：读配置的 source，须是不经链接的目录且含 .git', async () => {
  assert.deepEqual(await resolve({ '/src/.git': DIRECTORY }, `${BASE}source = /src\n`), {
    ok: true,
    path: '/src',
    isLauncher: false,
  });
});

void test('没有 source、source 不是 checkout、source 经链接：notSourceCheckout，带出该写哪个文件', async () => {
  const missing = await resolve({}, BASE);
  assert.deepEqual(missing, {
    ok: false,
    issue: { code: 'notSourceCheckout', launcher: LAUNCHER, config: CONFIG },
  });
  const notCheckout = await resolve({ '/src/a': {} }, `${BASE}source = /src\n`);
  assert.equal(notCheckout.ok, false);
  const linked = await resolve(
    { '/link': { kind: 'symlink', target: '/src' }, '/src/.git': DIRECTORY },
    `${BASE}source = /link\n`,
  );
  assert.deepEqual(linked, {
    ok: false,
    issue: { code: 'notSourceCheckout', launcher: LAUNCHER, config: CONFIG, source: '/link' },
  });
  const viaLinkedParent = await resolve(
    { '/real/src/.git': DIRECTORY, '/up': { kind: 'symlink', target: '/real' } },
    `${BASE}source = /up/src\n`,
  );
  assert.equal(viaLinkedParent.ok, false);
});
