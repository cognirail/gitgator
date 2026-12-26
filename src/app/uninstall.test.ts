// uninstall：真文件系统（临时目录）与真 git；以你的账号执行用 env -i 代替 sudo。security 不碰真钥匙串：
// 包一层子进程替身，只拦 /usr/bin/security。网关账号用内存账号目录，家目录的 uid 报成系统段。
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { NodeFileSystem } from '../adapter/node-file-system.ts';
import { NodeLinkReader } from '../adapter/node-link-reader.ts';
import { NodePathInspector } from '../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../adapter/node-release-store.ts';
import { ProcessUserGitConfig } from '../adapter/process-user-git-config.ts';
import { accountAttributes, GATEWAY_ACCOUNT } from '../domain/gateway-account.ts';
import { SUDOERS_MARK } from '../domain/sudoers.ts';
import { hasFailure, type UninstallReportRow } from '../domain/uninstall-plan.ts';
import type { AccountRemoval } from '../port/account-removal.ts';
import type { PathInspector, PathStatus } from '../port/path-inspector.ts';
import type { ProcessRunner, RunOptions, RunResult } from '../port/process-runner.ts';
import { GIT } from '../testing/git-fixture.ts';
import { MemoryAccountDirectory } from '../testing/memory-account-directory.ts';

import { UserShell } from './canary-user.ts';
import {
  Uninstall,
  type UninstallDependencies,
  type UninstallPaths,
  type WriteTokenState,
} from './uninstall.ts';

const roots: string[] = [];
const GATEWAY_UID = 450;
const RELEASE = '0123456789abcdef-Ab12Cd';
const ROUTES = ['git@', 'http://', 'https://', 'ssh://']
  .map((prefix) => `[url "gitgator::${prefix}"]\n\tpushInsteadOf = ${prefix}\n`)
  .join('');
const USER_SECTION = '[user]\n\tname = Halo\n';

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** 测试进程建的目录属主是自己：把网关家目录报成系统段 uid */
class GatewayHomeInspector implements PathInspector {
  private readonly inner = new NodePathInspector();
  private readonly home: string;

  constructor(home: string) {
    this.home = home;
  }

