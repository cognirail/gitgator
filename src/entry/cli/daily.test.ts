import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { UpdateOutcome } from '../../app/release-update.ts';
import type { AdminLine } from '../../domain/admin-protocol.ts';
import type { UserConfig } from '../../domain/config.ts';
import type { DoctorReport } from '../../domain/doctor-check.ts';
import { selectCatalog } from '../../i18n/catalog.ts';
import type { CanaryRead } from '../../domain/read-token.ts';
import type { ContentsWrite } from '../../port/github-contents.ts';
import type { LocalFiles } from '../../port/local-files.ts';
import type { ProcessRunner, RunResult } from '../../port/process-runner.ts';
import { FakeDesktop } from '../../testing/fake-desktop.ts';
import { FakeProcessRunner } from '../../testing/fake-process-runner.ts';
import { FakeRootRunner, type RootReply } from '../../testing/fake-root-runner.ts';
import { fakeClassicToken, fakeFineGrainedToken } from '../../testing/fake-tokens.ts';
import { MemoryFileSystem } from '../../testing/memory-file-system.ts';
import { ScriptedPrompter, type ScriptedAnswer } from '../../testing/scripted-prompter.ts';

import { runAllow } from './allow.ts';
import type { CliContext } from './context.ts';
import type { DailyPorts, StageSpec } from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';
import { runDoctor } from './doctor.ts';
import { runKeywords } from './keywords.ts';
import { runLog } from './log.ts';
import { runPass } from './pass.ts';
import { runReadToken } from './read-token.ts';
import { runRotate } from './rotate.ts';
import { runUninstall } from './uninstall.ts';
import { runUpdate } from './update.ts';
import { runVisibility } from './visibility.ts';

const USER = 'halo';
const COMMIT = 'c'.repeat(40);
const CONFIG_DIRECTORY = '/home/.config/gitgator';
const POLICY = '/entry/policy';
const RELEASE_STATE = '/state/release';
const STAGED: UpdateOutcome = {
  kind: 'staged',
  staging: '/stage/gitgator-release',
  hash: 'f'.repeat(16),
  commit: COMMIT,
  subject: 'feat: demo',
};
const CONFIG: UserConfig = {
  owners: ['halo'],
  login: 'halo',
  identity: { name: 'Halo', email: 'halo@example.com' },
  language: 'en',
  scanRoot: undefined,
  refuseRemoteHosts: [],
  passHosts: ['a.example'],
  canaries: [],
  gitlabHosts: [],
  denyTags: [],
};
const ACTIVATED: RootReply = () => ({
  exitCode: 0,
  line: { kind: 'activated', isCommitRecorded: true },
});

function unused(): Promise<never> {
  return Promise.reject(new Error('not scripted'));
}

/** 第 5 步：没登记过写令牌时，空 stdin 回 tokenRequired，带令牌才过 */
const STEP_FIVE_UNREGISTERED: RootReply = ({ stdin = '' }) =>
  stdin.trim() === ''
    ? { exitCode: 1, line: { kind: 'refused', issue: { code: 'tokenRequired' } } }
    : done();

function done(): { readonly exitCode: number; readonly line: AdminLine } {
  return { exitCode: 0, line: { kind: 'done' } };
}

interface World {
  readonly context: CliContext;
  readonly ports: DailyPorts;
  readonly prompter: ScriptedPrompter;
  readonly desktop: FakeDesktop;
  readonly rootRunner: FakeRootRunner;
  readonly output: string[];
  readonly writes: Map<string, string>;
  readonly staged: StageSpec[];
  readonly removed: string[];
  readonly remembered: string[];
}

