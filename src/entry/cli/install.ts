// gitgator install [4-7] [--dry-run]（以你的账号）。不带步号 = 一键：缺配置先问答（第 1–3 步），再按 stage 标记续跑第 4–7 步，
// root 步经 RootRunner 拉起 admin 入口。--dry-run 走同一编排与同一用例：不 sudo，root 用例在本进程跑，所有带写能力的依赖换成记录器，
// 每个写动作打一行「将执行」，只有 root 读得到的打「看不到」。
import path from 'node:path';

import { DsclAccountDirectory } from '../../adapter/dscl-account-directory.ts';
import { FetchGithubAccount } from '../../adapter/fetch-github-account.ts';
import { FetchGithubApi } from '../../adapter/fetch-github-api.ts';
import { FetchGithubContents } from '../../adapter/fetch-github-contents.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { ProcessUserGitConfig } from '../../adapter/process-user-git-config.ts';
import { RecordingAccountDirectory } from '../../adapter/recording-account-directory.ts';
import { RecordingDesktop } from '../../adapter/recording-desktop.ts';
import { RecordingGithubAccount } from '../../adapter/recording-github-account.ts';
import { RecordingGithubContents } from '../../adapter/recording-github-contents.ts';
import { RecordingProcessRunner } from '../../adapter/recording-process-runner.ts';
import { isAccessDenied, RecordingReleaseStore } from '../../adapter/recording-release-store.ts';
import { RecordingUserGitConfig } from '../../adapter/recording-user-git-config.ts';
import { checkInitDone, InitConfig, type InitConfigPaths } from '../../app/init-config.ts';
import {
  InProcessRootRunner,
  INSTALL_STEPS,
  InstallFlow,
  type InstallFlowDependencies,
  type InstallRunMode,
  type InstallStep,
  type RootStep,
} from '../../app/install-flow.ts';
import {
  PRODUCTION_INSTALL_LAYOUT,
  rootSteps,
  type InstallStepsLayout,
  type Invoker,
  type StepPorts,
} from '../../app/install-root-steps.ts';
import type { ProbeOutcomeReport, ProbeWant } from '../../app/probe.ts';
import type { ReadTokenOutcome } from '../../app/read-token.ts';
import { scanPushTargets } from '../../app/push-targets.ts';
import type { InstallMessage } from '../../domain/admin-issue.ts';
import type { AdminLine } from '../../domain/admin-protocol.ts';
import type { UserConfig } from '../../domain/config.ts';
import type { RecordDryRun } from '../../domain/dry-run-record.ts';
import { GATEWAY_ACCOUNT } from '../../domain/gateway-account.ts';
import type { AdminCatalog } from '../../i18n/admin-catalog.ts';
import type { AccountDirectory } from '../../port/account-directory.ts';
import type { FileSystem } from '../../port/file-system.ts';
import type { LocalFiles } from '../../port/local-files.ts';
import type { PathInspector, PathStatus } from '../../port/path-inspector.ts';
import type { ProcessRunner } from '../../port/process-runner.ts';
import type { Prompter } from '../../port/prompter.ts';
import type { ReleaseStore } from '../../port/release-store.ts';
import type { RootRunner } from '../../port/root-runner.ts';
import type { UserGitConfig } from '../../port/user-git-config.ts';
import type { CheckLog } from '../../port/check-log.ts';

import { invokerOf, productionStepPorts } from '../admin/install-root-ports.ts';

import type { CliCommand, CliContext } from './context.ts';
import {
  adminCatalog,
  refuse,
  stageAndActivate,
  usageError,
  withConfig,
  type DailyPorts,
} from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';
import { runReadTokenSetup } from './read-token.ts';
import { sourceCheckout, userConfigFile } from './source-checkout.ts';

const GIT = '/usr/bin/git';
const SYSTEM_PATH = '/usr/bin:/bin';
const ANONYMOUS_TIMEOUT_MS = 10_000;
const PUBLIC_MEMBER = 204;
const USAGE = 'install [4-7] [--dry-run]';
const PROBE_MARKER_MODE = 0o600;
const STEP_OF_ENTRY: ReadonlyMap<string, InstallStep> = new Map([
  ['install-step-four.ts', 4],
  ['install-step-five.ts', 5],
  ['install-step-six.ts', 6],
  ['install-step-seven.ts', 7],
]);

