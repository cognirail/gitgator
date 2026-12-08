// uninstall 的读路由三键：真 git 读写临时 gitconfig，以你的账号执行用 env -i 代替 sudo。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { NodeProcessRunner } from '../adapter/node-process-runner.ts';
import { ProcessUserGitConfig } from '../adapter/process-user-git-config.ts';
import {
  formatRouteSnapshot,
  READ_HELPER,
  READ_INSTEAD_OF,
  READ_USE_HTTP_PATH,
  ROUTE_ORIGINAL_SUFFIX,
  ROUTE_WROTE_SUFFIX,
  SCP_GITHUB,
  type ReadRouteValues,
} from '../domain/read-route.ts';
import type { UninstallReportRow } from '../domain/uninstall-plan.ts';
import { GIT } from '../testing/git-fixture.ts';

import { UserShell } from './canary-user.ts';
import { readRouteUninstallItems } from './read-route-uninstall.ts';

const HELPER = '/usr/local/libexec/gitgator/git-credential-gitgator';
const USER_SECTION = '[user]\n\tname = Halo\n';
const ORIGINAL: ReadRouteValues = {
  [READ_INSTEAD_OF]: [],
  [READ_HELPER]: ['osxkeychain'],
  [READ_USE_HTTP_PATH]: [],
};
const WROTE: ReadRouteValues = {
  [READ_INSTEAD_OF]: [SCP_GITHUB],
  [READ_HELPER]: ['', HELPER],
  [READ_USE_HTTP_PATH]: ['true'],
};
const ROUTED = `${USER_SECTION}[url "https://github.com/"]\n\tinsteadOf = ${SCP_GITHUB}\n[credential "https://github.com"]\n\thelper =\n\thelper = ${HELPER}\n\tuseHttpPath = true\n`;

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

interface Home {
  readonly gitconfig: string;
  readonly shell: UserShell;
  configAt(file: string): ProcessUserGitConfig;
}

function home(gitconfigText: string, snapshots?: { original: string; wrote: string }): Home {
  const root = mkdtempSync(path.join(tmpdir(), 'gitgator-rr-uninstall-'));
  roots.push(root);
  const gitconfig = path.join(root, '.gitconfig');
  writeFileSync(gitconfig, gitconfigText);
  if (snapshots !== undefined) {
    writeFileSync(`${gitconfig}${ROUTE_ORIGINAL_SUFFIX}`, snapshots.original);
    writeFileSync(`${gitconfig}${ROUTE_WROTE_SUFFIX}`, snapshots.wrote);
  }
  const runner = new NodeProcessRunner();
  const asUser = [
    '/usr/bin/env',
    '-i',
    `HOME=${root}`,
    'PATH=/usr/bin:/bin',
    'GIT_CONFIG_NOSYSTEM=1',
  ];
  return {
    gitconfig,
    shell: new UserShell(runner, asUser),
    configAt: (file) =>
      new ProcessUserGitConfig({ git: GIT, file, runner, prefix: asUser, env: {} }),
  };
}

/** 同 Uninstall.process 里 rehearse 组的走法：逐项 decide，delete / restore 才 apply */
async function run(
  h: Home,
  file: string,
  isDryRun: boolean,
): Promise<readonly UninstallReportRow[]> {
  const items = readRouteUninstallItems({
    gitconfig: h.gitconfig,
    credentialHelper: HELPER,
    shell: h.shell,
    isDryRun,
  })(h.configAt(file));
  const rows: UninstallReportRow[] = [];
  for (const each of items) {
    const decided = await each.decide();
    if (decided.action === 'delete' || decided.action === 'restore') {
      await each.apply();
    }
    rows.push({ id: each.id, ...decided });
  }
  return rows;
}

function values(file: string, key: string): string[] {
  try {
    return execFileSync(GIT, ['config', '--file', file, '--get-all', key], { encoding: 'utf8' })
      .replace(/\n$/, '')
      .split('\n');
  } catch {
    return [];
  }
}

function plan(rows: readonly UninstallReportRow[]): string[] {
  return rows.map((row) => `${row.id} ${row.action}:${row.reason}`);
}

const SNAPSHOTS = { original: formatRouteSnapshot(ORIGINAL), wrote: formatRouteSnapshot(WROTE) };