function world(
  options: {
    readonly answers?: readonly ScriptedAnswer[];
    readonly files?: Readonly<Record<string, string>>;
    readonly replies?: ReadonlyMap<string, RootReply>;
    readonly ports?: Partial<DailyPorts>;
  } = {},
): World {
  const prompter = new ScriptedPrompter(options.answers ?? []);
  const desktop = new FakeDesktop();
  const rootRunner = new FakeRootRunner(options.replies ?? new Map([['activate.ts', ACTIVATED]]));
  const output: string[] = [];
  const writes = new Map<string, string>();
  const staged: StageSpec[] = [];
  const removed: string[] = [];
  const remembered: string[] = [];
  const localFiles: LocalFiles = {
    exists: () => Promise.resolve(false),
    writeText: (file, text) => {
      writes.set(file, text);
      return Promise.resolve();
    },
    copyOnce: () => Promise.resolve(false),
  };
  const ports: DailyPorts = {
    paths: {
      configDirectory: CONFIG_DIRECTORY,
      installedPolicy: POLICY,
      releaseState: RELEASE_STATE,
      pushLog: '/log/push.jsonl',
      routeLog: '/home/route.jsonl',
    },
    fileSystem: new MemoryFileSystem(options.files ?? {}),
    localFiles,
    loadConfig: () => Promise.resolve({ ok: true, config: CONFIG }),
    sourceCheckout: () =>
      Promise.resolve({ ok: true, path: '/src/gitgator', kind: 'git', isLauncher: true }),
    rememberSource: (checkout) => {
      remembered.push(checkout);
      return Promise.resolve();
    },
    stage: (spec) => {
      staged.push(spec);
      return Promise.resolve(STAGED);
    },
    removeStaging: (staging) => {
      removed.push(staging);
      return Promise.resolve();
    },
    probe: unused,
    readToken: unused,
    doctor: unused,
    uninstallPlan: unused,
    visibility: unused,
    originUrl: () => Promise.resolve(undefined),
    today: () => '2026-12-07',
    ...options.ports,
  };
  const context: CliContext = {
    language: 'en',
    catalog: selectCatalog('en'),
    prompter,
    desktop,
    rootRunner,
    runner: new FakeProcessRunner([]),
    user: USER,
    home: '/home',
    env: {},
    write: (text) => {
      output.push(text);
    },
  };
  return {
    context,
    ports,
    prompter,
    desktop,
    rootRunner,
    output,
    writes,
    staged,
    removed,
    remembered,
  };
}

function assertSecretOnlyOnStdin(rootRunner: FakeRootRunner, secret: string): void {
  for (const request of rootRunner.requests) {
    assert.ok(
      request.args.every((argument) => !argument.includes(secret)),
      'secret leaked into argv',
    );
  }
  assert.ok(rootRunner.requests.some((request) => request.stdin?.includes(secret) === true));
}

void test('rotate：开申请页、读令牌后清剪贴板，令牌只走 stdin', async () => {
  const token = fakeClassicToken();
  const replies = new Map<string, RootReply>([['rotate.ts', done]]);
  const w = world({ answers: [{ kind: 'password', value: token }], replies });
  assert.equal(await runRotate(w.context, []), 0);
  assert.equal(w.desktop.opened.length, 1);
  assert.equal(w.desktop.clipboardCleared, 1);
  assert.deepEqual(w.rootRunner.requests[0]?.args, [USER]);
  assertSecretOnlyOnStdin(w.rootRunner, token);
  assert.ok(!w.prompter.transcript.join('\n').includes(token));
  assert.equal(w.rootRunner.forgotten, 1);
  w.prompter.assertDone();
});

void test('rotate：放弃输入就不调 root', async () => {
  const w = world({ answers: [{ kind: 'password', value: undefined }] });
  assert.equal(await runRotate(w.context, []), 1);
  assert.equal(w.rootRunner.requests.length, 0);
});

void test('allow add：写入 → 用已装提交导出 → 展示差异与哈希 → 确认 → activate --rules-only，暂存目录删掉', async () => {
  const w = world({
    answers: [{ kind: 'confirm', value: true }],
    files: { [RELEASE_STATE]: `${COMMIT}\n` },
  });
  const code = await runAllow(w.context, w.ports, [
    'add',
    'github.com/halo/demo',
    'docs/*',
    'kw:internal',
    '-m',
    'design',
  ]);
  assert.equal(code, 0);
  assert.equal(
    w.writes.get(`${CONFIG_DIRECTORY}/allow`),
    '# 2026-12-07 design\ngithub.com/halo/demo docs/* kw:internal\n',
  );
  assert.deepEqual(w.staged, [{ kind: 'installed', commit: COMMIT }]);
  // 激活前只给 commit 与说明首行，不打 diff 与哈希
  const shown = [...w.output, ...w.prompter.transcript].join('\n');
  assert.match(shown, new RegExp(`${COMMIT} feat: demo`));
  assert.equal(shown.includes('diff -ru') || shown.includes(STAGED.hash), false);
  assert.deepEqual(w.rootRunner.requests[0]?.args, [
    STAGED.hash,
    STAGED.staging,
    COMMIT,
    '--rules-only',
  ]);
  assert.deepEqual(w.removed, [STAGED.staging]);
  w.prompter.assertDone();
});

