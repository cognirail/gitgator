import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { GatewayNotice } from '../domain/gateway-notice.ts';
import { parseGitlabProject } from '../domain/gitlab.ts';
import type { GitObject } from '../domain/scan/git-object.ts';
import type { GatewayGit, PushResult } from '../port/gateway-git.ts';
import type { GithubApi, RepositoryLookup } from '../port/github-api.ts';
import type { ObjectListing, ObjectSource } from '../port/object-source.ts';
import { MemoryFileSystem } from '../testing/memory-file-system.ts';

import { GatewayPolicy } from './gateway-policy.ts';
import { PreReceive, type PreReceiveOutcome } from './pre-receive.ts';
import { PushScanner } from './push-scanner.ts';

const ZERO = '0'.repeat(40);
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const BLOB = 'c'.repeat(40);
const IDENTITY = 'Halo <halo@example.invalid>';
const POLICY_DIRECTORY = '/policy';
const UPSTREAM = 'https://github.com/halo/demo.git';

class FakeGatewayGit implements GatewayGit {
  snapshots: (string | undefined)[];
  identities: string | undefined = `bbbbbbb\u{1F}${IDENTITY}\u{1F}${IDENTITY}\n`;
  pushResult: PushResult = { exitCode: 0, output: 'Done\n' };
  readonly pushes: { leases: readonly string[]; refspecs: readonly string[] }[] = [];

  constructor(snapshots: (string | undefined)[]) {
    this.snapshots = snapshots;
  }

  listRemoteRefs(): Promise<string | undefined> {
    return Promise.resolve(this.snapshots.shift());
  }

  listNewCommitIdentities(): Promise<string | undefined> {
    return Promise.resolve(this.identities);
  }

  push(_url: string, leases: readonly string[], refspecs: readonly string[]): Promise<PushResult> {
    this.pushes.push({ leases, refspecs });
    return Promise.resolve(this.pushResult);
  }
}

/** 一次推送只新增一个 blob */
class SingleBlobSource implements ObjectSource {
  private readonly body: string;

  constructor(body: string) {
    this.body = body;
  }

  filterExistingCommits(oids: readonly string[]): Promise<readonly string[]> {
    return Promise.resolve(oids);
  }

  listNewObjects(): Promise<ObjectListing> {
    return Promise.resolve({ objects: [{ oid: BLOB, path: 'notes.txt' }], boundary: [] });
  }

  readObjects(queries: readonly string[]): Promise<readonly (GitObject | undefined)[]> {
    return Promise.resolve(
      queries.map((query) =>
        query === BLOB ? { oid: BLOB, type: 'blob', body: this.body } : undefined,
      ),
    );
  }

  readLfsObject(): Promise<Uint8Array | undefined> {
    return Promise.resolve(undefined);
  }
}

class FixedGithub implements GithubApi {
  private readonly lookup: RepositoryLookup;

  constructor(lookup: RepositoryLookup) {
    this.lookup = lookup;
  }

  getRepository(): Promise<RepositoryLookup> {
    return Promise.resolve(this.lookup);
  }

  getUser(): Promise<never> {
    return Promise.reject(new Error('not used'));
  }
}

interface Setup {
  readonly git?: FakeGatewayGit;
  readonly body?: string;
  readonly policy?: Readonly<Record<string, string>>;
  readonly lookup?: RepositoryLookup;
}

const DEFAULT_POLICY = { identity: `${IDENTITY}\n`, keywords: 'projectx\n', allow: '' };

function preReceive(setup: Setup): { gateway: PreReceive; git: FakeGatewayGit } {
  const git = setup.git ?? new FakeGatewayGit([`${OLD}\trefs/heads/main\n`]);
  const files = Object.fromEntries(
    Object.entries(setup.policy ?? DEFAULT_POLICY).map(([name, text]) => [
      `${POLICY_DIRECTORY}/${name}`,
      text,
    ]),
  );
  const gateway = new PreReceive({
    git,
    scanner: new PushScanner(new SingleBlobSource(setup.body ?? 'hello\n')),
    github: new FixedGithub(
      setup.lookup ?? { ok: true, isPrivate: false, parent: undefined, fullName: undefined },
    ),
    policy: new GatewayPolicy(POLICY_DIRECTORY, new MemoryFileSystem(files)),
    sleep: (): Promise<void> => Promise.resolve(),
    now: (): number => 0,
  });
  return { gateway, git };
}