/** 记录器版的 ReleaseStore 读视图：后续用例读到的是 dry-run 里「写过」的内容 */
function storeFileSystem(store: ReleaseStore, base: FileSystem): FileSystem {
  return {
    readBytes: (file) => store.readRegularFile(file),
    readText: async (file) => new TextDecoder().decode(await store.readRegularFile(file)),
    walk: (directory) => base.walk(directory),
    makeDirectory: (directory) => store.makeDirectory(directory, 0o755),
    removeFile: (file) => store.removeTree(file),
  };
}

/** 错误本身或它的 cause 链上有一层是「没权限读」 */
function isCausedByAccessDenied(error: unknown): boolean {
  for (let current: unknown = error; current !== undefined;) {
    if (isAccessDenied(current)) {
      return true;
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

/** 记录器之上的 lstat：dry-run 里「写过」的路径看得见、「删过」的看不见，其余照真文件 */
function storeInspector(store: ReleaseStore, base: PathInspector): PathInspector {
  return {
    status: async (file): Promise<PathStatus | undefined> => {
      const kind = await store.kind(file);
      if (kind === undefined) {
        return undefined;
      }
      let real: PathStatus | undefined;
      try {
        real = await base.status(file);
      } catch (error) {
        if (!isAccessDenied(error)) {
          throw error;
        }
      }
      return (
        real ?? { kind, uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0, mode: 0o600 }
      );
    },
    realPath: (file) => base.realPath(file),
    list: (directory) => store.list(directory),
    isExecutable: (file) => base.isExecutable(file),
  };
}

/** 写标记、拷文件都落进同一个记录器，第 5 步写的 stage5 第 6 步看得到 */
function storeLocalFiles(store: ReleaseStore): LocalFiles {
  return {
    exists: async (file) => (await store.kind(file)) !== undefined,
    writeText: (file, text, mode) => store.writeFile(file, text, mode),
    copyOnce: async (from, to, mode): Promise<boolean> => {
      if ((await store.kind(to)) !== undefined) {
        return true;
      }
      if ((await store.kind(from)) === undefined) {
        return false;
      }
      await store.writeFile(to, await store.readRegularFile(from), mode);
      return true;
    },
  };
}

/** dry-run：确认一律按「继续」，不问（旧版 confirm_stage 预演只打印）；其余照常 */
function autoConfirm(prompter: Prompter): Prompter {
  return {
    isInteractive: prompter.isInteractive,
    password: (message) => prompter.password(message),
    text: (message, options) => prompter.text(message, options),
    confirm: () => Promise.resolve(true),
    select: (message, choices) => prompter.select(message, choices),
    multiselect: (message, choices, initial) => prompter.multiselect(message, choices, initial),
    spin: (text) => prompter.spin(text),
    note: (level, text): void => {
      prompter.note(level, text);
    },
  };
}

export interface DryRunSetup {
  readonly layout: InstallStepsLayout;
  readonly invoker: Invoker;
  /** probe 与 read-token 用的配置（install 已校验过） */
  readonly config: UserConfig;
  readonly runner: ProcessRunner;
  readonly accounts: AccountDirectory;
  readonly store: ReleaseStore;
  readonly fileSystem: FileSystem;
  readonly gitConfig: UserGitConfig;
  readonly env: Readonly<Record<string, string>>;
  /** 本次 dry-run 预演过首装 activate：固定入口要真跑后才在 */
  readonly isEntryActivatePlanned: boolean;
}

function now(): Date {
  return new Date();
}

/** 由闸门推送的结果判出的拒因：预演里推送只记没做，这些结论判不了 */
const RECORDED_PUSH_VERDICTS: ReadonlySet<string> = new Set([
  'gateFailed',
  'gateSecretPassed',
  'gateSecretNotScanned',
  'gateWorkflowFailed',
]);

/** dry-run 记录器的出口：每条经 catalog 渲染成一行「将执行」或「看不到」 */
function dryRunWriter(context: CliContext): RecordDryRun {
  const catalog = adminCatalog(context);
  return (record): void => {
    const detail = record.detail === undefined ? {} : { detail: record.detail };
    const text = catalog.installMessage(
      record.kind === 'planned'
        ? { key: 'dryRun.planned', words: record.words }
        : { key: `dryRun.${record.kind}`, words: record.words, ...detail },
    );
    context.write(`${text}\n`);
  };
}

/**
 * 预演里写只记不做，验证「过没过」判不了（判不了的已由 undecidable 另记一行）：逐项验证记录不输出，
 * 免得把没真做的推送报成 ✓、把没真被拦的报成 ✗
 */
const DRY_RUN_CHECKS: CheckLog = {
  record(): void {
    // 不输出
  },
};

/**
 * --dry-run 的第 4–7 步：同一 InstallFlow、同一份 root 用例装配（productionStepPorts）与同一份 probe / read-token 接线（productionPorts），
 * 只把写端口换成记录器。写只是记下来，靠「写成了没有」下判断的结果（root 步的闸门推送、probe 的推送结果、read-token 的门）判不了：
 * 记一行「看不到」，补上该有的标记，接着预演后面的步骤。
 */
export async function dryRunSteps(
  context: CliContext,
  setup: DryRunSetup,
  steps: readonly InstallStep[],
  mode: InstallRunMode,
): Promise<number> {
  const record = dryRunWriter(context);
  const unseen = (words: readonly string[], detail?: string): void => {
    record({ kind: 'unseen', words, ...(detail === undefined ? {} : { detail }) });
  };
  const undecidable = (words: readonly string[], detail?: string): void => {
    record({ kind: 'undecidable', words, ...(detail === undefined ? {} : { detail }) });
  };
  const catalog = adminCatalog(context);
  const { layout, invoker, config } = setup;
  const store = new RecordingReleaseStore(setup.store, record);
  const runner = new RecordingProcessRunner(setup.runner, record);
  const files = storeLocalFiles(store);
  const fileSystem = storeFileSystem(store, setup.fileSystem);
  // 你自己的账号：不经 sudo，env 只为与 root 入口给的环境一致
  const asUser = ['/usr/bin/env', `HOME=${invoker.home}`, `PATH=${layout.entry}:${SYSTEM_PATH}`];
  const ports: StepPorts = {
    ...productionStepPorts(
      layout,
      invoker,
      runner,
      (user) => context.catalog.sudoersNote(user),
      DRY_RUN_CHECKS,
      asUser,
    ),
    store,
    accounts: new RecordingAccountDirectory(setup.accounts, record),
    inspector: storeInspector(store, new NodePathInspector()),
    fileSystem,
    files,
    gitConfig: new RecordingUserGitConfig(setup.gitConfig, record),
    accountFor: (token) =>
      new RecordingGithubAccount(
        new FetchGithubAccount(layout.gateway.apiBase, token, fetch),
        record,
      ),
    lookupWith: (header) => new FetchGithubApi(layout.gateway.apiBase, header, fileSystem, fetch),
  };
  const daily = productionPorts(context, {
    runner,
    files,
    contents: (token) =>
      new RecordingGithubContents(
        new FetchGithubContents({
          apiBase: layout.gateway.apiBase,
          token,
          fetchFunction: fetch,
          now,
        }),
        record,
      ),
  });
  const marker = (want: ProbeWant): string => path.join(invoker.home, `.gitgator-probe-${want}`);
  let refusals = 0;
  const previewPast =
    (step: RootStep, entry: string): RootStep =>
    async (args, stdin) => {
      const installStep = STEP_OF_ENTRY.get(entry);
      const markDone = async (): Promise<void> => {
        if (installStep !== undefined && (installStep !== 6 || args[0] === 'finish')) {
          await files.writeText(
            path.join(layout.state, `stage${String(installStep)}`),
            'dry-run\n',
            PROBE_MARKER_MODE,
          );
        }
      };
      let line: AdminLine;
      try {
        line = await step(args, stdin);
      } catch (error) {
        // 只有 root 读得到的文件：记录器已记「看不到 <路径>」，以你的账号预演判不下去，不算拒绝，接着预演后面的步
        if (!isCausedByAccessDenied(error)) {
          throw error;
        }
        await markDone();
        return { kind: 'done' };
      }
      if (line.kind !== 'refused') {
        return line;
      }
      const { code } = line.issue as { code?: unknown };
      const detail =
        installStep === undefined ? undefined : catalog.adminLine(`install${installStep}`, line);
      // 结论取决于只记没做的动作，不算拒绝：闸门推送；要你粘贴写令牌（不开申请页、不问、不清剪贴板，按已给令牌续）；
      // 本次预演过首装 activate 时入口还不在。其余拒因（配置、链接被占、读不到）照实算
      const isUndecidable =
        code === 'tokenRequired' ||
        (code === 'entryMissing' && setup.isEntryActivatePlanned) ||
        (typeof code === 'string' && RECORDED_PUSH_VERDICTS.has(code));
      if (isUndecidable) {
        undecidable([entry, ...args], detail);
      } else {
        refusals += 1;
        unseen([entry, ...args], detail);
      }
      await markDone();
      return { kind: 'done' };
    };
  const previewSteps = new Map<string, RootStep>();
  for (const [entry, step] of rootSteps(layout, invoker, ports)) {
    previewSteps.set(entry, previewPast(step, entry));
  }
  const outcome = await new InstallFlow({
    prompter: autoConfirm(context.prompter),
    desktop: new RecordingDesktop(record),
    rootRunner: new InProcessRootRunner(previewSteps),
    user: invoker.name,
    isStageDone: (step): Promise<boolean> =>
      files.exists(path.join(layout.state, `stage${String(step)}`)),
    isProbeMarked: (want): Promise<boolean> => files.exists(marker(want)),
    // 推送结果是记录器编的，判据下不了结论：不算拒绝，记「看不到」并按通过续
    probe: async (want): Promise<ProbeOutcomeReport> => {
      const report = await daily.probe(config, want);
      if (report.kind !== 'passed') {
        undecidable(['gitgator', 'probe', want]);
        await files.writeText(marker(want), `${now().toISOString()}\n`, PROBE_MARKER_MODE);
      }
      return { kind: 'passed', results: [] };
    },
    // dry-run 不问令牌：问到那一步就记「看不到」
    readToken: async (): Promise<ReadTokenOutcome> => {
      const read = await daily.readToken(config, (owner, url) => {
        undecidable(['gitgator', 'read-token', owner, url]);
        return Promise.resolve(undefined);
      });
      if (read.kind === 'refused') {
        unseen(['gitgator', 'read-token'], catalog.adminLine('readToken', read));
      }
      return { kind: 'done', kept: [], issued: [] };
    },
    plan: planFor(layout, invoker, catalog),
    describe: (source, line): string => catalog.adminLine(source, line),
    say: (message): string => catalog.installMessage(message),
  }).run(steps, mode);
  if (outcome.kind === 'stopped') {
    context.prompter.note('error', outcome.text);
    return 1;
  }
  return refusals === 0 ? 0 : 1;
}

/** 确认前展示的计划（旧版 confirm_stage） */
function planFor(
  layout: InstallStepsLayout,
  invoker: Invoker,
  catalog: AdminCatalog,
): InstallFlowDependencies['plan'] {
  const gitconfig = path.join(invoker.home, '.gitconfig');
  const messages: Readonly<Record<InstallStep, InstallMessage>> = {
    4: {
      key: 'plan.4',
      account: GATEWAY_ACCOUNT.name,
      sudoers: layout.sudoersFile,
      logDirectory: layout.logDirectory,
    },
    5: { key: 'plan.5', home: layout.gateway.home },
    6: { key: 'plan.6', gitconfig },
    7: { key: 'plan.7', gitconfig, links: layout.links },
  };
  return (step) => Promise.resolve([catalog.installMessage(messages[step])]);
}

/** examples 只从源码 checkout 读（已装版本里没有） */
function initPaths(home: string, source: string): InitConfigPaths {
  const config = userConfigFile(home);
  const directory = path.dirname(config);
  return {
    directory,
    config,
    keywords: path.join(directory, 'keywords'),
    allow: path.join(directory, 'allow'),
    exampleKeywords: path.join(source, 'examples', 'keywords'),
    exampleAllow: path.join(source, 'examples', 'allow'),
  };
}

async function anonymousStatus(url: string): Promise<number | undefined> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(ANONYMOUS_TIMEOUT_MS) });
    return response.status;
  } catch {
    // 推荐值查不到就让你手填，不拦安装
    return undefined;
  }
}