void test('allow add：没有已装提交记录就停在写入之后，提示先 update，不导出', async () => {
  const w = world();
  const code = await runAllow(w.context, w.ports, ['add', 'github.com/halo/demo', 'x', 'kw:y']);
  assert.equal(code, 1);
  assert.equal(w.writes.size, 1);
  assert.deepEqual(w.staged, []);
  assert.match(w.prompter.transcript.join('\n'), /installed commit is unknown.*gitgator update/u);
});

void test('allow add：已在且已生效就什么都不做；格式不对直接拒', async () => {
  const entry = 'github.com/halo/demo x kw:y\n';
  const w = world({ files: { [`${CONFIG_DIRECTORY}/allow`]: entry, [`${POLICY}/allow`]: entry } });
  assert.equal(await runAllow(w.context, w.ports, ['add', 'github.com/halo/demo', 'x', 'kw:y']), 0);
  assert.equal(await runAllow(w.context, w.ports, ['add', 'halo/demo', 'x', 'kw:y']), 1);
  assert.equal(w.writes.size, 0);
  assert.equal(w.rootRunner.requests.length, 0);
});

void test('不带参数：allow / keywords / pass 列出每条是否已生效', async () => {
  const w = world({
    files: {
      [`${CONFIG_DIRECTORY}/allow`]: 'github.com/halo/a x kw:1\n',
      [`${CONFIG_DIRECTORY}/keywords`]: 'alpha\nbeta\n',
      [`${POLICY}/keywords`]: 'alpha\n',
      [`${POLICY}/pass_hosts`]: 'a.example\n',
    },
  });
  await runAllow(w.context, w.ports, []);
  await runKeywords(w.context, w.ports, []);
  await runPass(w.context, w.ports, []);
  assert.equal(w.output.join(''), '✗ github.com/halo/a x kw:1\n✓ alpha\n✗ beta\n✓ a.example\n');
});

void test('pass add 与 keywords add 走同一条 rules-only 流程', async () => {
  const w = world({
    answers: [
      { kind: 'confirm', value: true },
      { kind: 'confirm', value: true },
    ],
    files: {
      [RELEASE_STATE]: COMMIT,
      [`${CONFIG_DIRECTORY}/config`]:
        'owners = halo\nlogin = halo\nidentity = Halo <halo@example.com>\n',
    },
  });
  assert.equal(await runPass(w.context, w.ports, ['add', 'gitlab.example.com']), 0);
  assert.match(
    w.writes.get(`${CONFIG_DIRECTORY}/config`) ?? '',
    /pass_hosts = gitlab\.example\.com\n$/,
  );
  assert.equal(await runKeywords(w.context, w.ports, ['add', 'secret-project']), 0);
  assert.equal(w.writes.get(`${CONFIG_DIRECTORY}/keywords`), 'secret-project\n');
  assert.equal(
    w.rootRunner.requests.filter((request) => request.args.includes('--rules-only')).length,
    2,
  );
});