function run(
  gateway: PreReceive,
  input = `${OLD} ${NEW} refs/heads/main\n`,
): Promise<PreReceiveOutcome> {
  return gateway.run({ slug: 'halo/demo', displayName: 'Halo/demo', upstreamUrl: UPSTREAM, input });
}

function onlyNotice(outcome: PreReceiveOutcome): GatewayNotice {
  assert.equal(outcome.notices.length, 1);
  const [notice] = outcome.notices;
  assert.ok(notice !== undefined);
  return notice;
}

void test('空输入直接放行且不写日志', async () => {
  const outcome = await run(preReceive({}).gateway, '\n');
  assert.deepEqual(outcome, { isAllowed: true, notices: [], audit: undefined });
});

void test('输入格式不对拒推', async () => {
  const outcome = await run(preReceive({}).gateway, 'garbage\n');
  assert.equal(outcome.isAllowed, false);
  assert.equal(onlyNotice(outcome).code, 'receiveInputInvalid');
});

void test('一路通过：带租约原子转推，日志记 allow 与 forward=ok', async () => {
  const { gateway, git } = preReceive({});
  const outcome = await run(gateway);
  assert.equal(outcome.isAllowed, true);
  assert.deepEqual(git.pushes, [
    { leases: [`--force-with-lease=refs/heads/main:${OLD}`], refspecs: [`${NEW}:refs/heads/main`] },
  ]);
  const { audit } = outcome;
  assert.ok(audit !== undefined);
  assert.equal(audit.verdict, 'allow');
  assert.equal(audit.stage, 'done');
  assert.equal(audit.forward, 'ok');
  assert.equal(audit.commits, 1);
  assert.equal(audit.vis, 'public');
});

/** 转推时 git 进程起不来（比如超时被杀后抛错） */
class ThrowingPushGit extends FakeGatewayGit {
  override push(): Promise<PushResult> {
    return Promise.reject(new Error('spawn failed'));
  }
}

void test('中途抛错按拒推，审计照写并停在出错那一段', async () => {
  const git = new ThrowingPushGit([`${OLD}\trefs/heads/main\n`]);
  const outcome = await run(preReceive({ git }).gateway);
  assert.equal(outcome.isAllowed, false);
  assert.deepEqual(onlyNotice(outcome), { code: 'unexpectedError', detail: 'spawn failed' });
  assert.equal(outcome.audit?.verdict, 'deny');
  assert.equal(outcome.audit.stage, 'forward');
});

void test('读不到 GitHub 快照拒推，不转推', async () => {
  const { gateway, git } = preReceive({ git: new FakeGatewayGit([undefined]) });
  const outcome = await run(gateway);
  assert.equal(onlyNotice(outcome).code, 'snapshotFailed');
  assert.equal(git.pushes.length, 0);
});

void test('基线落后于 GitHub 拒推，日志停在 snapshot', async () => {
  const { gateway, git } = preReceive({
    git: new FakeGatewayGit([`${'d'.repeat(40)}\trefs/heads/main\n`]),
  });
  const outcome = await run(gateway);
  const notice = onlyNotice(outcome);
  assert.ok(notice.code === 'lease');
  assert.equal(notice.issue.code, 'staleBase');
  assert.equal(outcome.audit?.stage, 'snapshot');
  assert.equal(git.pushes.length, 0);
});

void test('提交身份不符拒推', async () => {
  const git = new FakeGatewayGit([`${OLD}\trefs/heads/main\n`]);
  git.identities = `bbbbbbb\u{1F}Other <o@example.invalid>\u{1F}${IDENTITY}\n`;
  const outcome = await run(preReceive({ git }).gateway);
  const notice = onlyNotice(outcome);
  assert.ok(notice.code === 'identityMismatch');
  assert.deepEqual(notice.lines, [`bbbbbbb | Other <o@example.invalid> | ${IDENTITY}`]);
  assert.equal(git.pushes.length, 0);
});

void test('规则文件缺失按不可用拒推，不当成空规则', async () => {
  const outcome = await run(
    preReceive({ policy: { identity: `${IDENTITY}\n`, allow: '' } }).gateway,
  );
  const notice = onlyNotice(outcome);
  assert.ok(notice.code === 'policyUnreadable');
  assert.equal(notice.file, `${POLICY_DIRECTORY}/keywords`);
});

