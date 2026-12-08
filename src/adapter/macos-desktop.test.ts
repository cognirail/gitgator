import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { FakeProcessRunner } from '../testing/fake-process-runner.ts';
import { MacosDesktop } from './macos-desktop.ts';

void test('编辑器：EDITOR 带参数经 sh 拉起并拿到文件路径；没设就 open -t 再等回车', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'gitgator-desktop-'));
  try {
    const file = path.join(directory, 'note with space.txt');
    await writeFile(file, 'old\n');
    const env = { PATH: '/usr/bin:/bin', EDITOR: String.raw`printf "%s\n" edited >` };
    const viaEditor = new MacosDesktop(new FakeProcessRunner([]), env, () => Promise.resolve());
    assert.equal(await viaEditor.editFile(file), true);
    assert.equal(await readFile(file, 'utf8'), 'edited\n');

    const failing = new MacosDesktop(new FakeProcessRunner([]), { EDITOR: 'false' }, () =>
      Promise.resolve(),
    );
    assert.equal(await failing.editFile(file), false);

    const runner = new FakeProcessRunner([{ exitCode: 0 }]);
    let waited = 0;
    const viaOpen = new MacosDesktop(runner, {}, () => {
      waited += 1;
      return Promise.resolve();
    });
    assert.equal(await viaOpen.editFile(file), true);
    assert.deepEqual(runner.runs[0]?.args, ['-t', file]);
    assert.equal(waited, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test('开网页按 open 的退出码判成败；清剪贴板给 pbcopy 空输入', async () => {
  const runner = new FakeProcessRunner([{ exitCode: 1 }, { exitCode: 0 }]);
  const desktop = new MacosDesktop(runner, {}, () => Promise.resolve());
  assert.equal(await desktop.openUrl('https://example.com/x'), false);
  await desktop.clearClipboard();
  assert.deepEqual(
    runner.runs.map((run) => [run.command, run.options.stdin]),
    [
      ['/usr/bin/open', undefined],
      ['/usr/bin/pbcopy', ''],
    ],
  );
});