void test('update：不确认就不调 root，暂存目录照样删；不是源码仓直接拒', async () => {
  const w = world({ answers: [{ kind: 'confirm', value: false }] });
  assert.equal(await runUpdate(w.context, w.ports, ['v1']), 1);
  assert.deepEqual(w.staged, [{ kind: 'git', repository: '/src/gitgator', revision: 'v1' }]);
  assert.equal(w.rootRunner.requests.length, 0);
  assert.deepEqual(w.removed, [STAGED.staging]);
  const outside = world({
    ports: {
      sourceCheckout: () =>
        Promise.resolve({
          ok: false,
          issue: {
            code: 'notSourceCheckout',
            launcher: '/usr/local/libexec/gitgator/current',
            config: '/home/.config/gitgator/config',
          },
        }),
    },
  });
  assert.equal(await runUpdate(outside.context, outside.ports, []), 1);
  assert.deepEqual(outside.staged, []);
  assert.match(
    outside.prompter.transcript.join('\n'),
    /installed version \(\/usr\/local\/libexec\/gitgator\/current\)[\s\S]*source = <absolute path of the checkout or package> to \/home\/\.config\/gitgator\/config/u,
  );
});

void test('update：确认后 activate 参数为 <hash> <staging> <commit>，不带 --rules-only', async () => {
  const w = world({ answers: [{ kind: 'confirm', value: true }] });
  assert.equal(await runUpdate(w.context, w.ports, []), 0);
  assert.deepEqual(w.staged, [{ kind: 'git', repository: '/src/gitgator', revision: 'HEAD' }]);
  assert.deepEqual(w.rootRunner.requests[0]?.args, [STAGED.hash, STAGED.staging, COMMIT]);
  // 从源 checkout 跑成功：记下 source（旧版迁移来的配置没有这一行）
  assert.deepEqual(w.remembered, ['/src/gitgator']);
});

void test('update：从配置的 source 解析出 checkout（已装版本上跑）时不改写 source', async () => {
  const w = world({
    answers: [{ kind: 'confirm', value: true }],
    ports: {
      sourceCheckout: () =>
        Promise.resolve({ ok: true, path: '/src/gitgator', kind: 'git', isLauncher: false }),
    },
  });
  assert.equal(await runUpdate(w.context, w.ports, []), 0);
  assert.deepEqual(w.remembered, []);
});

void test('update：npm 包来源按包导出，确认页带版本号；带 rev 直接拒、不导出', async () => {
  const specs: StageSpec[] = [];
  const packaged: Partial<DailyPorts> = {
    sourceCheckout: () =>
      Promise.resolve({ ok: true, path: '/npm/gitgator', kind: 'package', isLauncher: true }),
    stage: (spec) => {
      specs.push(spec);
      return Promise.resolve({
        kind: 'staged',
        staging: '/stage/gitgator-release',
        hash: 'f'.repeat(16),
        commit: COMMIT,
        subject: 'feat: demo',
        version: '1.2.3',
      });
    },
  };
  const w = world({ answers: [{ kind: 'confirm', value: true }], ports: packaged });
  assert.equal(await runUpdate(w.context, w.ports, []), 0);
  assert.deepEqual(specs, [{ kind: 'package', directory: '/npm/gitgator' }]);
  assert.ok(w.prompter.transcript.join('\n').includes(`1.2.3 · ${COMMIT} feat: demo`));
  assert.deepEqual(w.remembered, ['/npm/gitgator']);
  const pinned = world({ ports: packaged });
  assert.equal(await runUpdate(pinned.context, pinned.ports, ['v1']), 1);
  assert.equal(specs.length, 1);
  assert.match(pinned.prompter.transcript.join('\n'), /takes no revision v1/u);
});

