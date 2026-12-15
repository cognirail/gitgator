import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { GatewayConfig } from '../domain/gateway-config.ts';
import { isHealthy } from '../domain/gateway-check-report.ts';
import type { ChainIssue } from '../domain/trust-chain.ts';
import type { CacheGit } from '../port/cache-git.ts';
import type { GithubApi, UserLookup } from '../port/github-api.ts';
import type { GitlabTokenSelf } from '../port/gitlab-api.ts';
import { MemoryFileSystem } from '../testing/memory-file-system.ts';
import { MemoryPathInspector, type MemoryPathEntry } from '../testing/memory-path-inspector.ts';

import { GatewayCheck } from './gateway-check.ts';

const HOME = '/Users/gitgator';
const LIBRARY = '/usr/local/libexec/gitgator';
const HOOKS = `${LIBRARY}/hooks`;
const HEADER = `${HOME}/.gh-auth-header`;
const CONFIG: GatewayConfig = {
  library: LIBRARY,
  home: HOME,
  git: '/usr/bin/git',
  path: '/usr/bin:/bin',
  upstreamBase: 'https://github.com/',
  apiBase: 'https://api.github.com',
  isChainChecked: true,
  log: '/var/log/gitgator/push.jsonl',
  isServeViaSudo: true,
  security: '/usr/bin/security',
  gitlabUpstreamBase: 'https://',
  gitlabApiBase: 'https://',
};

/** 自检只读 hooksPath；其余操作被调用即测试失败 */
class FakeCacheGit implements CacheGit {
  private readonly hooks: ReadonlyMap<string, string>;
  readonly calls: string[] = [];

  constructor(hooks: Readonly<Record<string, string>>) {
    this.hooks = new Map(Object.entries(hooks));
  }

  hooksPath(repository: string): Promise<string | undefined> {
    this.calls.push(repository);
    return Promise.resolve(this.hooks.get(repository));
  }

  initBare(): Promise<boolean> {
    return Promise.reject(new Error('check must not write'));
  }

  remoteDefaultBranch(): Promise<string | undefined> {
    return Promise.reject(new Error('check must not use the network through git'));
  }

  setHead(): Promise<boolean> {
    return Promise.reject(new Error('check must not write'));
  }

  fetch(): Promise<boolean> {
    return Promise.reject(new Error('check must not fetch'));
  }

  listRefs(): Promise<readonly string[] | undefined> {
    return Promise.reject(new Error('not used'));
  }

  deleteRefs(): Promise<boolean> {
    return Promise.reject(new Error('check must not write'));
  }
}

interface Setup {
  readonly entries?: Readonly<Record<string, MemoryPathEntry>>;
  readonly hooks?: Readonly<Record<string, string>>;
  readonly users?: Readonly<Record<string, UserLookup>>;
  readonly chain?: readonly ChainIssue[];
  readonly gitlab?: Readonly<Record<string, GitlabTokenSelf>>;
}

const OK_USER: UserLookup = { ok: true, scopes: 'repo, workflow' };

function check(setup: Setup): {
  check: GatewayCheck;
  fileSystem: MemoryFileSystem;
  git: FakeCacheGit;
  asked: string[];
} {
  const entries = { [HEADER]: {}, ...setup.entries };
  const fileSystem = new MemoryFileSystem(
    Object.fromEntries(Object.keys(entries).map((file) => [file, ''])),
  );
  const git = new FakeCacheGit(setup.hooks ?? {});
  const asked: string[] = [];
  const users: Readonly<Record<string, UserLookup>> = { [HEADER]: OK_USER, ...setup.users };
  const githubWith = (file: string): GithubApi => ({
    getRepository: () => Promise.reject(new Error('not used')),
    getUser: (): Promise<UserLookup> => {
      asked.push(file);
      return Promise.resolve(users[file] ?? { ok: false, status: 'network' });
    },
  });
  return {
    check: new GatewayCheck({
      config: CONFIG,
      verifyChain: (): Promise<readonly ChainIssue[]> => Promise.resolve(setup.chain ?? []),
      inspector: new MemoryPathInspector(entries),
      fileSystem,
      git: git,
      githubWith,
      gitlabHosts: (): Promise<readonly string[]> =>
        Promise.resolve(Object.keys(setup.gitlab ?? {})),
      gitlabTokenSelf: (host): Promise<GitlabTokenSelf> =>
        Promise.resolve(setup.gitlab?.[host] ?? { kind: 'missing' }),
    }),
    fileSystem,
    git,
    asked,
  };
}

const REPOSITORY = `${HOME}/repos/github.com/halo/demo.git`;

