import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { NodeFileSystem } from '../adapter/node-file-system.ts';
import { NodePathInspector } from '../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../adapter/node-process-runner.ts';
import { ProcessCacheGit } from '../adapter/process-cache-git.ts';
import type { GatewayNotice } from '../domain/gateway-notice.ts';
import type { ChainIssue } from '../domain/trust-chain.ts';
import type { FetchOptions } from '../port/cache-git.ts';
import type { GithubApi, RepositoryLookup } from '../port/github-api.ts';
import { GIT, GitFixture } from '../testing/git-fixture.ts';

import { GatewayPolicy } from './gateway-policy.ts';
import { Serve, type ServeOutcome } from './serve.ts';

const fixtures: GitFixture[] = [];
after(() => {
  for (const fixture of fixtures) {
    fixture.remove();
  }
});

/** 记下拉取地址：macOS 文件系统不分大小写，地址大小写只能从这里核 */
class RecordingCacheGit extends ProcessCacheGit {
  readonly fetched: string[] = [];

  override fetch(
    repository: string,
    url: string,
    refspecs: readonly string[],
    options: FetchOptions,
  ): Promise<boolean> {
    this.fetched.push(url);
    return super.fetch(repository, url, refspecs, options);
  }
}

class FixedGithub implements GithubApi {
  private readonly lookup: RepositoryLookup;
  lookups = 0;

  constructor(lookup: RepositoryLookup) {
    this.lookup = lookup;
  }

  getRepository(): Promise<RepositoryLookup> {
    this.lookups++;
    return Promise.resolve(this.lookup);
  }

  getUser(): Promise<never> {
    return Promise.reject(new Error('not used'));
  }
}

interface World {
  readonly fixture: GitFixture;
  readonly home: string;
  readonly library: string;
  readonly cacheRoot: string;
  readonly upstreamRoot: string;
}

