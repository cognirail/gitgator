// doctor：真文件系统（临时目录）与真 git；helper 用打印固定分流结果的脚本代替，要碰网关账号与真 GitHub 的几项注入。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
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
import { ProcessUserGitConfig } from '../adapter/process-user-git-config.ts';
import { localTimestamp } from '../domain/doctor-check.ts';
import { GIT } from '../testing/git-fixture.ts';
import { MemoryCheckLog } from '../testing/memory-check-log.ts';

import {
  Doctor,
  type CheckResult,
  type DoctorDependencies,
  type ReadGateResult,
} from './doctor.ts';
import { INSTALL_STEPS } from './install-flow.ts';

const roots: string[] = [];
const IDENTITY = 'Halo <halo@example.com>';
const NOW = new Date('2026-12-07T12:00:00');

after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

function passed(): Promise<CheckResult> {
  return Promise.resolve({ ok: true });
}

/** 一行日志：ts 是 NOW 的本地时间串 */
function logLine(fields: Readonly<Record<string, unknown>>): string {
  const ts = `${localTimestamp(NOW)}+0800`;
  return `${JSON.stringify({ ts, ...fields })}\n`;
}

interface World {
  readonly root: string;
  readonly home: string;
  readonly scan: string;
  readonly dependencies: DoctorDependencies;
  readonly checkLog: MemoryCheckLog;
  repository(name: string, url: string, pushUrl?: string): string;
}

const ROUTE_CONFIG = ['git@', 'http://', 'https://', 'ssh://']
  .map((prefix) => `[url "gitgator::${prefix}"]\n\tpushInsteadOf = ${prefix}\n`)
  .join('');