void test('有快照：三键还原成改写前的值，快照删掉，报告里没有值', async () => {
  const h = home(ROUTED, SNAPSHOTS);
  const rows = await run(h, h.gitconfig, false);
  assert.deepEqual(plan(rows), [
    `readRoute:${READ_INSTEAD_OF} restore:originallyAbsent`,
    `readRoute:${READ_HELPER} restore:original:1`,
    `readRoute:${READ_USE_HTTP_PATH} restore:originallyAbsent`,
    'readRouteSnapshots delete:readRouteSnapshots',
  ]);
  // 这一行删的是快照文件，清单对象要写它们，不能写成 gitconfig 本身
  const snapshotRow = rows.find((row) => row.id === 'readRouteSnapshots');
  assert.equal(snapshotRow?.target.includes(`${h.gitconfig}${ROUTE_ORIGINAL_SUFFIX}`), true);
  assert.deepEqual(values(h.gitconfig, READ_HELPER), ['osxkeychain']);
  assert.deepEqual(values(h.gitconfig, READ_INSTEAD_OF), []);
  assert.deepEqual(values(h.gitconfig, READ_USE_HTTP_PATH), []);
  assert.deepEqual(values(h.gitconfig, 'user.name'), ['Halo']);
  assert.equal(existsSync(`${h.gitconfig}${ROUTE_ORIGINAL_SUFFIX}`), false);
  assert.equal(existsSync(`${h.gitconfig}${ROUTE_WROTE_SUFFIX}`), false);
  assert.equal(JSON.stringify(rows).includes('osxkeychain'), false);
});

void test('你改过的键不动，其余照常还原，快照留着', async () => {
  const h = home(`${ROUTED}[url "https://github.com/"]\n\tinsteadOf = gh:\n`, SNAPSHOTS);
  const rows = await run(h, h.gitconfig, false);
  assert.deepEqual(plan(rows), [
    `readRoute:${READ_INSTEAD_OF} keep:userChanged`,
    `readRoute:${READ_HELPER} restore:original:1`,
    `readRoute:${READ_USE_HTTP_PATH} restore:originallyAbsent`,
    'readRouteSnapshots keep:readRouteKept',
  ]);
  assert.deepEqual(values(h.gitconfig, READ_INSTEAD_OF), [SCP_GITHUB, 'gh:']);
  assert.equal(existsSync(`${h.gitconfig}${ROUTE_ORIGINAL_SUFFIX}`), true);
});

void test('没有快照：helper 还挂着本工具时只按值删我们写的，你的其他值留着', async () => {
  const h = home(`${ROUTED}[url "https://github.com/"]\n\tinsteadOf = gh:\n`);
  const rows = await run(h, h.gitconfig, false);
  assert.deepEqual(plan(rows), [
    `readRoute:${READ_INSTEAD_OF} delete:own:1`,
    `readRoute:${READ_HELPER} delete:own:2`,
    `readRoute:${READ_USE_HTTP_PATH} delete:own:1`,
    'readRouteSnapshots skip:noSnapshots',
  ]);
  assert.deepEqual(values(h.gitconfig, READ_INSTEAD_OF), ['gh:']);
  assert.deepEqual(values(h.gitconfig, READ_HELPER), []);
  assert.deepEqual(values(h.gitconfig, READ_USE_HTTP_PATH), []);
});

void test('没有快照且 helper 不是本工具：什么都不动', async () => {
  const text = `${USER_SECTION}[credential "https://github.com"]\n\thelper = osxkeychain\n\tuseHttpPath = true\n`;
  const h = home(text);
  const rows = await run(h, h.gitconfig, false);
  assert.deepEqual(
    rows.map((row) => row.action),
    ['skip', 'skip', 'skip', 'skip'],
  );
  assert.equal(readFileSync(h.gitconfig, 'utf8'), text);
});

void test('dry-run：还原做在副本上，真 gitconfig 与快照都不动', async () => {
  const h = home(ROUTED, SNAPSHOTS);
  const copy = `${h.gitconfig}.copy`;
  copyFileSync(h.gitconfig, copy);
  const rows = await run(h, copy, true);
  assert.equal(rows.at(-1)?.action, 'delete');
  assert.equal(readFileSync(h.gitconfig, 'utf8'), ROUTED);
  assert.deepEqual(values(copy, READ_HELPER), ['osxkeychain']);
  assert.equal(existsSync(`${h.gitconfig}${ROUTE_ORIGINAL_SUFFIX}`), true);
  assert.equal(existsSync(`${h.gitconfig}${ROUTE_WROTE_SUFFIX}`), true);
});
