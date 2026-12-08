// 第 4 步：内存账号目录、真文件系统（临时目录，不改属主）、真 visudo 与 git；以网关账号执行用 env -i 代替 sudo。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { NodeFileSystem } from '../adapter/node-file-system.ts';
import { NodePathInspector } from '../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../adapter/node-release-store.ts';
import { GATEWAY_ACCOUNT } from '../domain/gateway-account.ts';
import type { PathInspector, PathStatus } from '../port/path-inspector.ts';
import { GIT } from '../testing/git-fixture.ts';
import { MemoryAccountDirectory } from '../testing/memory-account-directory.ts';
import { MemoryCheckLog } from '../testing/memory-check-log.ts';

import { InstallStepFour, type StepFourPaths } from './install-step-four.ts';

const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** 测试进程建的目录属主是自己：把家目录的 uid 报成网关账号的 uid（生产由 setOwner 改） */
class GatewayOwnedHome implements PathInspector {
  private readonly inner = new NodePathInspector();
  private readonly home: string;
  uid = 400;

  constructor(home: string) {
    this.home = home;
  }

  async status(target: string): Promise<PathStatus | undefined> {
    const status = await this.inner.status(target);
    return status !== undefined && target === this.home ? { ...status, uid: this.uid } : status;
  }

  realPath(target: string): Promise<string | undefined> {
    return this.inner.realPath(target);
  }

  list(directory: string): Promise<readonly string[]> {
    return this.inner.list(directory);
  }

  isExecutable(target: string): Promise<boolean> {
    return this.inner.isExecutable(target);
  }
}

interface World {
  readonly paths: StepFourPaths;
  readonly accounts: MemoryAccountDirectory;
  readonly inspector: GatewayOwnedHome;
  readonly step: InstallStepFour;
  readonly checkLog: MemoryCheckLog;
}

function world(used: Iterable<number> = []): World {
  const root = mkdtempSync(path.join(tmpdir(), 'gitgator-step4-'));
  roots.push(root);
  const paths: StepFourPaths = {
    entry: path.join(root, 'libexec', 'gitgator'),
    sudoersFile: path.join(root, 'sudoers.d', 'gitgator'),
    logDirectory: path.join(root, 'log', 'gitgator'),
    state: path.join(root, 'state'),
    home: path.join(root, 'Users', 'gitgator'),
    git: GIT,
    gitPath: '/usr/bin:/bin',
  };
  mkdirSync(paths.entry, { recursive: true });
  writeFileSync(path.join(paths.entry, 'gitgator-serve'), '');
  mkdirSync(path.dirname(paths.sudoersFile));
  mkdirSync(path.dirname(paths.home));
  const accounts = new MemoryAccountDirectory(used);
  const inspector = new GatewayOwnedHome(paths.home);
  const checkLog = new MemoryCheckLog();
  const step = new InstallStepFour({
    paths,
    accounts,
    inspector,
    fileSystem: new NodeFileSystem(),
    store: new NodeReleaseStore(false),
    runner: new NodeProcessRunner(),
    asGateway: ['/usr/bin/env', '-i', `HOME=${paths.home}`, `PATH=${paths.gitPath}`],
    sudoersNote: (user): string => `${user} 只能免密调用网关`,
    checkLog,
    now: (): Date => new Date('2026-12-07T00:00:00Z'),
  });
  return { paths, accounts, inspector, step, checkLog };
}

