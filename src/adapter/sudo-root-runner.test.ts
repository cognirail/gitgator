import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { AdminProtocolError } from '../domain/admin-protocol.ts';
import { RootEntryBrokenError, RootEntryNotInstalledError } from '../port/root-runner.ts';
import { NodePathInspector } from './node-path-inspector.ts';
import { SudoRootRunner } from './sudo-root-runner.ts';

const ECHO_ENTRY = String.raw`
let stdin = '';
for await (const chunk of process.stdin) stdin += chunk;
process.stderr.write('progress\n');
process.stdout.write(JSON.stringify({
  kind: 'echo',
  stdin,
  args: process.argv.slice(2),
  file: import.meta.filename,
  hasPath: process.env.PATH !== undefined,
  hasHome: process.env.HOME !== undefined,
}) + '\n');
process.exitCode = 3;
`;
const TWO_LINES_ENTRY = String.raw`process.stdout.write('{"kind":"a"}\n{"kind":"b"}\n');`;

async function withTree(
  body: (paths: { readonly repository: string; readonly installed: string }) => Promise<void>,
): Promise<void> {
  // 子进程看到的是解析过链接的路径（macOS 的 /var → /private/var）
  const created = await mkdtemp(path.join(os.tmpdir(), 'gitgator-root-runner-'));
  const root = await realpath(created);
  try {
    const repository = path.join(root, 'repo');
    await mkdir(path.join(repository, 'src/entry/admin'), { recursive: true });
    await writeFile(path.join(repository, 'src/entry/admin/echo.ts'), ECHO_ENTRY);
    await writeFile(path.join(repository, 'src/entry/admin/activate.ts'), ECHO_ENTRY);
    await body({ repository, installed: path.join(root, 'libexec/gitgator') });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function runnerFor(paths: {
  readonly repository: string;
  readonly installed: string;
}): SudoRootRunner {
  return new SudoRootRunner({
    ...paths,
    currentNode: process.execPath,
    inspector: new NodePathInspector(),
    sudo: undefined,
  });
}

void test('没装过：activate 用本仓入口与当前 node，env -i 清空环境，秘密经 stdin，退出码原样', async () => {
  await withTree(async (paths) => {
    const result = await runnerFor(paths).run({
      entry: 'activate.ts',
      args: ['alice', 'prepare'],
      stdin: 'secret-from-stdin',
      isFreshPassword: true,
    });
    assert.equal(result.exitCode, 3);
    assert.deepEqual(result.line, {
      kind: 'echo',
      stdin: 'secret-from-stdin',
      args: ['alice', 'prepare'],
      file: path.join(paths.repository, 'src/entry/admin/activate.ts'),
      hasPath: false,
      hasHome: false,
    });
    await expectNotInstalled(runnerFor(paths));
  });
});

void test('装过（入口是链接）且部件齐：用版本目录里的 node 与入口；部件缺就抛，不退回本仓', async () => {
  await withTree(async (paths) => {
    const release = path.join(path.dirname(paths.installed), 'releases', 'r1');
    await mkdir(path.join(release, 'src/entry/admin'), { recursive: true });
    await symlink(release, paths.installed);
    await expectBroken(runnerFor(paths));
    await mkdir(path.join(release, 'runtime'));
    await symlink(process.execPath, path.join(release, 'runtime/node'));
    await expectBroken(runnerFor(paths));
    await writeFile(path.join(release, 'src/entry/admin/echo.ts'), ECHO_ENTRY);
    const result = await runnerFor(paths).run({
      entry: 'echo.ts',
      args: [],
      isFreshPassword: false,
    });
    // 子进程的 argv[1] 是解析过链接的路径
    assert.equal(result.line.file, path.join(release, 'src/entry/admin/echo.ts'));
  });
});

void test('旧版安装（入口是真目录）：只有 activate 用本仓入口迁移，其余 root 命令拒绝', async () => {
  await withTree(async (paths) => {
    await mkdir(path.join(paths.installed, 'conf'), { recursive: true });
    const result = await runnerFor(paths).run({
      entry: 'activate.ts',
      args: [],
      isFreshPassword: false,
    });
    assert.equal(result.line.file, path.join(paths.repository, 'src/entry/admin/activate.ts'));
    await expectNotInstalled(runnerFor(paths));
  });
});

async function expectNotInstalled(runner: SudoRootRunner): Promise<void> {
  await assert.rejects(
    runner.run({ entry: 'echo.ts', args: [], isFreshPassword: false }),
    RootEntryNotInstalledError,
  );
}

async function expectBroken(runner: SudoRootRunner): Promise<void> {
  await assert.rejects(
    runner.run({ entry: 'echo.ts', args: [], isFreshPassword: false }),
    RootEntryBrokenError,
  );
}

void test('stdout 不是恰好一行 JSON 抛协议错误；入口名带路径直接拒绝', async () => {
  await withTree(async (paths) => {
    const runner = runnerFor(paths);
    // 没装过时只有 activate 能跑：把它换成打两行的入口
    await writeFile(path.join(paths.repository, 'src/entry/admin/activate.ts'), TWO_LINES_ENTRY);
    await assert.rejects(
      runner.run({ entry: 'activate.ts', args: [], isFreshPassword: false }),
      AdminProtocolError,
    );
    await assert.rejects(
      runner.run({ entry: '../echo.ts', args: [], isFreshPassword: false }),
      /bare file name/,
    );
  });
});