async function anonymousUserId(apiBase: string, login: string): Promise<number | undefined> {
  try {
    const response = await fetch(`${apiBase}/users/${encodeURIComponent(login)}`, {
      signal: AbortSignal.timeout(ANONYMOUS_TIMEOUT_MS),
    });
    const body: unknown = response.ok ? await response.json() : undefined;
    const id = typeof body === 'object' && body !== null && 'id' in body ? body.id : undefined;
    return typeof id === 'number' ? id : undefined;
  } catch {
    // 查不到 id：默认身份退化为不带 id 的 noreply，你可以改
    return undefined;
  }
}

/** 第 1–3 步：问答写配置（旧版 init_config） */
function initConfig(context: CliContext, layout: InstallStepsLayout, source: string): InitConfig {
  const fileSystem = new NodeFileSystem();
  const { apiBase } = layout.gateway;
  return new InitConfig({
    prompter: context.prompter,
    desktop: context.desktop,
    files: productionLocalFiles(),
    fileSystem,
    paths: initPaths(context.home, source),
    source,
    pushTargets: () =>
      scanPushTargets({
        runner: context.runner,
        git: GIT,
        scanRoot: context.home,
        env: context.env,
      }),
    isPublicMember: async (org, login) =>
      (await anonymousStatus(
        `${apiBase}/orgs/${encodeURIComponent(org)}/public_members/${encodeURIComponent(login)}`,
      )) === PUBLIC_MEMBER,
    userId: (login) => anonymousUserId(apiBase, login),
    say: (message) => adminCatalog(context).installMessage(message),
  });
}

