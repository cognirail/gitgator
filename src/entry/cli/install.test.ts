// install --dry-run 的机械兜底：在临时世界（家目录、state、网关家目录、file:// 上游）里跑第 5–7 步的 dry-run，
// 跑完逐个文件比对内容与权限、比对 GitHub 替身的 created：一样都不能变。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import {
  PRODUCTION_INSTALL_LAYOUT,
  type InstallStepsLayout,
} from '../../app/install-root-steps.ts';
import type { InstallStep } from '../../app/install-flow.ts';
import { MemoryAccountDirectory } from '../../testing/memory-account-directory.ts';
import { isReadOnlyCommand } from '../../adapter/recording-process-runner.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { ProcessUserGitConfig } from '../../adapter/process-user-git-config.ts';
import { parseConfig } from '../../domain/config.ts';
import { PRODUCTION_GATEWAY_CONFIG } from '../../domain/install-layout.ts';
import type { ProcessRunner, RunResult } from '../../port/process-runner.ts';
import { selectCatalog } from '../../i18n/catalog.ts';
import { makeCanaryWorld, type CanaryWorld } from '../../testing/canary-world.ts';
import { FakeDesktop } from '../../testing/fake-desktop.ts';
import { FakeRootRunner, type RootReply } from '../../testing/fake-root-runner.ts';
import { startFakeGithubApi } from '../../testing/fake-github-api.ts';
import { fakeClassicToken } from '../../testing/fake-tokens.ts';
import { GIT } from '../../testing/git-fixture.ts';
import { MemoryPathInspector, type MemoryPathEntry } from '../../testing/memory-path-inspector.ts';
import { ScriptedPrompter } from '../../testing/scripted-prompter.ts';

import type { CliContext } from './context.ts';
import type { DailyPorts } from './daily-ports.ts';
import { dryRunSteps, runInstall } from './install.ts';

const TOKEN = fakeClassicToken();
const api = await startFakeGithubApi({
  users: new Map([[TOKEN, { login: 'Halo', scopes: 'repo, workflow' }]]),
});
const world = makeCanaryWorld({ apiBase: api.base, upstreams: ['halo/gitgator-canary'] });
/** 你的家目录（canary 世界里 world.home 是网关家目录） */
function homeIn(at: CanaryWorld): string {
  return path.join(at.root, 'you');
}
const you = homeIn(world);
/** 第 7 步单跑的世界：配置里已有 canary，第 6 步与 probe deny 已过 */
const gateWorld = makeCanaryWorld({
  apiBase: api.base,
  upstreams: ['halo/gitgator-canary'],
  extraConfig: 'canary = Halo/gitgator-canary\n',
});
writeFileSync(path.join(gateWorld.state, 'stage6'), 'done\n');
mkdirSync(homeIn(gateWorld));
writeFileSync(path.join(homeIn(gateWorld), '.gitgator-probe-deny'), 'done\n');

after(() => {
  api.close();
  world.remove();
  gateWorld.remove();
});

/** 本机 Keychain 与 gh 不碰：security / gh 一律当作查不到，其余照真跑 */
function hermetic(runner: ProcessRunner): ProcessRunner {
  const absent: RunResult = {
    exitCode: 44,
    stdout: '',
    stdoutBytes: new Uint8Array(),
    stderr: '',
    timedOut: false,
  };
  return {
    run: (command, args, options) =>
      ['security', 'gh'].includes(path.basename(command))
        ? Promise.resolve(absent)
        : runner.run(command, args, options),
  };
}

/** 目录树下每个条目：相对路径 → 类型、权限与内容摘要（链接记目标） */
function snapshot(root: string): Map<string, string> {
  const entries = new Map<string, string>();
  const visit = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const full = path.join(directory, name);
      const status = lstatSync(full);
      const relative = path.relative(root, full);
      if (status.isSymbolicLink()) {
        entries.set(relative, `link ${readlinkSync(full)}`);
      } else if (status.isDirectory()) {
        entries.set(relative, `dir ${status.mode.toString(8)}`);
        visit(full);
      } else {
        const digest = createHash('sha256').update(readFileSync(full)).digest('hex');
        entries.set(relative, `file ${status.mode.toString(8)} ${digest}`);
      }
    }
  };
  visit(root);
  return entries;
}

interface DryRunResult {
  readonly code: number;
  readonly output: readonly string[];
  /** 真启动过的子进程 argv（经 hermetic 之前） */
  readonly spawned: readonly (readonly string[])[];
  readonly prompter: ScriptedPrompter;
  readonly desktop: FakeDesktop;
}