void test('doctor --fix：按 install7 → install5 → readToken 逐项确认；令牌只走 stdin；修完重跑', async () => {
  const writeToken = fakeClassicToken('d');
  const readToken = fakeFineGrainedToken('e');
  const broken: DoctorReport = {
    findings: [{ id: 'readGate', severity: 'fail', detail: { owner: 'halo', error: 'expired' } }],
    fixes: ['readToken', 'install5', 'install7'],
    remoteCount: 1,
  };
  const healthy: DoctorReport = { findings: [], fixes: [], remoteCount: 1 };
  const reports = [broken, healthy];
  const w = world({
    answers: [
      { kind: 'confirm', value: true },
      { kind: 'confirm', value: true },
      { kind: 'password', value: writeToken },
      { kind: 'confirm', value: true },
      { kind: 'password', value: readToken },
    ],
    replies: new Map([
      ['install-step-seven.ts', done],
      ['install-step-five.ts', STEP_FIVE_UNREGISTERED],
    ]),
    ports: {
      doctor: () => Promise.resolve(reports.shift() ?? healthy),
      readToken: async (_config, askToken) => {
        const token = await askToken(
          'halo',
          'https://github.com/settings/personal-access-tokens/new',
        );
        assert.equal(token, readToken);
        return { kind: 'done', kept: [], issued: ['halo'] };
      },
    },
  });
  assert.equal(await runDoctor(w.context, w.ports, ['--fix']), 0);
  assert.deepEqual(
    w.rootRunner.requests.map((request) => [request.entry, request.isFreshPassword]),
    [
      ['install-step-seven.ts', true],
      ['install-step-five.ts', false],
      ['install-step-five.ts', false],
    ],
  );
  assertSecretOnlyOnStdin(w.rootRunner, writeToken);
  assert.equal(w.desktop.clipboardCleared, 2);
  assert.match(
    w.output.join(''),
    /^✗ The read-only token for halo failed the recheck: expired\. Next: gitgator read-token\n✓ All checks passed \(1 push destinations checked\)\n$/u,
  );
  w.prompter.assertDone();
});

void test('doctor --fix 第 5 步：已登记就不要令牌；没登记又没给，照报要令牌', async () => {
  const report: DoctorReport = { findings: [], fixes: ['install5'], remoteCount: 1 };
  const ports: Partial<DailyPorts> = { doctor: () => Promise.resolve(report) };
  const registered = world({
    answers: [{ kind: 'confirm', value: true }],
    replies: new Map([['install-step-five.ts', done]]),
    ports,
  });
  await runDoctor(registered.context, registered.ports, ['--fix']);
  assert.deepEqual(registered.desktop.opened, []);
  assert.equal(registered.rootRunner.requests.length, 1);
  registered.prompter.assertDone();

  const abandoned = world({
    answers: [
      { kind: 'confirm', value: true },
      { kind: 'password', value: undefined },
    ],
    replies: new Map([['install-step-five.ts', STEP_FIVE_UNREGISTERED]]),
    ports,
  });
  await runDoctor(abandoned.context, abandoned.ports, ['--fix']);
  assert.equal(abandoned.rootRunner.requests.length, 1);
  assert.match(abandoned.prompter.transcript.join('\n'), /first write PAT registration/u);
  abandoned.prompter.assertDone();
});

void test('read-token：用例拒绝时原样输出拒因', async () => {
  const w = world({
    ports: {
      readToken: () => Promise.resolve({ kind: 'refused', issue: { code: 'stageFiveMissing' } }),
    },
  });
  assert.equal(await runReadToken(w.context, w.ports, []), 1);
  assert.match(w.prompter.transcript.join('\n'), /Finish step 5 first.*gitgator install 5/u);
});

void test('uninstall：--dry-run 只列清单；实跑先开撤销页、确认，再 sudo 带 --purge', async () => {
  const plan: AdminLine = {
    kind: 'report',
    isDryRun: true,
    rows: [
      {
        id: 'helper',
        action: 'delete',
        target: '/usr/local/bin/git-remote-gitgator',
        reason: 'own',
      },
    ],
  };
  const purges: boolean[] = [];
  const uninstallPlan = (isPurge: boolean): Promise<AdminLine> => {
    purges.push(isPurge);
    return Promise.resolve(plan);
  };
  const dry = world({ ports: { uninstallPlan } });
  assert.equal(await runUninstall(dry.context, dry.ports, ['--dry-run']), 0);
  assert.equal(dry.rootRunner.requests.length, 0);
  assert.match(
    dry.output.join(''),
    /^delete \/usr\/local\/bin\/git-remote-gitgator: it is gitGator's/mu,
  );

  const real = world({
    answers: [{ kind: 'confirm', value: true }],
    replies: new Map([
      ['uninstall.ts', (): ReturnType<RootReply> => ({ exitCode: 0, line: plan })],
    ]),
    ports: { uninstallPlan },
  });
  assert.equal(await runUninstall(real.context, real.ports, ['--purge']), 0);
  assert.deepEqual(real.desktop.opened, ['https://github.com/settings/tokens']);
  assert.deepEqual(real.rootRunner.requests[0]?.args, [USER, '--purge']);
  assert.deepEqual(purges, [false, true]);
});