void test('全部正常', async () => {
  const { check: gateway } = check({
    entries: { [REPOSITORY]: { kind: 'directory' } },
    hooks: { [REPOSITORY]: HOOKS },
  });
  const report = await gateway.run();
  assert.deepEqual(report, {
    kind: 'complete',
    repositoryCount: 1,
    unpinnedRepositories: [],
    token: 'ok',
    pendingRevoke: 0,
    gitlabTokens: [],
  });
  assert.equal(isHealthy(report), true);
});

void test('执行链没过：只报这一条，不跑 git、不带凭据联网', async () => {
  const {
    check: gateway,
    git,
    asked,
  } = check({
    entries: { [REPOSITORY]: { kind: 'directory' } },
    chain: [{ code: 'missing', path: '/x' }],
  });
  const report = await gateway.run();
  assert.deepEqual(report, { kind: 'chainFailed', issues: [{ code: 'missing', path: '/x' }] });
  assert.deepEqual(git.calls, []);
  assert.deepEqual(asked, []);
  assert.equal(isHealthy(report), false);
});

void test('hooksPath 没钉住的缓存仓逐个列出；不是 .git 目录的条目不算', async () => {
  const other = `${HOME}/repos/github.com/halo/other.git`;
  const { check: gateway } = check({
    entries: {
      [REPOSITORY]: { kind: 'directory' },
      [other]: { kind: 'directory' },
      [`${HOME}/repos/github.com/halo/notes.txt`]: {},
    },
    hooks: { [REPOSITORY]: HOOKS, [other]: `${HOME}/evil-hooks` },
  });
  const report = await gateway.run();
  assert.ok(report.kind === 'complete');
  assert.equal(report.repositoryCount, 2);
  assert.deepEqual(report.unpinnedRepositories, ['github.com/halo/other.git']);
});

void test('写令牌：头文件不在、认证失败、scope 不对', async () => {
  const noHeader = new GatewayCheck({
    config: CONFIG,
    verifyChain: (): Promise<readonly ChainIssue[]> => Promise.resolve([]),
    inspector: new MemoryPathInspector({}),
    fileSystem: new MemoryFileSystem({}),
    git: new FakeCacheGit({}),
    githubWith: (): never => {
      throw new Error('must not ask GitHub without a header');
    },
    gitlabHosts: (): Promise<readonly string[]> => Promise.resolve([]),
    gitlabTokenSelf: (): never => {
      throw new Error('no GitLab hosts');
    },
  });
  const absent = await noHeader.run();
  assert.ok(absent.kind === 'complete');
  assert.equal(absent.token, 'missing');

  const rejected = await check({ users: { [HEADER]: { ok: false, status: 401 } } }).check.run();
  assert.ok(rejected.kind === 'complete');
  assert.equal(rejected.token, 'rejected');

  const scoped = await check({ users: { [HEADER]: { ok: true, scopes: 'repo' } } }).check.run();
  assert.ok(scoped.kind === 'complete');
  assert.equal(scoped.token, 'wrongScopes');
});

void test('待吊销的旧令牌：401 才删记录，其余（含网络错误）都按仍有效计数', async () => {
  const revoked = `${HOME}/pending-revoke/old1.header`;
  const alive = `${HOME}/pending-revoke/old2.header`;
  const offline = `${HOME}/pending-revoke/old3.header`;
  const { check: gateway, fileSystem } = check({
    entries: { [revoked]: {}, [alive]: {}, [offline]: {}, [`${HOME}/pending-revoke/readme`]: {} },
    users: { [revoked]: { ok: false, status: 401 }, [alive]: OK_USER },
  });
  const report = await gateway.run();
  assert.ok(report.kind === 'complete');
  assert.equal(report.pendingRevoke, 2);
  assert.equal(fileSystem.hasFile(revoked), false);
  assert.equal(fileSystem.hasFile(alive), true);
  assert.equal(fileSystem.hasFile(offline), true);
});

function found(scopes: readonly string[], isActive = true): GitlabTokenSelf {
  return { kind: 'found', isActive, scopes };
}

void test('GitLab 写令牌：每个 gitlab_hosts 主机各判一次，scope 必须恰为 read_api, write_repository 且未停用', async () => {
  const report = await check({
    gitlab: {
      'a.example.com': found(['write_repository', 'read_api']),
      'b.example.com': found(['api', 'read_api', 'write_repository']),
      'c.example.com': found(['read_api', 'write_repository'], false),
      'd.example.com': { kind: 'missing' },
      'e.example.com': { kind: 'rejected' },
    },
  }).check.run();
  assert.ok(report.kind === 'complete');
  assert.deepEqual(report.gitlabTokens, [
    { host: 'a.example.com', state: 'ok' },
    { host: 'b.example.com', state: 'wrongScopes' },
    { host: 'c.example.com', state: 'rejected' },
    { host: 'd.example.com', state: 'missing' },
    { host: 'e.example.com', state: 'rejected' },
  ]);
  assert.equal(isHealthy(report), false);
});
