import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChainIssue } from '../domain/trust-chain.ts';
import { FakeProcessRunner } from '../testing/fake-process-runner.ts';
import { MemoryPathInspector, type MemoryPathEntry } from '../testing/memory-path-inspector.ts';

import { TrustChainVerifier, type ChainTargets } from './trust-chain-verifier.ts';

const LIBRARY = '/usr/local/libexec/gitgator';
const RUNTIME = `${LIBRARY}/runtime/node`;
const GIT = '/Library/Developer/CommandLineTools/usr/bin/git';
const EXEC_PATH = '/Library/Developer/CommandLineTools/usr/libexec/git-core';
const TARGETS: ChainTargets = { library: LIBRARY, runtime: RUNTIME, git: GIT };

const TRUSTED: Readonly<Record<string, MemoryPathEntry>> = {
  [`${LIBRARY}/conf`]: { mode: 0o644 },
  [`${LIBRARY}/policy`]: { kind: 'directory' },
  [`${LIBRARY}/policy/keywords`]: { mode: 0o644 },
  [`${LIBRARY}/runtime`]: { kind: 'directory' },
  [RUNTIME]: { mode: 0o755 },
  [GIT]: { mode: 0o755 },
  [`${EXEC_PATH}/git-remote-https`]: { mode: 0o755 },
  [`${EXEC_PATH}/git-credential-store`]: { mode: 0o755 },
  [`${EXEC_PATH}/git-receive-pack`]: { mode: 0o755 },
  [`${EXEC_PATH}/git-upload-pack`]: { mode: 0o755 },
};

function verifier(
  entries: Readonly<Record<string, MemoryPathEntry>>,
  runner = execPathRunner(),
): TrustChainVerifier {
  return new TrustChainVerifier(new MemoryPathInspector({ ...TRUSTED, ...entries }), runner);
}

function execPathRunner(): FakeProcessRunner {
  return new FakeProcessRunner([{ exitCode: 0, stdout: `${EXEC_PATH}\n` }]);
}

function codes(issues: readonly ChainIssue[]): readonly string[] {
  return issues.map((issue) => `${issue.code} ${'path' in issue ? issue.path : issue.git}`);
}

void test('全部 root 所有、不可写：没有问题', async () => {
  assert.deepEqual(await verifier({}).verify(TARGETS), []);
});

void test('安装目录里的文件属主不是 root', async () => {
  const issues = await verifier({
    [`${LIBRARY}/policy/keywords`]: { uid: 501, mode: 0o644 },
  }).verify(TARGETS);
  assert.deepEqual(codes(issues), [`writable ${LIBRARY}/policy/keywords`]);
});

void test('组可写只容 wheel；其他人可写一律不行', async () => {
  const wheel = await verifier({ [`${LIBRARY}/conf`]: { gid: 0, mode: 0o664 } }).verify(TARGETS);
  assert.deepEqual(wheel, []);
  const admin = await verifier({ [`${LIBRARY}/conf`]: { gid: 80, mode: 0o664 } }).verify(TARGETS);
  assert.deepEqual(codes(admin), [`writable ${LIBRARY}/conf`]);
  const other = await verifier({ [`${LIBRARY}/conf`]: { mode: 0o646 } }).verify(TARGETS);
  assert.deepEqual(codes(other), [`writable ${LIBRARY}/conf`]);
});

void test('安装目录里有链接就拒：链接能把校验过的名字指到别处', async () => {
  const issues = await verifier({
    [`${LIBRARY}/policy/allow`]: { kind: 'symlink', target: '/Users/agent/allow' },
  }).verify(TARGETS);
  assert.deepEqual(codes(issues), [`linkInLibrary ${LIBRARY}/policy/allow`]);
});

void test('git 解析到可写位置（转发壳指向 admin 可写的 Xcode）：报出且不执行 git', async () => {
  const xcodeGit = '/Applications/Xcode.app/Contents/Developer/usr/bin/git';
  const runner = execPathRunner();
  const issues = await verifier(
    {
      [GIT]: { kind: 'symlink', target: xcodeGit },
      '/Applications': { kind: 'directory', gid: 80, mode: 0o775 },
      [xcodeGit]: { mode: 0o755 },
    },
    runner,
  ).verify(TARGETS);
  assert.deepEqual(codes(issues), ['writable /Applications']);
  assert.deepEqual(runner.runs, []);
});

void test('前面的文件已报过的祖先，后面经过它的 git 同样不可信，不执行', async () => {
  const runner = execPathRunner();
  const issues = await verifier(
    { '/Library': { kind: 'directory', uid: 501, mode: 0o755 } },
    runner,
  ).verify({
    ...TARGETS,
    runtime: '/Library/node',
  });
  assert.ok(codes(issues).includes('writable /Library'));
  assert.deepEqual(runner.runs, []);
});

void test('git 的子程序缺失或可写', async () => {
  const issues = await verifier({
    [`${EXEC_PATH}/git-receive-pack`]: { uid: 501, mode: 0o755 },
  }).verify(TARGETS);
  assert.deepEqual(codes(issues), [`writable ${EXEC_PATH}/git-receive-pack`]);
});

void test('文件缺失', async () => {
  const issues = await verifier({}).verify({ ...TARGETS, runtime: `${LIBRARY}/runtime/missing` });
  assert.deepEqual(codes(issues), [`missing ${LIBRARY}/runtime/missing`]);
});

void test('git --exec-path 失败：报出，不猜子程序位置', async () => {
  const runner = new FakeProcessRunner([{ exitCode: 1, stdout: '' }]);
  const issues = await verifier({}, runner).verify(TARGETS);
  assert.deepEqual(codes(issues), [`execPathFailed ${GIT}`]);
  assert.deepEqual(
    runner.runs.map((run) => [run.command, ...run.args]),
    [[GIT, '--exec-path']],
  );
});

void test('固定入口要解析到正在运行的版本目录', async () => {
  const release = '/usr/local/libexec/gitgator-releases/0123456789abcdef';
  const runtime = `${release}/runtime/node`;
  const issues = await new TrustChainVerifier(
    new MemoryPathInspector({
      [LIBRARY]: { kind: 'symlink', target: release },
      [runtime]: { mode: 0o755 },
      [GIT]: { mode: 0o755 },
    }),
    new FakeProcessRunner([{ exitCode: 1, stdout: '' }]),
  ).verify({ library: release, entry: LIBRARY, runtime, git: GIT });
  assert.deepEqual(codes(issues), [`execPathFailed ${GIT}`]);
  const elsewhere = await verifier({}).verify({ ...TARGETS, entry: `${LIBRARY}-other` });
  assert.deepEqual(codes(elsewhere), [`entryElsewhere ${LIBRARY}-other`]);
});