/** 在临时世界里跑一次 dry-run，跑完断言临时世界与 GitHub created 一样都没变 */
async function dryRunWorld(
  steps: readonly InstallStep[],
  isEntryActivatePlanned = false,
  at: CanaryWorld = world,
): Promise<DryRunResult> {
  const home = homeIn(at);
  const before = snapshot(at.root);
  const createdBefore = [...api.created];
  const output: string[] = [];
  const spawned: string[][] = [];
  const real = hermetic(new NodeProcessRunner());
  const runner: ProcessRunner = {
    run: (command, args, options) => {
      spawned.push([command, ...args]);
      return real.run(command, args, options);
    },
  };
  const parsed = parseConfig(readFileSync(at.userConfig, 'utf8'));
  assert.ok(parsed.ok);
  // 不给任何回答：dry-run 不该问令牌（问了 ScriptedPrompter 会抛错）
  const prompter = new ScriptedPrompter([]);
  const desktop = new FakeDesktop();
  const context: CliContext = {
    language: 'zh',
    catalog: selectCatalog('zh'),
    prompter,
    desktop,
    rootRunner: new FakeRootRunner(new Map()),
    runner,
    user: 'halo',
    home,
    env: { PATH: '/usr/bin:/bin' },
    write: (text) => {
      output.push(text);
    },
  };
  const layout: InstallStepsLayout = {
    ...PRODUCTION_INSTALL_LAYOUT,
    state: at.state,
    // 预演过首装 activate = 固定入口还不在
    entry: path.join(at.root, isEntryActivatePlanned ? 'no-entry' : 'lib'),
    sudoersFile: path.join(at.root, 'sudoers'),
    logDirectory: path.join(at.root, 'log'),
    links: ['git-remote-gitgator', 'gitgator', 'gh-read'].map((name) =>
      path.join(at.root, 'bin', name),
    ),
    credentialHelper: path.join(at.root, 'lib', 'git-credential-gitgator'),
    workParent: at.root,
    gateway: {
      ...PRODUCTION_GATEWAY_CONFIG,
      home: at.home,
      git: GIT,
      apiBase: api.base,
      upstreamBase: `file://${at.upstreamRoot}/`,
    },
  };
  const code = await dryRunSteps(
    context,
    {
      layout,
      invoker: { name: 'halo', home, userConfig: at.userConfig },
      config: parsed.config,
      runner,
      accounts: new MemoryAccountDirectory(),
      store: new NodeReleaseStore(false),
      fileSystem: new NodeFileSystem(),
      gitConfig: new ProcessUserGitConfig({
        git: GIT,
        file: path.join(home, '.gitconfig'),
        runner,
        prefix: [],
        env: { PATH: '/usr/bin:/bin' },
      }),
      env: {},
      isEntryActivatePlanned,
    },
    steps,
    // 同 install 的约定：一键（多步）看 stage 标记续跑，点名单步照跑
    { isResume: steps.length > 1 },
  );
  assert.deepEqual(snapshot(at.root), before);
  assert.deepEqual(api.created, createdBefore);
  assert.equal(
    output.some((line) => line.includes(TOKEN)),
    false,
  );
  return { code, output, spawned, prompter, desktop };
}

/** argv 里（含 env 前缀包着的）被包的那个命令名 */
function commandsOf(argv: readonly string[]): string[] {
  return argv.map((word) => path.basename(word));
}

/** 启动过的只有只读命令（读 git 配置、cat 配置……）：mktemp、clone、commit、push 一个都没真跑 */
function assertOnlyReadsSpawned(spawned: readonly (readonly string[])[]): void {
  for (const argv of spawned) {
    const [command = '', ...args] = argv;
    assert.ok(isReadOnlyCommand(command, args), `spawned ${argv.join(' ')}`);
    assert.equal(commandsOf(argv).includes('mktemp'), false, `spawned ${argv.join(' ')}`);
  }
}

void test('install --dry-run：第 5–7 步跑完，临时世界全部未变，只启动过只读命令，打出了「将执行」', async () => {
  const { output, spawned } = await dryRunWorld([5, 6, 7]);
  assertOnlyReadsSpawned(spawned);
  assert.ok(
    output.some((line) => line.startsWith('将执行 ')),
    output.join(''),
  );
});

void test('install 7 --dry-run：新 clone 闸门的 mktemp / clone / commit / push 只记不跑，闸门结论记「判不了」，退出 0', async () => {
  const { code, output, spawned, prompter } = await dryRunWorld([7], false, gateWorld);
  const transcript = `${output.join('')}\n${prompter.transcript.join(' | ')}`;
  assert.equal(code, 0, transcript);
  assertOnlyReadsSpawned(spawned);
  for (const words of ['/mktemp -d', ' clone --quiet ', ' commit --quiet ', ' push --quiet ']) {
    assert.ok(
      output.some((line) => line.startsWith('将执行 ') && line.includes(words)),
      `${words}\n${transcript}`,
    );
  }
  assert.ok(
    output.some((line) => line.startsWith('判不了') && line.includes('install-step-seven.ts')),
    transcript,
  );
});