void test('关键字表只有注释、身份为空都按部件缺失拒推，不转推', async () => {
  const cases = [
    { policy: { ...DEFAULT_POLICY, keywords: '# 只有注释\n\n' }, part: 'policy/keywords' },
    { policy: { ...DEFAULT_POLICY, identity: '\n' }, part: 'policy/identity' },
  ];
  for (const { policy, part } of cases) {
    const { gateway, git } = preReceive({ policy });
    const outcome = await run(gateway);
    assert.deepEqual(onlyNotice(outcome), { code: 'partMissing', part }, part);
    assert.equal(git.pushes.length, 0);
  }
});

void test('公开仓命中关键字拒推：日志只记类别不记词，给 allow 建议', async () => {
  const { gateway, git } = preReceive({ body: 'ship ProjectX today\n' });
  const outcome = await run(gateway);
  const notice = onlyNotice(outcome);
  assert.ok(notice.code === 'scanBlocked');
  assert.equal(notice.verdict.repository, 'github.com/Halo/demo');
  assert.equal(notice.verdict.hits.length, 1);
  assert.equal(notice.verdict.suggestions.length, 1);
  assert.deepEqual(outcome.audit?.hit, ['keyword notes.txt (cccccccc):1']);
  assert.equal(git.pushes.length, 0);
});

void test('私有仓不查关键字', async () => {
  const outcome = await run(
    preReceive({
      body: 'ship ProjectX today\n',
      lookup: { ok: true, isPrivate: true, parent: undefined, fullName: undefined },
    }).gateway,
  );
  assert.equal(outcome.isAllowed, true);
});

void test('可见性拿不到按公开扫', async () => {
  const outcome = await run(
    preReceive({ body: 'ProjectX\n', lookup: { ok: false, status: 'network' } }).gateway,
  );
  assert.equal(onlyNotice(outcome).code, 'scanBlocked');
  assert.equal(outcome.audit?.vis, 'unknown');
});

void test('私有仓里的密钥格式照样拦，命中原文打码', async () => {
  const fakeKey = `AKIA${'Q'.repeat(16)}`;
  const outcome = await run(
    preReceive({
      body: `key=${fakeKey}\n`,
      lookup: { ok: true, isPrivate: true, parent: undefined, fullName: undefined },
    }).gateway,
  );
  const notice = onlyNotice(outcome);
  assert.ok(notice.code === 'scanBlocked');
  assert.equal(notice.verdict.hits[0]?.match, 'mock_aws_masked');
});