function productionLocalFiles(): LocalFiles {
  return storeLocalFiles(new NodeReleaseStore(false));
}

function parseArgs(
  args: readonly string[],
): { steps: InstallStep[]; isDryRun: boolean; isOneShot: boolean } | undefined {
  const isDryRun = args.includes('--dry-run');
  const rest = args.filter((word) => word !== '--dry-run');
  if (rest.length === 0) {
    return { steps: [...INSTALL_STEPS], isDryRun, isOneShot: true };
  }
  const step = INSTALL_STEPS.find((candidate) => String(candidate) === rest[0]);
  return step === undefined || rest.length > 1
    ? undefined
    : { steps: [step], isDryRun, isOneShot: false };
}

/** install 运行处：固定位置与看入口的 lstat；测试换成临时布局与内存 inspector */
export interface InstallSite {
  readonly layout: InstallStepsLayout;
  readonly inspector: PathInspector;
}

const PRODUCTION_SITE: InstallSite = {
  layout: PRODUCTION_INSTALL_LAYOUT,
  inspector: new NodePathInspector(),
};

/** 固定入口不存在或是旧版真目录（同 SudoRootRunner 选可信入口、activate 换入口的判据）：第 4 步之前要先 activate */
async function requiresFirstActivate(site: InstallSite): Promise<boolean> {
  const status = await site.inspector.status(site.layout.entry);
  return status === undefined || status.kind === 'directory';
}