function world(overrides: Partial<DoctorDependencies> = {}): World {
  const root = mkdtempSync(path.join(tmpdir(), 'gitgator-doctor-'));
  roots.push(root);
  const home = path.join(root, 'home');
  const scan = path.join(home, 'code');
  // 新布局：固定入口是指向版本目录的链接
  const release = path.join(root, 'libexec', 'gitgator-releases', 'r1');
  const entry = path.join(root, 'libexec', 'gitgator');
  const state = path.join(root, 'state');
  for (const directory of [scan, release, state, path.join(root, 'bin')]) {
    mkdirSync(directory, { recursive: true });
  }
  symlinkSync(release, entry);
  for (const step of INSTALL_STEPS) {
    writeFileSync(path.join(state, `stage${String(step)}`), 'x\n');
  }
  writeFileSync(
    path.join(entry, 'git-remote-gitgator'),
    "#!/bin/sh\nprintf 'gateway\\tgithub.com\\n'\n",
    {
      mode: 0o755,
    },
  );
  const links = ['git-remote-gitgator', 'gitgator', 'gh-read'].map((name) =>
    path.join(root, 'bin', name),
  );
  for (const link of links) {
    symlinkSync(`${entry}/${path.basename(link)}`, link);
  }
  writeFileSync(
    path.join(home, '.gitconfig'),
    `${ROUTE_CONFIG}[user]\n\tname = Halo\n\temail = halo@example.com\n`,
  );
  const env = { PATH: '/usr/bin:/bin', HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
  const runner = new NodeProcessRunner();
  const checkLog = new MemoryCheckLog();
  const dependencies: DoctorDependencies = {
    paths: {
      entry,
      links,
      state,
      scanRoot: scan,
      routeLog: path.join(home, '.local', 'state', 'gitgator', 'route.jsonl'),
      pushLog: path.join(root, 'log', 'push.jsonl'),
      git: GIT,
    },
    owners: ['halo'],
    identity: IDENTITY,
    inspector: new NodePathInspector(),
    links: new NodeLinkReader(),
    gitConfig: new ProcessUserGitConfig({
      git: GIT,
      file: path.join(home, '.gitconfig'),
      runner,
      prefix: [],
      env,
    }),
    fileSystem: new NodeFileSystem(),
    runner,
    env,
    gatewayCheck: passed,
    readRouteOk: () => Promise.resolve(true),
    readGate: (): Promise<ReadGateResult> => Promise.resolve({ ok: true, expiryDays: 90 }),
    probeDeny: passed,
    checkLog,
    now: () => NOW,
    ...overrides,
  };
  return {
    root,
    home,
    scan,
    dependencies,
    checkLog,
    repository(name: string, url: string, pushUrl?: string): string {
      const repository = path.join(scan, name);
      execFileSync(GIT, ['init', '-q', repository], { env });
      execFileSync(GIT, ['-C', repository, 'remote', 'add', 'origin', url], { env });
      if (pushUrl !== undefined) {
        execFileSync(GIT, ['-C', repository, 'remote', 'set-url', '--push', 'origin', pushUrl], {
          env,
        });
      }
      return repository;
    },
  };
}

void test('全部正常：没有发现，数到一条推送目的地', async () => {
  const w = world();
  w.repository('a', 'https://github.com/halo/a.git');
  const report = await new Doctor(w.dependencies).run();
  assert.deepEqual(report, { findings: [], fixes: [], remoteCount: 1 });
  // 每项检查都记一条，过了也记
  assert.deepEqual(w.checkLog.lines(), [
    'ok gatewaySelfCheck',
    'ok legacySnapshots',
    'ok legacyInstall',
    'ok installSteps',
    'ok pushRoute',
    'ok helperLinks',
    'ok readRoute',
    'ok readGate',
    'ok probeDeny',
    'ok localRepositories',
    'ok remoteRoutes',
    'ok scanRoot',
    'ok gatewayLog',
    'ok commitIdentity',
  ]);
  assert.deepEqual(
    w.checkLog.records.flatMap((entry) => ('count' in entry ? [[entry.key, entry.count]] : [])),
    [
      ['localRepositories', 1],
      ['remoteRoutes', 1],
      ['commitIdentity', 1],
    ],
  );
});

void test('显式 pushurl 绕过改写、身份不符：两条失败；本地路径的 remote 不算', async () => {
  const w = world();
  const bypass = w.repository(
    'b',
    'https://github.com/halo/b.git',
    'https://github.com/halo/b.git',
  );
  execFileSync(GIT, ['-C', bypass, 'config', 'user.email', 'other@example.com']);
  w.repository('c', path.join(w.root, 'local.git'));
  const report = await new Doctor(w.dependencies).run();
  assert.deepEqual(
    report.findings.map((finding) => [finding.id, finding.detail.repository]),
    [
      ['remoteRoute', bypass],
      ['identity', bypass],
    ],
  );
  assert.equal(report.remoteCount, 2);
  const failed = w.checkLog.records.filter((entry) => entry.status === 'fail');
  assert.deepEqual(failed, [
    { key: 'remoteRoutes', count: 2, status: 'fail', elapsedMs: 0 },
    { key: 'commitIdentity', count: 2, status: 'fail', elapsedMs: 0 },
  ]);
});

void test('修复项去重并按 install7 → install5 → readToken 排；快到期只提示', async () => {
  const w = world({
    owners: ['halo', 'cog'],
    readGate: (owner): Promise<ReadGateResult> =>
      Promise.resolve(
        owner === 'halo'
          ? { ok: false, isNotFound: true, detail: 'HTTP 404' }
          : { ok: true, expiryDays: 3, expiryDate: '2026-12-10' },
      ),
    readRouteOk: () => Promise.resolve(false),
  });
  rmSync(w.dependencies.paths.links[0] ?? '');
  const report = await new Doctor(w.dependencies).run();
  assert.deepEqual(
    report.findings.map((finding) => [finding.id, finding.severity]),
    [
      ['helperLink', 'fail'],
      ['readRoute', 'fail'],
      ['readGate', 'fail'],
      ['readTokenExpiring', 'warn'],
    ],
  );
  assert.deepEqual(report.fixes, ['install7', 'install5', 'readToken']);
});

void test('第 7 步没做完：报这一步，不查改写、helper、推送目的地与日志', async () => {
  const w = world();
  rmSync(path.join(w.dependencies.paths.state, 'stage7'));
  writeFileSync(path.join(w.home, '.gitconfig'), '');
  for (const link of w.dependencies.paths.links) {
    rmSync(link);
  }
  const report = await new Doctor(w.dependencies).run();
  assert.deepEqual(report, {
    findings: [{ id: 'installStep', severity: 'fail', detail: { step: '7' } }],
    fixes: [],
    remoteCount: undefined,
  });
  const keys = w.checkLog.records.map((entry) => entry.key);
  for (const skipped of ['pushRoute', 'helperLinks', 'remoteRoutes', 'scanRoot', 'gatewayLog']) {
    assert.equal(keys.includes(skipped as (typeof keys)[number]), false, skipped);
  }
});

void test('缺几步只报第一个没做的步', async () => {
  const w = world();
  for (const step of [5, 6, 7]) {
    rmSync(path.join(w.dependencies.paths.state, `stage${String(step)}`));
  }
  const report = await new Doctor(w.dependencies).run();
  assert.deepEqual(report.findings, [
    { id: 'installStep', severity: 'fail', detail: { step: '5' } },
  ]);
});

void test('PATH 链接逐个查：缺的给 install7，指别处或普通文件的不给自动修复', async () => {
  const w = world();
  const [helper, gitgator, ghRead] = w.dependencies.paths.links;
  const entry = w.dependencies.paths.entry;
  rmSync(gitgator ?? '');
  rmSync(ghRead ?? '');
  writeFileSync(ghRead ?? '', 'not ours\n');
  rmSync(helper ?? '');
  symlinkSync('/opt/other/git-remote-gitgator', helper ?? '');
  const report = await new Doctor(w.dependencies).run();
  assert.deepEqual(
    report.findings.filter((finding) => finding.id === 'helperLink').map((f) => f.detail),
    [
      { link: helper, entry: `${entry}/git-remote-gitgator`, state: 'foreign' },
      { link: gitgator, entry: `${entry}/gitgator`, state: 'missing' },
      { link: ghRead, entry: `${entry}/gh-read`, state: 'foreign' },
    ],
  );
  assert.deepEqual(report.fixes, ['install7']);
});

void test('7 天内有经网关的分流、网关日志为空：失败；网关日志有记录就不报', async () => {
  const w = world();
  const routeLog = w.dependencies.paths.routeLog;
  mkdirSync(path.dirname(routeLog), { recursive: true });
  writeFileSync(routeLog, logLine({ route: 'gateway' }));
  const report = await new Doctor(w.dependencies).run();
  assert.deepEqual(
    report.findings.map((finding) => finding.id),
    ['gatewayUnlogged'],
  );

  const pushLog = w.dependencies.paths.pushLog;
  mkdirSync(path.dirname(pushLog), { recursive: true });
  writeFileSync(`${pushLog}.1`, logLine({ ok: true }));
  const logged = await new Doctor(w.dependencies).run();
  assert.deepEqual(logged.findings, []);
});

void test('旧版 add 留下的快照、网关自检失败、deny 探测失败都报出', async () => {
  const w = world({
    gatewayCheck: () => Promise.resolve({ ok: false, detail: 'chain' }),
    probeDeny: () => Promise.resolve({ ok: false, detail: 'pushed' }),
  });
  mkdirSync(path.join(w.dependencies.paths.state, 'repos'));
  writeFileSync(path.join(w.dependencies.paths.state, 'repos', 'snap'), '');
  const report = await new Doctor(w.dependencies).run();
  assert.deepEqual(
    report.findings.map((finding) => finding.id),
    ['gatewayCheck', 'legacySnapshots', 'probeDeny'],
  );
});

void test('旧版安装（固定入口是真目录）：报 legacyInstall 让你 update，不再报 PATH 链接缺失', async () => {
  const w = world();
  const entry = w.dependencies.paths.entry;
  const release = realpathSync(entry);
  rmSync(entry);
  renameSync(release, entry);
  for (const link of w.dependencies.paths.links) {
    rmSync(link);
  }
  const report = await new Doctor(w.dependencies).run();
  assert.deepEqual(report.findings, [{ id: 'legacyInstall', severity: 'fail', detail: { entry } }]);
  assert.deepEqual(report.fixes, []);
});
