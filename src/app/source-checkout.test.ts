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
      kind: 'git',
      isLauncher: true,
    });
  }
});

void test('已装版本：读配置的 source，须是不经链接的目录且含 .git', async () => {
  assert.deepEqual(await resolve({ '/src/.git': DIRECTORY }, `${BASE}source = /src\n`), {
    ok: true,
    path: '/src',
    kind: 'git',
    isLauncher: false,
  });
});

const PACKAGE_JSON = '{ "name": "gitgator", "version": "1.2.3" }';
const RELEASE_JSON = '{}';

function resolvePackage(
  entries: Readonly<Record<string, MemoryPathEntry>>,
  files: Readonly<Record<string, string>>,
  config: string | undefined,
): ReturnType<typeof resolveSourceCheckout> {
  return resolveSourceCheckout(
    {
      inspector: new MemoryPathInspector(entries),
      fileSystem: new MemoryFileSystem({
        ...files,
        ...(config === undefined ? {} : { [CONFIG]: config }),
      }),
    },
    LAUNCHER,
    CONFIG,
  );
}

void test('npm 包目录：package.json 的 name 是 gitgator 且带 release.json；launcher 所在或配置的 source 都认', async () => {
  const launcherPackage = await resolvePackage(
    { [`${LAUNCHER}/release.json`]: { kind: 'file' } },
    { [`${LAUNCHER}/package.json`]: PACKAGE_JSON, [`${LAUNCHER}/release.json`]: RELEASE_JSON },
    undefined,
  );
  assert.deepEqual(launcherPackage, {
    ok: true,
    path: LAUNCHER,
    kind: 'package',
    isLauncher: true,
  });
  const configured = await resolvePackage(
    { '/npm/gitgator': DIRECTORY, '/npm/gitgator/release.json': { kind: 'file' } },
    { '/npm/gitgator/package.json': PACKAGE_JSON },
    `${BASE}source = /npm/gitgator\n`,
  );
  assert.deepEqual(configured, {
    ok: true,
    path: '/npm/gitgator',
    kind: 'package',
    isLauncher: false,
  });
  // 名字不对（别的包）或没有 release.json（源码仓里的 package.json）都不算
  const otherName = await resolvePackage(
    { [`${LAUNCHER}/release.json`]: { kind: 'file' } },
    { [`${LAUNCHER}/package.json`]: '{ "name": "other" }' },
    BASE,
  );
  assert.equal(otherName.ok, false);
  const noRelease = await resolvePackage({}, { [`${LAUNCHER}/package.json`]: PACKAGE_JSON }, BASE);
  assert.equal(noRelease.ok, false);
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

void test('配置不合格（如写了这一版还不认识的键）：报哪一条，不当成没写 source', async () => {
  const result = await resolve(
    { '/src/.git': DIRECTORY },
    `${BASE}source = /src\nfuture_key = x\n`,
  );
  assert.deepEqual(result, {
    ok: false,
    issue: { code: 'configInvalid', issues: [{ code: 'unknownKey', line: 5, key: 'future_key' }] },
  });
});