/** dry-run 的首装 activate：同一个 stageAndActivate，导出与 root 入口换成记录器，确认按「继续」 */
function firstActivatePreview(
  context: CliContext,
  ports: DailyPorts,
): { readonly context: CliContext; readonly ports: DailyPorts } {
  const write = dryRunWriter(context);
  const record = (...words: string[]): void => {
    write({ kind: 'planned', words });
  };
  const staging = '(dry-run staging)';
  return {
    context: {
      ...context,
      prompter: autoConfirm(context.prompter),
      rootRunner: {
        run: (request): ReturnType<RootRunner['run']> => {
          record(request.entry, ...request.args);
          return Promise.resolve({
            exitCode: 0,
            line: {
              kind: 'activated',
              release: staging,
              removed: [],
              left: [],
              // 真跑时 activate 带着导出的提交，会记下已装提交
              isCommitRecorded: true,
            },
          });
        },
        forget: (): Promise<void> => Promise.resolve(),
      },
    },
    ports: {
      ...ports,
      stage: (spec): ReturnType<DailyPorts['stage']> => {
        record('stage', spec.kind === 'git' ? spec.revision : spec.kind);
        return Promise.resolve({
          kind: 'staged',
          staging,
          hash: 'dry-run',
          commit: spec.kind === 'git' ? spec.revision : 'dry-run',
          subject: '(dry-run)',
        });
      },
      removeStaging: () => Promise.resolve(),
      // 记下源码 checkout 改的是你的配置：只记
      rememberSource: (checkout): Promise<void> => {
        record('write', path.join(ports.paths.configDirectory, 'config'), 'source =', checkout);
        return Promise.resolve();
      },
    },
  };
}