void test('首装：建账号（读回核对每个属性）、家目录 700、sudoers、credential helper、日志目录、完成标记', async () => {
  const w = world([400]);
  w.inspector.uid = 401;
  const outcome = await w.step.run('mac');
  assert.deepEqual(outcome, { kind: 'done', isAccountCreated: true, uniqueId: 401 });
  assert.deepEqual(w.checkLog.lines(), [
    'ok invokerName',
    'ok entryInstalled',
    'ok gatewayAccount',
    'ok gatewayHome',
    'ok sudoers',
    'ok credentialHelper',
    'ok logDirectory',
    'ok stageMarker',
  ]);
  const record = w.accounts.accounts.get(GATEWAY_ACCOUNT.name);
  assert.ok(record !== undefined);
  assert.equal(record.get('UniqueID'), '401');
  assert.equal(record.get('Password'), '*');
  assert.equal(statSync(w.paths.home).mode & 0o777, 0o700);
  const sudoers = readFileSync(w.paths.sudoersFile, 'utf8');
  assert.ok(sudoers.startsWith('# gitGator：mac 只能免密调用网关\n'));
  assert.ok(sudoers.includes(`${w.paths.entry}/gitgator-serve receive *`));
  assert.equal(statSync(w.paths.sudoersFile).mode & 0o777, 0o440);
  const gitconfig = readFileSync(path.join(w.paths.home, '.gitconfig'), 'utf8');
  assert.match(gitconfig, /helper = \n/);
  assert.ok(gitconfig.includes(`helper = store --file=${w.paths.home}/.git-credentials`));
  assert.equal(statSync(w.paths.logDirectory).mode & 0o777, 0o755);
  assert.equal(
    readFileSync(path.join(w.paths.state, 'stage4'), 'utf8'),
    '2026-12-07T00:00:00.000Z\n',
  );
});

void test('重跑：账号已是本工具建的就沿用，配置照修，helper 不叠加', async () => {
  const w = world();
  const first = await w.step.run('mac');
  assert.equal(first.kind, 'done');
  const again = await w.step.run('mac');
  assert.deepEqual(again, { kind: 'done', isAccountCreated: false, uniqueId: 400 });
  const gitconfig = readFileSync(path.join(w.paths.home, '.gitconfig'), 'utf8');
  assert.equal(gitconfig.split('store --file=').length, 2);
});

void test('拒绝：调用者名不合格、入口还没装、同名外来账号、家目录已存在、读回不符、外来 sudoers、家目录属主不对', async () => {
  const bad = world();
  assert.deepEqual(await bad.step.run('root'), {
    kind: 'refused',
    issue: { code: 'badInvoker', user: 'root' },
  });

  const noEntry = world();
  rmSync(path.join(noEntry.paths.entry, 'gitgator-serve'));
  const missing = await noEntry.step.run('mac');
  assert.equal(missing.kind === 'refused' && missing.issue.code, 'entryMissing');

  const foreign = world();
  await foreign.accounts.create(GATEWAY_ACCOUNT.name);
  await foreign.accounts.set(GATEWAY_ACCOUNT.name, 'RealName', 'Someone');
  const taken = await foreign.step.run('mac');
  assert.equal(taken.kind === 'refused' && taken.issue.code, 'foreignAccount');

  const homeExists = world();
  mkdirSync(homeExists.paths.home);
  const exists = await homeExists.step.run('mac');
  assert.equal(exists.kind === 'refused' && exists.issue.code, 'homeExists');

  const mismatch = world();
  mismatch.accounts.corrupt = (key, value): string => (key === 'UserShell' ? '/bin/sh' : value);
  const wrong = await mismatch.step.run('mac');
  assert.deepEqual(wrong.kind === 'refused' && wrong.issue, {
    code: 'attributeMismatch',
    key: 'UserShell',
  });

  const foreignSudoers = world();
  writeFileSync(foreignSudoers.paths.sudoersFile, 'mac ALL=(ALL) ALL\n');
  const kept = await foreignSudoers.step.run('mac');
  assert.equal(kept.kind === 'refused' && kept.issue.code, 'foreignSudoers');
  assert.equal(readFileSync(foreignSudoers.paths.sudoersFile, 'utf8'), 'mac ALL=(ALL) ALL\n');

  const owner = world();
  owner.inspector.uid = 501;
  const home = await owner.step.run('mac');
  assert.equal(home.kind === 'refused' && home.issue.code, 'homeUnexpected');
});