void test('ref 名本身是密钥时，审计里的 ref 也打码', async () => {
  const fakeKey = `AKIA${'Q'.repeat(16)}`;
  const outcome = await run(preReceive({}).gateway, `${ZERO} ${NEW} refs/heads/${fakeKey}\n`);
  assert.equal(outcome.isAllowed, false);
  const logged = JSON.stringify(outcome.audit?.ref);
  assert.match(logged, /^\["refs\/heads\/[^"]+"\]$/);
  assert.ok(!logged.includes(fakeKey), logged);
});

void test('GitHub 明确拒收：拒推，记 forward=rejected', async () => {
  const git = new FakeGatewayGit([`${OLD}\trefs/heads/main\n`]);
  git.pushResult = { exitCode: 1, output: '!\trefs/heads/main\t[remote rejected]\nDone\n' };
  const outcome = await run(preReceive({ git }).gateway);
  assert.equal(onlyNotice(outcome).code, 'upstreamRejected');
  assert.equal(outcome.audit?.forward, 'rejected');
});

void test('转推结果不明但读回已生效：放行，记 ok-readback', async () => {
  const git = new FakeGatewayGit([`${OLD}\trefs/heads/main\n`, `${NEW}\trefs/heads/main\n`]);
  git.pushResult = { exitCode: 128, output: 'fatal: connection reset\n' };
  const outcome = await run(preReceive({ git }).gateway);
  assert.equal(outcome.isAllowed, true);
  assert.equal(outcome.audit?.forward, 'ok-readback');
});

void test('转推结果不明且读回未生效：拒推，提示状态未知', async () => {
  const git = new FakeGatewayGit([`${OLD}\trefs/heads/main\n`, `${OLD}\trefs/heads/main\n`]);
  git.pushResult = { exitCode: 128, output: 'fatal: connection reset\n' };
  const outcome = await run(preReceive({ git }).gateway);
  assert.equal(onlyNotice(outcome).code, 'forwardUnknown');
  assert.equal(outcome.audit?.stage, 'readback');
});

void test('转推结果不明且读回也失败：拒推', async () => {
  const git = new FakeGatewayGit([`${OLD}\trefs/heads/main\n`, undefined]);
  git.pushResult = { exitCode: 128, output: '' };
  const outcome = await run(preReceive({ git }).gateway);
  assert.equal(onlyNotice(outcome).code, 'readbackFailed');
});

void test('新建分支时 GitHub 上已存在同名 ref 拒推', async () => {
  const outcome = await run(preReceive({}).gateway, `${ZERO} ${NEW} refs/heads/main\n`);
  const notice = onlyNotice(outcome);
  assert.ok(notice.code === 'lease');
  assert.equal(notice.issue.code, 'refAlreadyExists');
});

const GITLAB_PROJECT = parseGitlabProject('code.example.com', 'team/app');
const GITLAB_POLICY = { ...DEFAULT_POLICY, deny_tags: '' };

function runGitlab(gateway: PreReceive): Promise<PreReceiveOutcome> {
  assert.ok(GITLAB_PROJECT !== undefined);
  return gateway.run({
    slug: GITLAB_PROJECT.slug,
    displayName: GITLAB_PROJECT.path,
    upstreamUrl: 'https://code.example.com/team/app.git',
    input: `${OLD} ${NEW} refs/heads/main\n`,
    gitlab: { project: GITLAB_PROJECT, pushOptions: ['merge_request.create'] },
  });
}

void test('GitLab：数新提交失败即拒推，不按 0 继续转推', async () => {
  const git = new FakeGatewayGit([`${OLD}\trefs/heads/main\n`]);
  git.identities = undefined;
  const outcome = await runGitlab(preReceive({ git, policy: GITLAB_POLICY }).gateway);
  assert.deepEqual(onlyNotice(outcome), { code: 'identityLogFailed', ref: 'refs/heads/main' });
  assert.equal(git.pushes.length, 0);
});

void test('GitLab：回传给推送者的 remote: 行与拒收原文都打码', async () => {
  const fakeKey = `AKIA${'Q'.repeat(16)}`;
  const git = new FakeGatewayGit([`${OLD}\trefs/heads/main\n`]);
  git.pushResult = {
    exitCode: 0,
    output: `remote: View merge request: https://code.example.com/team/app/-/merge_requests/1\nremote: ${fakeKey}\nDone\n`,
  };
  const allowed = await runGitlab(preReceive({ git, policy: GITLAB_POLICY }).gateway);
  assert.equal(allowed.isAllowed, true);
  assert.match(allowed.relay ?? '', /merge_requests\/1/);
  assert.ok(!(allowed.relay ?? '').includes(fakeKey), allowed.relay);

  const rejecting = new FakeGatewayGit([`${OLD}\trefs/heads/main\n`]);
  rejecting.pushResult = {
    exitCode: 1,
    output: `!\trefs/heads/main\t[remote rejected] protected-branch ${fakeKey}\n`,
  };
  const refused = await runGitlab(preReceive({ git: rejecting, policy: GITLAB_POLICY }).gateway);
  const notice = onlyNotice(refused);
  assert.ok(notice.code === 'upstreamRejected');
  assert.match(notice.output, /protected-branch/);
  assert.ok(!notice.output.includes(fakeKey), notice.output);

  const unknown = new FakeGatewayGit([`${OLD}\trefs/heads/main\n`, `${OLD}\trefs/heads/main\n`]);
  unknown.pushResult = { exitCode: 128, output: `fatal: connection-reset ${fakeKey}\n` };
  const unsettled = await runGitlab(preReceive({ git: unknown, policy: GITLAB_POLICY }).gateway);
  const unknownNotice = onlyNotice(unsettled);
  assert.ok(unknownNotice.code === 'forwardUnknown');
  assert.match(unknownNotice.output, /connection-reset/);
  assert.ok(!unknownNotice.output.includes(fakeKey), unknownNotice.output);
});
