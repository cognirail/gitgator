// npm 包的内容：update 从包里导出的目录（与 git archive 同一份）、npm 跑的编译产物与启动器、install 读的 examples 都要在 files 里。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { ARCHIVED_DIRECTORIES, RELEASE_INFO_FILE } from './domain/release.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

interface Manifest {
  readonly files: readonly string[];
  readonly bin: Readonly<Record<string, string>>;
  readonly repository: { readonly url: string };
}

void test('package.json 的 files 带齐导出目录、dist、bin、examples 与 release.json；bin 指向 node 启动器', async () => {
  const manifest = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')) as Manifest;
  for (const entry of [...ARCHIVED_DIRECTORIES, 'dist', 'bin', 'examples', RELEASE_INFO_FILE]) {
    assert.ok(manifest.files.includes(entry), entry);
  }
  const launcher = manifest.bin.gitgator ?? '';
  assert.ok(manifest.files.includes(launcher.split('/', 1)[0] ?? ''), launcher);
  const text = await readFile(path.join(ROOT, launcher), 'utf8');
  assert.match(text, /^#!\/usr\/bin\/env node\n[\s\S]*'\.\.\/dist\/entry\/cli\/main\.js'/u);
  // trusted publishing 要求与 GitHub 仓一致
  assert.equal(manifest.repository.url, 'git+https://github.com/cognirail/gitgator.git');
});
