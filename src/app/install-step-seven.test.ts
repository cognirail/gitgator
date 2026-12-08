// 第 7 步：真文件系统（临时目录）与真 git；以你的账号执行用 env -i 代替 sudo，HOME 指临时家目录。
// 上游用本地裸仓（file://，不在四个改写前缀内），它的 pre-receive 代替网关：含 key.txt 的推送打出与网关同格式的命中行并拒绝。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { NodeLinkReader } from '../adapter/node-link-reader.ts';
import { NodePathInspector } from '../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../adapter/node-release-store.ts';
import { ProcessUserGitConfig } from '../adapter/process-user-git-config.ts';
import { GIT } from '../testing/git-fixture.ts';
import { MemoryCheckLog } from '../testing/memory-check-log.ts';

import { UserShell } from './canary-user.ts';
import { InstallStepSeven, type StepSevenPaths } from './install-step-seven.ts';

const roots: string[] = [];

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

// 代替网关的另两条判据：提交身份必须是配置里的 identity；有 deny-delete 标记时拒绝删分支
const SCAN_HOOK = [
  '#!/bin/sh',
  'while read old new ref; do',
  '  if [ "$new" = 0000000000000000000000000000000000000000 ]; then',
  '    [ -e deny-delete ] && exit 1',
  '    continue',
  '  fi',
  '  who=$(git log -1 --format="%an <%ae>|%cn <%ce>" "$new")',
  '  if [ "$who" != "Halo <halo@example.com>|Halo <halo@example.com>" ]; then',
  '    echo "identity $who" >&2',
  '    exit 1',
  '  fi',
  '  if git cat-file -e "$new:key.txt" 2>/dev/null; then',
  // 同真网关 pre-receive 的命中行格式
  '    echo "  key.txt (0000000):1  secret:aws  AKIA***" >&2',
  '    exit 1',
  '  fi',
  'done',
  '',
].join('\n');

interface World {
  readonly root: string;
  readonly paths: StepSevenPaths;
  readonly upstream: string;
  readonly step: () => InstallStepSeven;
  readonly checkLog: MemoryCheckLog;
}

function seedUpstream(root: string, env: Record<string, string>): string {
  const upstream = path.join(root, 'remotes', 'halo', 'canary.git');
  execFileSync(GIT, ['init', '-q', '--bare', '-b', 'main', upstream], { env });
  const seed = path.join(root, 'seed');
  execFileSync(GIT, ['clone', '-q', upstream, seed], { env });
  writeFileSync(path.join(seed, 'README.md'), 'seed\n');
  const commit = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
  execFileSync(GIT, ['-C', seed, 'add', 'README.md'], { env });
  execFileSync(GIT, ['-C', seed, ...commit, 'commit', '-q', '-m', 'seed'], { env });
  execFileSync(GIT, ['-C', seed, 'push', '-q', 'origin', 'HEAD:main'], { env });
  writeFileSync(path.join(upstream, 'hooks', 'pre-receive'), SCAN_HOOK, { mode: 0o755 });
  return upstream;
}

