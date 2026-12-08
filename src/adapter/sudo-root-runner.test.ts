import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { ADMIN_STARTED_MARK, AdminProtocolError } from '../domain/admin-protocol.ts';
import { CHECK_LINE_PREFIX } from '../domain/check-record.ts';
import {
  RootAuthenticationError,
  RootEntryBrokenError,
  RootEntryNotInstalledError,
} from '../port/root-runner.ts';
import { NodePathInspector } from './node-path-inspector.ts';
import { SudoRootRunner } from './sudo-root-runner.ts';

// 首行同 runAdmin：报启动
const ECHO_ENTRY = String.raw`
process.stderr.write('${ADMIN_STARTED_MARK}\n');
let stdin = '';
for await (const chunk of process.stdin) stdin += chunk;
process.stderr.write('${CHECK_LINE_PREFIX}{"key":"pushRoute","status":"ok","elapsedMs":5}\n');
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
const ENV_PROGRAM = '/usr/bin/env';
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
    installed: paths.installed,
    bootstrapEntry: path.join(paths.repository, 'src/entry/admin/activate.ts'),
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

/** 假 sudo：记下每次参数；auth-exit 非 0 时像真 sudo 那样报错退出、不跑命令；否则去掉 -k 照跑 */
const FAKE_SUDO = `#!/bin/sh
dir=$(/usr/bin/dirname "$0")
echo "$*" >> "$dir/sudo.log"
code=$(/bin/cat "$dir/auth-exit")
if [ "$code" != 0 ]; then
  echo "sudo: 3 incorrect password attempts" >&2
  exit "$code"
fi
[ "$1" = -k ] && shift
exec "$@"
`;

async function withFakeSudo(
  paths: { readonly repository: string; readonly installed: string },
  authExit: number,
): Promise<{ readonly runner: SudoRootRunner; readonly log: () => Promise<string[]> }> {
  const directory = path.dirname(paths.repository);
  const sudo = path.join(directory, 'fake-sudo');
  await writeFile(sudo, FAKE_SUDO, { mode: 0o755 });
  await writeFile(path.join(directory, 'auth-exit'), String(authExit));
  const runner = new SudoRootRunner({
    installed: paths.installed,
    bootstrapEntry: path.join(paths.repository, 'src/entry/admin/activate.ts'),
    currentNode: process.execPath,
    inspector: new NodePathInspector(),
    sudo,
  });
  const log = async (): Promise<string[]> => {
    const text = await readFile(path.join(directory, 'sudo.log'), 'utf8');
    return text
      .trimEnd()
      .split('\n')
      .map((line) => line.split(' ').slice(0, 2).join(' '));
  };
  return { runner, log };
}

void test('提权：一条 sudo [-k] <命令>；入口报启动才回调，启动行不转给 stderr，记录行转给 onCheck，其余照转', async () => {
  await withTree(async (paths) => {
    const { runner, log } = await withFakeSudo(paths, 0);
    const events: string[] = [];
    const result = await runner.run({
      entry: 'activate.ts',
      args: [],
      isFreshPassword: true,
      onAuthenticated: () => {
        events.push('authenticated');
      },
      onStderr: (text) => {
        events.push(`stderr ${text.trimEnd()}`);
      },
      onCheck: (record) => {
        events.push(`check ${record.status} ${record.key}`);
      },
    });
    assert.equal(result.line.kind, 'echo');
    assert.deepEqual(events, ['authenticated', 'check ok pushRoute', 'stderr progress']);
    await runner.run({
      entry: 'activate.ts',
      args: [],
      isFreshPassword: false,
      onStderr: (text) => {
        events.push(text);
      },
    });
    // 没给 onCheck：记录行照普通文字转出，不丢
    assert.ok(events.some((text) => text.startsWith(CHECK_LINE_PREFIX)));
    assert.deepEqual(await log(), [`-k ${ENV_PROGRAM}`, `${ENV_PROGRAM} -i`]);
  });
});

void test('提权：入口一直没报启动（sudo 没验过）抛 RootAuthenticationError，不回调，sudo 的报错照转', async () => {
  await withTree(async (paths) => {
    const { runner } = await withFakeSudo(paths, 1);
    const events: string[] = [];
    await assert.rejects(
      runner.run({
        entry: 'activate.ts',
        args: [],
        isFreshPassword: true,
        onAuthenticated: () => {
          events.push('authenticated');
        },
        onStderr: (text) => {
          events.push(text.trimEnd());
        },
      }),
      RootAuthenticationError,
    );
    assert.deepEqual(events, ['sudo: 3 incorrect password attempts']);
  });
});

void test('提权：已装的旧入口不报启动但有协议行，照常返回，只是不回调', async () => {
  await withTree(async (paths) => {
    await writeFile(
      path.join(paths.repository, 'src/entry/admin/activate.ts'),
      String.raw`process.stdout.write('{"kind":"activated"}\n');`,
    );
    const { runner } = await withFakeSudo(paths, 0);
    let isCalled = false;
    const result = await runner.run({
      entry: 'activate.ts',
      args: [],
      isFreshPassword: true,
      onAuthenticated: () => {
        isCalled = true;
      },
    });
    assert.equal(result.line.kind, 'activated');
    assert.equal(isCalled, false);
  });
});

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