export async function runInstall(
  context: CliContext,
  args: readonly string[],
  ports: DailyPorts,
  site: InstallSite = PRODUCTION_SITE,
): Promise<number> {
  const parsed = parseArgs(args);
  if (parsed === undefined) {
    return usageError(context, USAGE);
  }
  const { layout } = site;
  // 问答与 dry-run 的前置检查要读 examples；单跑第 4–7 步不读
  if (parsed.isDryRun || parsed.isOneShot) {
    const checkout = await sourceCheckout(context.home);
    if (!checkout.ok) {
      return refuse(context, checkout.issue);
    }
    const paths = initPaths(context.home, checkout.path);
    if (parsed.isDryRun) {
      const missing = await checkInitDone(new NodeFileSystem(), paths);
      if (missing !== undefined) {
        return refuse(context, missing);
      }
    } else {
      const init = await initConfig(context, layout, checkout.path).run();
      if (init.kind === 'stopped') {
        return refuse(context, { code: 'configInvalid', issues: init.issues });
      }
    }
  }
  return withConfig(context, ports, async (config) => {
    // 首装：第 4 步要求入口已在，先走与 gitgator update 同一个用例 activate HEAD；入口已是链接就跳过。
    // 只在一键 install 或点名第 4 步时做；单点 5–7 在入口没装好时由 root 侧拒绝并提示 gitgator update
    const isEntryStep = parsed.isOneShot || parsed.steps.includes(4);
    const isFirstActivate = isEntryStep && (await requiresFirstActivate(site));
    if (isFirstActivate) {
      const preview = parsed.isDryRun ? firstActivatePreview(context, ports) : { context, ports };
      const activated = await stageAndActivate(preview.context, preview.ports, { kind: 'update' });
      if (activated !== 0) {
        return activated;
      }
    }
    return runSteps(context, ports, config, { ...parsed, isFirstActivate }, layout);
  });
}

async function runSteps(
  context: CliContext,
  ports: DailyPorts,
  config: UserConfig,
  parsed: {
    readonly steps: readonly InstallStep[];
    readonly isDryRun: boolean;
    readonly isOneShot: boolean;
    readonly isFirstActivate: boolean;
  },
  layout: InstallStepsLayout,
): Promise<number> {
  const invoker = invokerOf(context.user, context.home);
  // 只有一键 install 续跑看 stage 标记；gitgator install 5 这种显式点名照跑
  const mode: InstallRunMode = { isResume: parsed.isOneShot };
  if (parsed.isDryRun) {
    return dryRunSteps(
      context,
      {
        layout,
        invoker,
        config,
        runner: context.runner,
        accounts: new DsclAccountDirectory(context.runner),
        store: new NodeReleaseStore(false),
        fileSystem: new NodeFileSystem(),
        gitConfig: new ProcessUserGitConfig({
          git: GIT,
          file: path.join(context.home, '.gitconfig'),
          runner: context.runner,
          prefix: [],
          env: context.env,
        }),
        env: context.env,
        isEntryActivatePlanned: parsed.isFirstActivate,
      },
      parsed.steps,
      mode,
    );
  }
  const catalog = adminCatalog(context);
  const files = productionLocalFiles();
  const outcome = await new InstallFlow({
    prompter: context.prompter,
    desktop: context.desktop,
    rootRunner: context.rootRunner,
    user: context.user,
    isStageDone: (step): Promise<boolean> =>
      files.exists(path.join(layout.state, `stage${String(step)}`)),
    isProbeMarked: (want): Promise<boolean> =>
      files.exists(path.join(context.home, `.gitgator-probe-${want}`)),
    probe: (want): Promise<ProbeOutcomeReport> => ports.probe(config, want),
    readToken: (): Promise<ReadTokenOutcome> => runReadTokenSetup(context, ports, config),
    plan: planFor(layout, invoker, catalog),
    describe: (source, line): string => catalog.adminLine(source, line),
    say: (message): string => catalog.installMessage(message),
  }).run(parsed.steps, mode);
  if (outcome.kind === 'stopped') {
    context.prompter.note('error', outcome.text);
    return 1;
  }
  return 0;
}

export const installCommand: CliCommand = (context, args) =>
  runInstall(context, args, productionPorts(context));