/** 本地 file:// 当 GitHub：upstream/<owner>/<repo>.git 是源仓的裸克隆 */
function newWorld(): World {
  const fixture = new GitFixture();
  fixtures.push(fixture);
  fixture.write('a.txt', 'hello\n');
  fixture.commit('init');
  const root = realpathSync(fixture.root);
  const home = path.join(root, 'home');
  const library = path.join(root, 'lib');
  mkdirSync(path.join(library, 'policy'), { recursive: true });
  mkdirSync(path.join(library, 'hooks'), { recursive: true });
  const policy = {
    owners: 'Halo\n',
    identity: 'x\n',
    keywords: '',
    allow: '',
    gitlab_hosts: 'code.example.com\n',
  };
  for (const [name, text] of Object.entries(policy)) {
    writeFileSync(path.join(library, 'policy', name), text);
  }
  writeFileSync(path.join(library, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 0\n');
  chmodSync(path.join(library, 'hooks', 'pre-receive'), 0o755);
  mkdirSync(home);
  const upstreamRoot = path.join(root, 'upstream');
  publish(fixture, upstreamRoot, 'Halo/demo');
  return {
    fixture,
    home,
    library,
    cacheRoot: path.join(home, 'repos', 'github.com'),
    upstreamRoot,
  };
}

function publish(fixture: GitFixture, upstreamRoot: string, slug: string): void {
  fixture.git('clone', '-q', '--bare', fixture.repository, path.join(upstreamRoot, `${slug}.git`));
}

interface Options {
  readonly lookup?: RepositoryLookup;
  readonly chain?: readonly ChainIssue[];
}

function serve(
  world: World,
  options: Options = {},
): { serve: Serve; github: FixedGithub; chainCalls: () => number; fetched: readonly string[] } {
  const github = new FixedGithub(
    options.lookup ?? { ok: true, isPrivate: true, parent: undefined, fullName: undefined },
  );
  let chainCalls = 0;
  const env = { ...world.fixture.env, HOME: world.home };
  const fileSystem = new NodeFileSystem();
  const git = new RecordingCacheGit(GIT, env, new NodeProcessRunner());
  return {
    serve: new Serve({
      config: {
        library: world.library,
        home: world.home,
        git: GIT,
        path: '/usr/bin:/bin',
        upstreamBase: `file://${world.upstreamRoot}/`,
        apiBase: 'http://127.0.0.1:9',
        isChainChecked: true,
        log: path.join(world.home, 'push.jsonl'),
        isServeViaSudo: false,
        security: '/usr/bin/security',
        gitlabUpstreamBase: 'https://',
        gitlabApiBase: 'https://',
      },
      verifyChain: (): Promise<readonly ChainIssue[]> => {
        chainCalls++;
        return Promise.resolve(options.chain ?? []);
      },
      inspector: new NodePathInspector(),
      fileSystem,
      git,
      gitlabGit: new ProcessCacheGit(GIT, env, new NodeProcessRunner()),
      github,
      policy: new GatewayPolicy(path.join(world.library, 'policy'), fileSystem),
      sleep: (): Promise<void> => Promise.resolve(),
    }),
    github,
    chainCalls: (): number => chainCalls,
    fetched: git.fetched,
  };
}

function refusal(outcome: ServeOutcome): GatewayNotice {
  assert.ok(outcome.kind === 'refuse', outcome.kind);
  const [notice] = outcome.notices;
  assert.ok(notice !== undefined);
  return notice;
}

function cacheGit(world: World, ...args: string[]): string {
  return world.fixture.git('-C', path.join(world.cacheRoot, 'halo/demo.git'), ...args);
}

void test('首次推送：建缓存仓、钉 hooksPath、HEAD 跟上游默认分支、拉到 GitHub 当前 refs', async () => {
  const world = newWorld();
  const served = serve(world);
  const outcome = await served.serve.run(['receive', 'github.com/Halo/demo.git']);
  assert.ok(outcome.kind === 'receivePack');
  assert.deepEqual(served.fetched, [`file://${world.upstreamRoot}/Halo/demo.git`]);
  assert.equal(outcome.repositoryPath, path.join(world.cacheRoot, 'halo/demo.git'));
  assert.deepEqual(outcome.hookEnv, { GITGATOR_SLUG: 'halo/demo', GITGATOR_NAME: 'Halo/demo' });
  assert.deepEqual(outcome.notices, []);
  assert.equal(
    cacheGit(world, 'config', '--get', 'core.hooksPath'),
    path.join(world.library, 'hooks'),
  );
  assert.equal(cacheGit(world, 'symbolic-ref', 'HEAD'), 'refs/heads/main');
  assert.equal(
    cacheGit(world, 'rev-parse', 'refs/heads/main'),
    world.fixture.git('rev-parse', 'HEAD'),
  );
});

void test('fork 仓：上游分支进 refs/upstream/*；上游拉不到就清空并提示', async () => {
  const world = newWorld();
  publish(world.fixture, world.upstreamRoot, 'Parent/demo');
  const forked = serve(world, {
    lookup: { ok: true, isPrivate: false, parent: 'Parent/demo', fullName: undefined },
  });
  const outcome = await forked.serve.run(['receive', 'github.com/Halo/demo']);
  assert.ok(outcome.kind === 'receivePack');
  assert.equal(
    cacheGit(world, 'for-each-ref', '--format=%(refname)', 'refs/upstream/'),
    'refs/upstream/main',
  );

  const gone = serve(world, {
    lookup: { ok: true, isPrivate: false, parent: 'Gone/demo', fullName: undefined },
  });
  const second = await gone.serve.run(['receive', 'github.com/Halo/demo']);
  assert.ok(second.kind === 'receivePack');
  assert.deepEqual(second.notices, [{ code: 'forkFetchFailed', parent: 'Gone/demo' }]);
  assert.equal(cacheGit(world, 'for-each-ref', 'refs/upstream/'), '');
});

void test('查不到仓信息：不豁免任何上游提交，提示后照常收推送', async () => {
  const world = newWorld();
  const outcome = await serve(world, { lookup: { ok: false, status: 403 } }).serve.run([
    'receive',
    'github.com/Halo/demo',
  ]);
  assert.ok(outcome.kind === 'receivePack');
  assert.deepEqual(outcome.notices, [
    { code: 'forkLookupFailed', slug: 'halo/demo', status: '403' },
  ]);
});

void test('owner 不在 owners 里就拒，不建任何目录', async () => {
  const world = newWorld();
  const notice = refusal(await serve(world).serve.run(['receive', 'github.com/Other/demo']));
  assert.deepEqual(notice, { code: 'target', issue: { code: 'ownerNotAllowed', owner: 'Other' } });
  assert.equal(await new NodePathInspector().status(path.join(world.home, 'repos')), undefined);
});

void test('仓标识不合格就拒', async () => {
  const world = newWorld();
  for (const raw of [
    'github.com/Halo/demo/x',
    'gitlab.com/Halo/demo',
    'github.com/Halo/',
    'github.com/Halo/.',
    'github.com/Halo/..',
    'github.com/Halo/..git',
  ]) {
    assert.equal(refusal(await serve(world).serve.run(['receive', raw])).code, 'target', raw);
  }
  assert.equal(await new NodePathInspector().status(path.join(world.home, 'repos')), undefined);
});

void test('点开头的仓名：照常建缓存仓', async () => {
  const world = newWorld();
  publish(world.fixture, world.upstreamRoot, 'Halo/.github');
  const served = serve(world);
  const outcome = await served.serve.run(['receive', 'github.com/Halo/.github']);
  assert.ok(outcome.kind === 'receivePack');
  assert.equal(outcome.repositoryPath, path.join(world.cacheRoot, 'halo/.github.git'));
  assert.deepEqual(outcome.hookEnv, {
    GITGATOR_SLUG: 'halo/.github',
    GITGATOR_NAME: 'Halo/.github',
  });
  assert.deepEqual(outcome.notices, []);
});

void test('缓存根是链接就拒', async () => {
  const world = newWorld();
  const elsewhere = path.join(world.fixture.root, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, path.join(world.home, 'repos'));
  const notice = refusal(await serve(world).serve.run(['receive', 'github.com/Halo/demo']));
  assert.deepEqual(notice, { code: 'cacheRootIsLink', path: path.join(world.home, 'repos') });
});

void test('缓存仓路径是指向别的仓的链接就拒', async () => {
  const world = newWorld();
  await serve(world).serve.run(['receive', 'github.com/Halo/demo']);
  publish(world.fixture, world.upstreamRoot, 'Halo/other');
  symlinkSync(
    path.join(world.cacheRoot, 'halo/demo.git'),
    path.join(world.cacheRoot, 'halo/other.git'),
  );
  const notice = refusal(await serve(world).serve.run(['receive', 'github.com/Halo/other']));
  assert.deepEqual(notice, { code: 'cachePathUnexpected', raw: 'github.com/Halo/other' });
});

void test('hooksPath 被改走就拒', async () => {
  const world = newWorld();
  await serve(world).serve.run(['receive', 'github.com/Halo/demo']);
  cacheGit(world, 'config', 'core.hooksPath', path.join(world.home, 'evil-hooks'));
  const notice = refusal(await serve(world).serve.run(['receive', 'github.com/Halo/demo']));
  assert.equal(notice.code, 'hooksNotPinned');
});

void test('从 GitHub 刷新失败就拒', async () => {
  const world = newWorld();
  publish(world.fixture, world.upstreamRoot, 'Halo/fresh');
  const first = await serve(world).serve.run(['receive', 'github.com/Halo/fresh']);
  assert.equal(first.kind, 'receivePack');
  renameSync(
    path.join(world.upstreamRoot, 'Halo/fresh.git'),
    path.join(world.upstreamRoot, 'Halo/moved.git'),
  );
  const notice = refusal(await serve(world).serve.run(['receive', 'github.com/Halo/fresh']));
  assert.deepEqual(notice, { code: 'refreshFailed', slug: 'halo/fresh', upstream: 'GitHub' });
});

void test('GitLab：主机不在 gitlab_hosts 按认不出拒，凭据文件里没有这台主机的令牌就拒，都不建缓存', async () => {
  const world = newWorld();
  const unknown = refusal(await serve(world).serve.run(['receive', 'other.example.com/a/b']));
  assert.equal(unknown.code, 'target');
  writeFileSync(
    path.join(world.home, '.gitlab-credentials'),
    'https://oauth2:x@other.example.com\n',
  );
  const missing = refusal(await serve(world).serve.run(['receive', 'code.example.com/a/b']));
  assert.deepEqual(missing, {
    code: 'gitlabTokenMissing',
    host: 'code.example.com',
    file: path.join(world.home, '.gitlab-credentials'),
  });
  assert.equal(await new NodePathInspector().status(path.join(world.home, 'repos')), undefined);
});

void test('执行链没过：任何模式都拒，不碰缓存、不问 GitHub', async () => {
  const world = newWorld();
  const failing = serve(world, { chain: [{ code: 'missing', path: '/x' }] });
  for (const mode of ['receive', 'visibility']) {
    assert.deepEqual(refusal(await failing.serve.run([mode, 'github.com/Halo/demo'])), {
      code: 'chainFailed',
    });
  }
  assert.equal(failing.chainCalls(), 2);
  assert.equal(failing.github.lookups, 0);
});

void test('pre-receive 启动器不可执行就拒', async () => {
  const world = newWorld();
  chmodSync(path.join(world.library, 'hooks', 'pre-receive'), 0o644);
  const notice = refusal(await serve(world).serve.run(['receive', 'github.com/Halo/demo']));
  assert.deepEqual(notice, { code: 'partMissing', part: 'hooks/pre-receive' });
});

void test('模式与参数个数严格匹配', async () => {
  const world = newWorld();
  const { serve: entry } = serve(world);
  assert.deepEqual(refusal(await entry.run(['push', 'x'])), { code: 'unknownMode', mode: 'push' });
  assert.deepEqual(refusal(await entry.run(['receive'])), {
    code: 'usageRepository',
    mode: 'receive',
  });
  assert.deepEqual(refusal(await entry.run(['visibility', 'a', 'b'])), {
    code: 'usageRepository',
    mode: 'visibility',
  });
});

void test('visibility 只读：返回可见性，不建缓存目录', async () => {
  const world = newWorld();
  const outcome = await serve(world).serve.run(['visibility', 'github.com/Halo/demo']);
  assert.deepEqual(outcome, { kind: 'visibility', visibility: 'private' });
  assert.equal(await new NodePathInspector().status(path.join(world.home, 'repos')), undefined);
});