void test('log：两份日志合并倒序，默认 20 条；n 不是数字拒绝', async () => {
  const w = world({
    files: {
      '/log/push.jsonl':
        '{"ts":"2026-12-07T10:00:00","route":"gateway","verdict":"pass","repo":"halo/a"}\n',
      '/home/route.jsonl':
        '{"ts":"2026-12-07T11:00:00","route":"pass","host":"gitlab.com","repo":"g/r"}\n',
    },
  });
  assert.equal(await runLog(w.context, w.ports, []), 0);
  assert.deepEqual(
    w.output.map((line) => line.slice(0, 19)),
    ['2026-12-07T11:00:00', '2026-12-07T10:00:00'],
  );
  assert.equal(await runLog(w.context, w.ports, ['x']), 1);
});

void test('visibility：不给参数取 origin 的 owner/repo，问网关', async () => {
  const asked: string[] = [];
  const result: RunResult = {
    exitCode: 0,
    stdout: 'private\n',
    stdoutBytes: new Uint8Array(),
    stderr: '',
    timedOut: false,
  };
  const w = world({
    ports: {
      originUrl: () => Promise.resolve('git@github.com:Halo/Demo.git'),
      visibility: (slug) => {
        asked.push(slug);
        return Promise.resolve(result);
      },
    },
  });
  assert.equal(await runVisibility(w.context, w.ports, []), 0);
  assert.deepEqual(asked, ['halo/demo']);
  assert.equal(w.output.join(''), 'halo/demo  private\n');
  assert.equal(await runVisibility(w.context, w.ports, ['not a repo']), 1);
});

void test('probe / read-token 的写只经传入的 UserWrites：家目录不变、CliContext 的 runner 一次没调（install --dry-run 靠这条换记录器）', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'gg-daily-writes-'));
  try {
    const outside: string[] = [];
    const inside: string[] = [];
    const context: CliContext = {
      ...world().context,
      home,
      runner: {
        run: (command, args) => {
          outside.push([command, ...args].join(' '));
          return Promise.reject(new Error('context runner must not be used'));
        },
      },
    };
    // 一律「成功、无输出」，mktemp 给一个不存在的路径：全程合成，不落盘
    const runner: ProcessRunner = {
      run: (command, args) => {
        inside.push([command, ...args].join(' '));
        const template = args.find((word) => word.endsWith('XXXXXX')) ?? '';
        const stdout =
          path.basename(command) === 'mktemp' ? `${template.slice(0, -'XXXXXX'.length)}abc123` : '';
        return Promise.resolve({
          exitCode: 0,
          stdout,
          stdoutBytes: new TextEncoder().encode(stdout),
          stderr: '',
          timedOut: false,
        });
      },
    };
    const files: LocalFiles = {
      exists: () => Promise.resolve(false),
      writeText: (file): Promise<void> => {
        inside.push(`write ${file}`);
        return Promise.resolve();
      },
      copyOnce: (_from, to): Promise<boolean> => {
        inside.push(`copy ${to}`);
        return Promise.resolve(true);
      },
    };
    const ports = productionPorts(context, {
      runner,
      files,
      contents: () => ({
        readCanary: (): Promise<CanaryRead> =>
          Promise.resolve({ status: 404, isPrivate: false, expiry: { state: 'missing' } }),
        writeFile: (slug): Promise<ContentsWrite> => {
          inside.push(`PUT ${slug}`);
          return Promise.resolve({ status: 403, isRateLimited: false });
        },
      }),
    });
    const config: UserConfig = {
      ...CONFIG,
      canaries: [{ owner: 'halo', name: 'gitgator-canary', slug: 'halo/gitgator-canary' }],
    };
    await Promise.allSettled([
      ports.probe(config, 'deny'),
      ports.probe(config, 'allow'),
      ports.readToken(config, () => Promise.resolve(undefined)),
    ]);
    assert.deepEqual(outside, []);
    assert.deepEqual(readdirSync(home), []);
    assert.ok(inside.length > 0, 'probe / read-token did nothing');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