function world(): World {
  const root = mkdtempSync(path.join(tmpdir(), 'gitgator-step7-'));
  roots.push(root);
  const home = path.join(root, 'home');
  const temporary = path.join(root, 'tmp');
  mkdirSync(home);
  mkdirSync(temporary);
  const env = { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const upstream = seedUpstream(root, env);
  const paths: StepSevenPaths = {
    entry: path.join(root, 'libexec', 'gitgator'),
    links: ['git-remote-gitgator', 'gitgator', 'gh-read'].map((name) =>
      path.join(root, 'bin', name),
    ),
    state: path.join(root, 'state'),
    userHome: home,
    gitconfig: path.join(home, '.gitconfig'),
    userConfig: path.join(home, '.config', 'gitgator', 'config'),
    upstreamBase: `file://${path.join(root, 'remotes')}/`,
    git: GIT,
  };
  mkdirSync(paths.state);
  writeFileSync(path.join(paths.state, 'stage6'), 'x\n');
  writeFileSync(path.join(home, '.gitgator-probe-deny'), '');
  mkdirSync(path.dirname(paths.userConfig), { recursive: true });
  writeFileSync(
    paths.userConfig,
    'owners = halo\nlogin = halo\nidentity = Halo <halo@example.com>\ncanary = halo/canary\n',
  );
  const runner = new NodeProcessRunner();
  const checkLog = new MemoryCheckLog();
  const asUser = [
    '/usr/bin/env',
    '-i',
    ...Object.entries(env).map(([k, v]) => `${k}=${v}`),
    `TMPDIR=${temporary}`,
  ];
  return {
    root,
    paths,
    upstream,
    step: (): InstallStepSeven =>
      new InstallStepSeven({
        paths,
        inspector: new NodePathInspector(),
        links: new NodeLinkReader(),
        store: new NodeReleaseStore(false),
        shell: new UserShell(runner, asUser),
        gitConfig: new ProcessUserGitConfig({
          git: GIT,
          file: paths.gitconfig,
          runner,
          prefix: asUser,
          env: {},
        }),
        checkLog,
        now: (): Date => new Date('2026-12-07T00:00:00Z'),
      }),
    checkLog,
  };
}

function gitconfigOf(paths: StepSevenPaths): string {
  return readFileSync(paths.gitconfig, 'utf8');
}

function upstreamReferences(upstream: string): string {
  return execFileSync(GIT, ['-C', upstream, 'for-each-ref', '--format=%(refname) %(objectname)'], {
    encoding: 'utf8',
  });
}

void test('正常路径：建链接、留 .absent、四条改写、闸门过、写标记；重跑不动链接也不再备份', async () => {
  const { paths, upstream, step, checkLog } = world();
  const referencesBefore = upstreamReferences(upstream);
  const outcome = await step().run();
  assert.deepEqual(outcome, {
    kind: 'done',
    isLinkCreated: true,
    isBackupTaken: true,
    leftBranches: [],
  });
  assert.deepEqual(checkLog.lines(), [
    'ok previousStage',
    'ok probeMarker',
    'ok loginCanary',
    'ok helperLinks',
    'ok gitconfigBackup',
    'ok pushRoute',
    'ok gateClone',
    'ok gatePush',
    'ok gateSecretBlocked',
    'ok stageMarker',
  ]);
  // 探针以配置身份提交（钩子校验）、只推一次性分支并删掉：上游引用与推送前完全相同
  assert.equal(upstreamReferences(upstream), referencesBefore);
  for (const link of paths.links) {
    assert.equal(readlinkSync(link), `${paths.entry}/${path.basename(link)}`);
  }
  assert.ok(existsSync(`${paths.gitconfig}.gitgator-backup.absent`));
  for (const prefix of ['git@', 'http://', 'https://', 'ssh://']) {
    assert.ok(gitconfigOf(paths).includes(`[url "gitgator::${prefix}"]`));
  }
  assert.ok(existsSync(path.join(paths.state, 'stage7')));
  const again = await step().run();
  assert.deepEqual(again, {
    kind: 'done',
    isLinkCreated: false,
    isBackupTaken: false,
    leftBranches: [],
  });
});

void test('探针分支删不掉只告警：仍写完成标记，返回留下的分支名', async () => {
  const { paths, upstream, step } = world();
  writeFileSync(path.join(upstream, 'deny-delete'), '');
  const outcome = await step().run();
  assert.equal(outcome.kind, 'done');
  assert.equal(outcome.leftBranches.length, 1);
  assert.match(outcome.leftBranches[0] ?? '', /^gg-probe-\d+-[0-9a-f]{6}$/);
  assert.ok(upstreamReferences(upstream).includes(`refs/heads/${outcome.leftBranches[0] ?? ''}`));
  assert.ok(existsSync(path.join(paths.state, 'stage7')));
});

void test('配置身份与网关要求不符时干净推送被拒：闸门失败', async () => {
  const { paths, step } = world();
  writeFileSync(
    paths.userConfig,
    'owners = halo\nlogin = halo\nidentity = Other <other@example.com>\ncanary = halo/canary\n',
  );
  const outcome = await step().run();
  assert.equal(outcome.kind, 'refused');
  assert.equal(outcome.issue.code, 'gateFailed');
  assert.equal(outcome.issue.step, 'push');
});

void test('已有 gitconfig：cp -p 备份一次，内容与原文件相同', async () => {
  const { paths, step } = world();
  writeFileSync(paths.gitconfig, '[user]\n\tname = Halo\n');
  const outcome = await step().run();
  assert.equal(outcome.kind, 'done');
  assert.equal(
    readFileSync(`${paths.gitconfig}.gitgator-backup`, 'utf8'),
    '[user]\n\tname = Halo\n',
  );
});

void test('前置缺失按顺序拒绝：第 6 步标记、deny 探测标记、login 的 canary', async () => {
  const first = world();
  rmSync(path.join(first.paths.state, 'stage6'));
  assert.deepEqual(await first.step().run(), {
    kind: 'refused',
    issue: { code: 'stageSixMissing' },
  });

  const second = world();
  rmSync(path.join(second.paths.userHome, '.gitgator-probe-deny'));
  assert.deepEqual(await second.step().run(), {
    kind: 'refused',
    issue: { code: 'probeDenyMissing' },
  });

  const third = world();
  writeFileSync(
    third.paths.userConfig,
    'owners = halo\nlogin = halo\nidentity = Halo <halo@example.com>\n',
  );
  assert.deepEqual(await third.step().run(), {
    kind: 'refused',
    issue: { code: 'loginCanaryMissing' },
  });
});

void test('链接位置被别的东西占着（含悬空链接）：拒绝，不覆盖、不碰 gitconfig', async () => {
  const { paths, step } = world();
  const [helper] = paths.links;
  assert.ok(helper !== undefined);
  mkdirSync(path.dirname(helper));
  symlinkSync('/nonexistent/git-remote-gitgator', helper);
  const outcome = await step().run();
  assert.deepEqual(outcome, {
    kind: 'refused',
    issue: { code: 'foreignHelperLink', path: helper },
  });
  assert.equal(readlinkSync(helper), '/nonexistent/git-remote-gitgator');
  assert.equal(existsSync(paths.gitconfig), false);
});

void test('后面的链接位置是普通文件：拒绝，前面的链接也一个不建', async () => {
  const { paths, step } = world();
  const [helper, gitgator, ghRead] = paths.links;
  assert.ok(helper !== undefined && gitgator !== undefined && ghRead !== undefined);
  mkdirSync(path.dirname(ghRead));
  writeFileSync(ghRead, 'not ours\n');
  assert.deepEqual(await step().run(), {
    kind: 'refused',
    issue: { code: 'foreignHelperLink', path: ghRead },
  });
  assert.equal(existsSync(helper), false);
  assert.equal(existsSync(gitgator), false);
  assert.equal(readFileSync(ghRead, 'utf8'), 'not ours\n');
});

void test('闸门：含密钥的推送没被拦就拒绝，不写完成标记', async () => {
  const { paths, upstream, step, checkLog } = world();
  rmSync(path.join(upstream, 'hooks', 'pre-receive'));
  const outcome = await step().run();
  assert.equal(outcome.kind, 'refused');
  assert.equal(outcome.issue.code, 'gateFailed');
  assert.equal(outcome.issue.step, 'secretAccepted');
  // 没过的那一项记 fail，之后的不再记
  assert.deepEqual(checkLog.lines().slice(-2), ['ok gatePush', 'fail gateSecretBlocked']);
  assert.equal(existsSync(path.join(paths.state, 'stage7')), false);
});

void test('闸门：克隆失败按 clone 拒绝', async () => {
  const { upstream, step } = world();
  rmSync(upstream, { recursive: true });
  const outcome = await step().run();
  assert.equal(outcome.kind, 'refused');
  assert.equal(outcome.issue.code, 'gateFailed');
  assert.equal(outcome.issue.step, 'clone');
});