  async status(target: string): Promise<PathStatus | undefined> {
    const status = await this.inner.status(target);
    return status !== undefined && target === this.home ? { ...status, uid: GATEWAY_UID } : status;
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

/** 只拦 security：按预设退出码逐次应答，其余交给真子进程 */
class KeychainStub implements ProcessRunner {
  private readonly inner = new NodeProcessRunner();
  readonly codes: number[];
  readonly calls: string[] = [];

  constructor(codes: readonly number[]) {
    this.codes = [...codes];
  }

  run(command: string, args: readonly string[], options: RunOptions): Promise<RunResult> {
    const index = args.indexOf('/usr/bin/security');
    if (index === -1) {
      return this.inner.run(command, args, options);
    }
    this.calls.push(args[index + 1] ?? '');
    const exitCode = this.codes.shift() ?? 44;
    return Promise.resolve({
      exitCode,
      stdout: '',
      stdoutBytes: new Uint8Array(),
      stderr: '',
      timedOut: false,
    });
  }
}

class MemoryRemoval implements AccountRemoval {
  private readonly accounts: MemoryAccountDirectory;
  isBroken = false;

  constructor(accounts: MemoryAccountDirectory) {
    this.accounts = accounts;
  }

  delete(name: string): Promise<void> {
    if (this.isBroken) {
      return Promise.reject(new Error('dscl failed'));
    }
    this.accounts.accounts.delete(name);
    this.accounts.used.delete(GATEWAY_UID);
    return Promise.resolve();
  }
}

interface World {
  readonly paths: UninstallPaths;
  readonly accounts: MemoryAccountDirectory;
  readonly removal: MemoryRemoval;
  readonly keychain: KeychainStub;
  uninstall(overrides?: Partial<UninstallDependencies>): Uninstall;
}

async function ownAccount(accounts: MemoryAccountDirectory): Promise<void> {
  await accounts.create(GATEWAY_ACCOUNT.name);
  for (const [key, value] of accountAttributes(GATEWAY_UID)) {
    await accounts.set(GATEWAY_ACCOUNT.name, key, value);
  }
  accounts.used.add(GATEWAY_UID);
}

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** 装好的样子：新布局入口链接、一个版本目录、helper 链接、sudoers、状态、日志、网关家目录、你家目录下的文件 */
async function world(keychainCodes: readonly number[] = [0, 0, 0, 44]): Promise<World> {
  const root = mkdtempSync(path.join(tmpdir(), 'gitgator-uninstall-'));
  roots.push(root);
  const userHome = path.join(root, 'home');
  const paths: UninstallPaths = {
    layout: {
      entry: path.join(root, 'libexec', 'gitgator'),
      releases: path.join(root, 'libexec', 'gitgator-releases'),
      state: path.join(root, 'db', 'gitgator'),
      links: ['git-remote-gitgator', 'gitgator', 'gh-read'].map((name) =>
        path.join(root, 'bin', name),
      ),
    },
    sudoersFile: path.join(root, 'sudoers.d', 'gitgator'),
    logDirectory: path.join(root, 'log', 'gitgator'),
    gatewayHome: path.join(root, 'Users', 'gitgator'),
    userHome,
    gitconfig: path.join(userHome, '.gitconfig'),
    routeLogDirectory: path.join(userHome, '.local', 'state', 'gitgator'),
    userConfigDirectory: path.join(userHome, '.config', 'gitgator'),
  };
  const release = path.join(paths.layout.releases, RELEASE);
  for (const link of paths.layout.links) {
    write(path.join(release, path.basename(link)), '');
  }
  symlinkSync(release, paths.layout.entry);
  mkdirSync(path.join(root, 'bin'));
  for (const link of paths.layout.links) {
    symlinkSync(`${paths.layout.entry}/${path.basename(link)}`, link);
  }
  write(paths.sudoersFile, `${SUDOERS_MARK}note\n`);
  write(path.join(paths.layout.state, 'stage7'), 'x\n');
  write(path.join(paths.logDirectory, 'push.jsonl'), '{}\n');
  write(path.join(paths.logDirectory, 'push.jsonl.1'), '{}\n');
  write(path.join(paths.gatewayHome, '.git-credentials'), 'x\n');
  write(path.join(paths.gatewayHome, '.gh-auth-header'), 'x\n');
  write(path.join(paths.routeLogDirectory, 'route.jsonl'), '{}\n');
  write(path.join(paths.userConfigDirectory, 'config'), 'login = halo\n');
  write(path.join(userHome, '.gitgator-probe-allow'), '');
  write(path.join(userHome, '.gitgator-probe-deny'), '');
  write(`${paths.gitconfig}.gitgator-backup`, USER_SECTION);
  write(paths.gitconfig, `${USER_SECTION}${ROUTES}`);
  const accounts = new MemoryAccountDirectory();
  await ownAccount(accounts);
  const removal = new MemoryRemoval(accounts);
  const keychain = new KeychainStub(keychainCodes);
  const temporary = path.join(root, 'tmp');
  mkdirSync(temporary);
  const asUser = [
    '/usr/bin/env',
    '-i',
    `HOME=${userHome}`,
    'PATH=/usr/bin:/bin',
    'GIT_CONFIG_NOSYSTEM=1',
    `TMPDIR=${temporary}`,
  ];
  return {
    paths,
    accounts,
    removal,
    keychain,
    uninstall: (overrides = {}): Uninstall =>
      new Uninstall({
        paths,
        isDryRun: false,
        isPurge: false,
        inspector: new GatewayHomeInspector(paths.gatewayHome),
        links: new NodeLinkReader(),
        store: new NodeReleaseStore(false),
        fileSystem: new NodeFileSystem(),
        shell: new UserShell(keychain, asUser),
        gitConfigFor: (file) =>
          new ProcessUserGitConfig({ git: GIT, file, runner: keychain, prefix: asUser, env: {} }),
        readRouteItems: () => [],
        accounts,
        removal,
        checkWriteTokens: () => Promise.resolve('revoked'),
        ...overrides,
      }),
  };
}

/** 写令牌一项 dry-run 不查，其余逐项比 id、动作、原因 */
function plan(rows: readonly UninstallReportRow[]): string[][] {
  return rows
    .filter((row) => row.id !== 'writeToken')
    .map((row) => [row.id, row.action, row.reason]);
}

function actions(rows: readonly UninstallReportRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((row) => [row.id, `${row.action}:${row.reason}`]));
}

void test('新布局全部是本工具的：逐项删除，gitconfig 只删改写、备份相同即删，没有失败', async () => {
  const w = await world();
  const rows = await w.uninstall({ isPurge: true }).run();
  assert.equal(hasFailure(rows), false);
  assert.equal(readFileSync(w.paths.gitconfig, 'utf8'), USER_SECTION);
  for (const gone of [
    `${w.paths.gitconfig}.gitgator-backup`,
    path.join(w.paths.userHome, '.gitgator-probe-deny'),
    ...w.paths.layout.links,
    w.paths.layout.entry,
    w.paths.layout.releases,
    w.paths.layout.state,
    w.paths.sudoersFile,
    w.paths.logDirectory,
    w.paths.routeLogDirectory,
    w.paths.gatewayHome,
    w.paths.userConfigDirectory,
  ]) {
    assert.equal(existsSync(gone), false, gone);
  }
  assert.equal(w.accounts.accounts.has(GATEWAY_ACCOUNT.name), false);
  assert.deepEqual(w.keychain.calls, [
    'find-generic-password',
    'delete-generic-password',
    'delete-generic-password',
    'delete-generic-password',
  ]);
});

void test('dry-run 与真跑同一判据：除写令牌一项外报告逐行相同，且什么都没动', async () => {
  const dry = await world([0]);
  const planned = await dry.uninstall({ isDryRun: true, isPurge: true }).run();
  assert.equal(readFileSync(dry.paths.gitconfig, 'utf8'), `${USER_SECTION}${ROUTES}`);
  for (const link of dry.paths.layout.links) {
    assert.ok(existsSync(link), link);
  }
  assert.ok(existsSync(dry.paths.gatewayHome));
  assert.ok(dry.accounts.accounts.has(GATEWAY_ACCOUNT.name));
  assert.deepEqual(dry.keychain.calls, ['find-generic-password']);

  const real = await world();
  const done = await real.uninstall({ isPurge: true }).run();
  assert.deepEqual(plan(planned), plan(done));
});

void test('不是本工具的不碰：sudoers 无标记、helper 指别处、同名账号属性不符、入口链接指别处、版本目录里有别的', async () => {
  const w = await world();
  writeFileSync(w.paths.sudoersFile, 'someone else\n');
  const [helper, , ghRead] = w.paths.layout.links;
  assert.ok(helper !== undefined && ghRead !== undefined);
  rmSync(helper);
  symlinkSync('/opt/other/git-remote-gitgator', helper);
  rmSync(ghRead);
  writeFileSync(ghRead, 'not ours\n');
  rmSync(w.paths.layout.entry);
  symlinkSync('/opt/other', w.paths.layout.entry);
  mkdirSync(path.join(w.paths.layout.releases, 'mine'));
  await w.accounts.set(GATEWAY_ACCOUNT.name, 'RealName', 'Someone');
  const rows = await w.uninstall().run();
  const result = actions(rows);
  assert.equal(result.sudoers, 'skip:foreign');
  assert.equal(result['link:git-remote-gitgator'], 'skip:foreign');
  assert.equal(result['link:gitgator'], 'delete:own');
  assert.equal(result['link:gh-read'], 'skip:foreign');
  assert.equal(readFileSync(ghRead, 'utf8'), 'not ours\n');
  assert.equal(result.entry, 'skip:foreign');
  assert.equal(result[`release:${RELEASE}`], 'delete:own');
  assert.equal(result['release:mine'], 'skip:foreign');
  assert.equal(result.releases, 'keep:foreignEntries');
  assert.equal(result.gatewayAccount, 'skip:foreign');
  assert.equal(result.gatewayHomeDirectory, 'skip:foreignAccount');
  assert.equal(result['gatewayHome:.git-credentials'], 'skip:foreignAccount');
  assert.ok(existsSync(w.paths.sudoersFile));
  assert.ok(existsSync(path.join(w.paths.layout.releases, 'mine')));
  assert.ok(existsSync(w.paths.gatewayHome));
  assert.equal(result.userConfig, 'keep:noPurge');
});

void test('旧版布局：入口是含 gitgator-serve 与 conf 的真目录，整个删；没有版本目录', async () => {
  const w = await world();
  rmSync(w.paths.layout.entry);
  rmSync(w.paths.layout.releases, { recursive: true });
  write(path.join(w.paths.layout.entry, 'gitgator-serve'), '');
  write(path.join(w.paths.layout.entry, 'conf'), '');
  const result = actions(await w.uninstall().run());
  assert.equal(result.entry, 'delete:legacyLayout');
  assert.equal(result.releases, 'skip:absent');
  assert.equal(existsSync(w.paths.layout.entry), false);
});

void test('旧版 add 的仓快照不移植：有快照就整个状态目录留下，交给旧版卸载', async () => {
  const w = await world();
  write(path.join(w.paths.layout.state, 'repos', 'snap'), 'x\n');
  const result = actions(await w.uninstall().run());
  assert.equal(result.state, 'keep:legacySnapshots');
  assert.ok(existsSync(path.join(w.paths.layout.state, 'repos', 'snap')));
  assert.ok(existsSync(path.join(w.paths.layout.state, 'stage7')));
});

void test('写令牌没核到已撤销（还能用、核对出错）：只报这一项，什么都不删；撤销后重跑能删完', async () => {
  const w = await world();
  const unconfirmed: [UninstallDependencies['checkWriteTokens'], string][] = [
    [(): Promise<WriteTokenState> => Promise.resolve('live'), 'fail:notRevoked'],
    [(): Promise<WriteTokenState> => Promise.reject(new Error('EIO')), 'fail:EIO'],
  ];
  for (const [checkWriteTokens, expected] of unconfirmed) {
    const rows = await w.uninstall({ checkWriteTokens, isPurge: true }).run();
    assert.deepEqual(actions(rows), { writeToken: expected });
    assert.equal(readFileSync(w.paths.gitconfig, 'utf8'), `${USER_SECTION}${ROUTES}`);
    assert.deepEqual(w.keychain.calls, []);
    for (const kept of [
      w.paths.layout.entry,
      w.paths.sudoersFile,
      path.join(w.paths.gatewayHome, '.git-credentials'),
      w.paths.userConfigDirectory,
    ]) {
      assert.ok(existsSync(kept), kept);
    }
  }
  assert.equal(hasFailure(await w.uninstall().run()), false);
  assert.equal(existsSync(w.paths.layout.entry), false);
});

void test('某项失败接着做，但留下重跑要用的链接、固定入口与版本目录；修好后重跑能删完', async () => {
  const w = await world();
  w.removal.isBroken = true;
  const rows = await w.uninstall({ isPurge: true }).run();
  const result = actions(rows);
  assert.equal(result.gatewayAccount, 'fail:dscl failed');
  assert.equal(result.gatewayHomeDirectory, 'keep:accountNotDeleted');
  assert.ok(existsSync(w.paths.gatewayHome));
  assert.equal(result.sudoers, 'delete:own');
  assert.equal(result.userConfig, 'delete:purge');
  for (const id of ['link:gitgator', 'entry', `release:${RELEASE}`, 'releases']) {
    assert.equal(result[id], 'keep:neededForRerun', id);
  }
  // 经 PATH 链接 → 固定入口 → 版本目录还走得通
  assert.ok(w.paths.layout.links.every((link) => existsSync(link)));
  assert.ok(hasFailure(rows));

  w.removal.isBroken = false;
  assert.equal(hasFailure(await w.uninstall({ isPurge: true }).run()), false);
  for (const gone of [
    ...w.paths.layout.links,
    w.paths.layout.entry,
    w.paths.layout.releases,
    w.paths.gatewayHome,
  ]) {
    assert.equal(existsSync(gone), false, gone);
  }
});

void test('安装前没有 gitconfig：删完改写只剩空白就删掉 gitconfig 与 .absent 标记', async () => {
  const w = await world();
  rmSync(`${w.paths.gitconfig}.gitgator-backup`);
  write(`${w.paths.gitconfig}.gitgator-backup.absent`, '');
  writeFileSync(w.paths.gitconfig, ROUTES);
  const result = actions(await w.uninstall().run());
  assert.equal(result.emptyGitconfig, 'delete:createdByInstall');
  assert.equal(result.gitconfigBackup, 'delete:gitconfigAbsent');
  assert.equal(existsSync(w.paths.gitconfig), false);
  assert.equal(existsSync(`${w.paths.gitconfig}.gitgator-backup.absent`), false);
});

void test('gitconfig 在安装后被你改过：备份留下', async () => {
  const w = await world();
  writeFileSync(w.paths.gitconfig, `${USER_SECTION}[core]\n\teditor = vi\n${ROUTES}`);
  const result = actions(await w.uninstall().run());
  assert.equal(result.gitconfigBackup, 'keep:gitconfigChanged');
  assert.ok(existsSync(`${w.paths.gitconfig}.gitgator-backup`));
});