void test('install --dry-run 第 5 步写令牌未登记：不开申请页、不问令牌、不清剪贴板，记「判不了」，退出 0', async () => {
  const { code, output, prompter, desktop } = await dryRunWorld([5]);
  const transcript = `${output.join('')}\n${prompter.transcript.join(' | ')}`;
  assert.equal(code, 0, transcript);
  prompter.assertDone();
  assert.deepEqual([desktop.opened, desktop.clipboardCleared], [[], 0]);
  assert.ok(
    output.some((line) => line.startsWith('判不了') && line.includes('install-step-five.ts')),
    transcript,
  );
});

void test('install --dry-run 首装（预演过 activate、入口还不在）：第 4 步的入口缺失记「判不了」，不算拒绝', async () => {
  const { code, output, prompter } = await dryRunWorld([4], true);
  const transcript = `${output.join('')}\n${prompter.transcript.join(' | ')}`;
  assert.equal(code, 0, transcript);
  assert.ok(
    output.some((line) => line.startsWith('判不了') && line.includes('入口')),
    transcript,
  );
  assert.equal(
    output.some((line) => line.startsWith('看不到') && line.includes('入口')),
    false,
    transcript,
  );
});

/** install 4（单步、真跑路径）：入口状态决定先不先走 update 同一个 stage + activate */
async function installFour(entry: MemoryPathEntry | undefined): Promise<readonly string[]> {
  const entryPath = '/usr/local/libexec/gitgator';
  const prompter = new ScriptedPrompter([
    ...(entry?.kind === 'symlink' ? [] : [{ kind: 'confirm' as const, value: true }]),
    { kind: 'confirm', value: true },
  ]);
  const rootRunner = new FakeRootRunner(
    new Map([
      [
        'activate.ts',
        (): ReturnType<RootReply> => ({
          exitCode: 0,
          line: {
            kind: 'activated',
            release: '/r/1',
            removed: [],
            left: [],
            isCommitRecorded: true,
          },
        }),
      ],
      [
        'install-step-four.ts',
        (): ReturnType<RootReply> => ({ exitCode: 0, line: { kind: 'done' } }),
      ],
    ]),
  );
  const unused = (): Promise<never> => Promise.reject(new Error('not scripted'));
  const ports: DailyPorts = {
    paths: {
      configDirectory: path.join(you, '.config', 'gitgator'),
      installedPolicy: path.join(entryPath, 'policy'),
      releaseState: path.join(world.state, 'release'),
      pushLog: '/log/push.jsonl',
      routeLog: '/log/route.jsonl',
    },
    fileSystem: new NodeFileSystem(),
    localFiles: { exists: unused, writeText: unused, copyOnce: unused },
    loadConfig: () => {
      const parsed = parseConfig(readFileSync(world.userConfig, 'utf8'));
      assert.ok(parsed.ok);
      return Promise.resolve(parsed);
    },
    sourceCheckout: () =>
      Promise.resolve({ ok: true, path: '/src/gitgator', kind: 'git', isLauncher: true }),
    stage: (spec) =>
      Promise.resolve({
        kind: 'staged',
        staging: '/stage/x',
        hash: 'f'.repeat(16),
        commit: spec.kind === 'git' ? spec.revision : 'x',
        subject: 'test subject',
      }),
    removeStaging: () => Promise.resolve(),
    rememberSource: () => Promise.resolve(),
    probe: unused,
    readToken: unused,
    doctor: unused,
    uninstallPlan: unused,
    visibility: unused,
    originUrl: () => Promise.resolve(undefined),
    today: () => '2026-12-08',
  };
  const context: CliContext = {
    language: 'zh',
    catalog: selectCatalog('zh'),
    prompter,
    desktop: new FakeDesktop(),
    rootRunner,
    runner: new NodeProcessRunner(),
    user: 'halo',
    home: you,
    env: {},
    write: (): void => {
      // 这两条只看 root 请求顺序
    },
  };
  const code = await runInstall(context, ['4'], ports, {
    layout: {
      ...PRODUCTION_INSTALL_LAYOUT,
      entry: entryPath,
      state: path.join(world.root, 'no-state'),
    },
    inspector: new MemoryPathInspector(entry === undefined ? {} : { [entryPath]: entry }),
  });
  assert.equal(code, 0, prompter.transcript.join(' | '));
  prompter.assertDone();
  return rootRunner.requests.map((request) => request.entry);
}

void test('install 首装：固定入口不存在 → 先走 update 同一用例 activate HEAD，再第 4 步', async () => {
  assert.deepEqual(await installFour(undefined), ['activate.ts', 'install-step-four.ts']);
});

void test('install：固定入口是旧版真目录也先 activate；已是链接就不 activate', async () => {
  assert.deepEqual(await installFour({ kind: 'directory' }), [
    'activate.ts',
    'install-step-four.ts',
  ]);
  assert.deepEqual(await installFour({ kind: 'symlink', target: '/r/1' }), [
    'install-step-four.ts',
  ]);
});
