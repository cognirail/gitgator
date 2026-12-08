// 日常命令（update · allow · keywords · pass · rotate · read-token · probe · doctor · uninstall · log · visibility）共用的接缝：
// 用例与本机副作用都经 DailyPorts（生产实现在 daily-wiring.ts，测试给替身），交互经 CliContext。
// 给人看的文字一律经 admin catalog 渲染（拒因 = 原因 + 下一条命令）。令牌只在内存里，只经 RootRunner 的 stdin 或用例返回值传递。
import { FileNotFoundError, type FileSystem } from '../../port/file-system.ts';
import type { LocalFiles } from '../../port/local-files.ts';
import type { RunResult } from '../../port/process-runner.ts';
import type { ProbeOptions, ProbeOutcomeReport, ProbeWant } from '../../app/probe.ts';
import type { ReadTokenOutcome } from '../../app/read-token.ts';
import type { UpdateOutcome } from '../../app/release-update.ts';
import type { SourceCheckout } from '../../app/source-checkout.ts';
import type { UserConfigLoad } from '../../app/user-config-file.ts';
import { parseInstalledCommit, type RuleEdit } from '../../app/policy-edit.ts';
import type { AdminSource, CliIssue } from '../../domain/admin-issue.ts';
import type { AdminLine } from '../../domain/admin-protocol.ts';
import type { UserConfig } from '../../domain/config.ts';
import type { DoctorReport } from '../../domain/doctor-check.ts';
import {
  selectAdminCatalog,
  type AdminCatalog,
  type CliMessage,
} from '../../i18n/admin-catalog.ts';

import type { CliContext } from './context.ts';

/** 暂存从哪导出：源码仓的某个提交、npm 包（版本以 release.json 为准）、或已装版本（只改规则） */
export type StageSpec =
  | { readonly kind: 'git'; readonly repository: string; readonly revision: string }
  | { readonly kind: 'package'; readonly directory: string }
  | { readonly kind: 'installed'; readonly commit: string };

/** update / install 首装：导出来源目录的代码（revision 只对 git 来源有效）；rulesOnly：沿用已装代码，只换 policy */
export type ActivatePlan =
  | { readonly kind: 'update'; readonly revision?: string | undefined }
  | { readonly kind: 'rulesOnly'; readonly commit: string };

export type AskToken = (owner: string, url: string) => Promise<string | undefined>;

export interface DailyPaths {
  /** ~/.config/gitgator：config、keywords、allow */
  readonly configDirectory: string;
  /** 已装版本的 policy/（固定入口下） */
  readonly installedPolicy: string;
  /** <state>/release：activate 记下的已装提交 */
  readonly releaseState: string;
  readonly pushLog: string;
  readonly routeLog: string;
}

export interface DailyPorts {
  readonly paths: DailyPaths;
  readonly fileSystem: FileSystem;
  readonly localFiles: LocalFiles;
  readonly loadConfig: () => Promise<UserConfigLoad>;
  /** update 要从源码仓导出；装好的版本目录不是 git 仓 */
  readonly sourceCheckout: () => Promise<SourceCheckout>;
  /** activate 成功后把源 checkout 记进你配置的 source（同值不写）：之后从 PATH 上的已装版本跑也找得到 */
  readonly rememberSource: (checkout: string) => Promise<void>;
  /** 按来源导出代码并暂存 */
  readonly stage: (spec: StageSpec) => Promise<UpdateOutcome>;
  readonly removeStaging: (staging: string) => Promise<void>;
  readonly probe: (
    config: UserConfig,
    want: ProbeWant,
    options?: ProbeOptions,
  ) => Promise<ProbeOutcomeReport>;
  readonly readToken: (config: UserConfig, askToken: AskToken) => Promise<ReadTokenOutcome>;
  readonly doctor: (config: UserConfig) => Promise<DoctorReport>;
  /** 以你的账号跑 uninstall --dry-run（同一入口、同一判据） */
  readonly uninstallPlan: (isPurge: boolean) => Promise<AdminLine>;
  /** sudo -n -u gitgator <入口>/gitgator-serve visibility github.com/<slug> */
  readonly visibility: (slug: string) => Promise<RunResult>;
  /** 当前目录仓的 remote.origin.url；不在仓里或没设返回 undefined */
  readonly originUrl: () => Promise<string | undefined>;
  readonly today: () => string;
}

export const WRITE_TOKEN_REVOKE_PAGE = 'https://github.com/settings/tokens';
const USER_FILE_MODE = 0o644;
const FAILED_KINDS: ReadonlySet<string> = new Set(['refused', 'usage', 'error']);

export async function readOrEmpty(fileSystem: FileSystem, file: string): Promise<string> {
  try {
    return await fileSystem.readText(file);
  } catch (error) {
    if (error instanceof FileNotFoundError) {
      return '';
    }
    throw new Error(`cannot read ${file}`, { cause: error });
  }
}

export function adminCatalog(context: CliContext): AdminCatalog {
  return selectAdminCatalog(context.language);
}

export function refuse(context: CliContext, issue: CliIssue): number {
  context.prompter.note('error', adminCatalog(context).cliIssue(issue));
  return 1;
}

export function usageError(context: CliContext, usage: string): number {
  context.prompter.note('error', adminCatalog(context).usage(usage));
  return 1;
}

/** root 入口回的一行经 catalog 渲染：失败类记 error，其余按退出码记（不含令牌，入口协议保证） */
export function renderLine(
  context: CliContext,
  source: AdminSource,
  result: { readonly exitCode: number; readonly line: AdminLine },
): number {
  const isSuccess = result.exitCode === 0 && !FAILED_KINDS.has(result.line.kind);
  context.prompter.note(
    isSuccess ? 'success' : 'error',
    adminCatalog(context).adminLine(source, result.line),
  );
  return isSuccess ? 0 : 1;
}

/** 开申请页（打不开就把地址打出来）→ 隐藏回显读令牌 → 清剪贴板；放弃返回 undefined */
export async function askSecret(
  context: CliContext,
  url: string,
  message: string,
): Promise<string | undefined> {
  if (!(await context.desktop.openUrl(url))) {
    context.prompter.note('info', url);
  }
  const token = await context.prompter.password(message);
  if (token !== undefined) {
    await context.desktop.clearClipboard();
  }
  return token;
}

export async function withConfig(
  context: CliContext,
  ports: DailyPorts,
  run: (config: UserConfig) => Promise<number>,
): Promise<number> {
  const loaded = await ports.loadConfig();
  if (loaded.ok) {
    return run(loaded.config);
  }
  return refuse(
    context,
    'missing' in loaded
      ? { code: 'configMissing', path: loaded.missing }
      : { code: 'configInvalid', issues: loaded.issues },
  );
}

/** update 计划 → 暂存来源；来源目录找不到或 npm 包带了 rev 返回拒因 */
async function resolveStageSpec(
  ports: DailyPorts,
  plan: ActivatePlan,
): Promise<
  | { readonly ok: true; readonly spec: StageSpec; readonly remember?: string | undefined }
  | { readonly ok: false; readonly issue: CliIssue }
> {
  if (plan.kind === 'rulesOnly') {
    return { ok: true, spec: { kind: 'installed', commit: plan.commit } };
  }
  const checkout = await ports.sourceCheckout();
  if (!checkout.ok) {
    return checkout;
  }
  // 从 launcher 所在目录跑成功后记下 source，之后从 PATH 上的已装版本跑 update 也找得到它
  const remember = checkout.isLauncher ? checkout.path : undefined;
  if (checkout.kind === 'git') {
    const spec = {
      kind: 'git',
      repository: checkout.path,
      revision: plan.revision ?? 'HEAD',
    } as const;
    return { ok: true, spec, remember };
  }
  return plan.revision === undefined
    ? { ok: true, spec: { kind: 'package', directory: checkout.path }, remember }
    : { ok: false, issue: { code: 'revisionNotSupported', revision: plan.revision } };
}

function exportingMessage(spec: StageSpec): CliMessage {
  switch (spec.kind) {
    case 'git': {
      return { key: 'exporting', revision: spec.revision };
    }
    case 'package': {
      return { key: 'exportingPackage' };
    }
    case 'installed': {
      return { key: 'exportingInstalled' };
    }
  }
}

function stagedLabel(
  catalog: AdminCatalog,
  outcome: Extract<UpdateOutcome, { kind: 'staged' }>,
): string {
  const version = outcome.version === undefined ? '' : `${outcome.version} · `;
  const subject = outcome.subject ?? catalog.cliMessage({ key: 'installedCodeKept' });
  return `${version}${outcome.commit} ${subject}`;
}

/** 导出暂存 → 展示版本、提交与说明 → 确认 → activate；暂存目录用完即删（activate 已拷进 root 区） */
export async function stageAndActivate(
  context: CliContext,
  ports: DailyPorts,
  plan: ActivatePlan,
): Promise<number> {
  const resolved = await resolveStageSpec(ports, plan);
  if (!resolved.ok) {
    return refuse(context, resolved.issue);
  }
  const catalog = adminCatalog(context);
  const { spec } = resolved;
  const spinner = context.prompter.spin(catalog.cliMessage(exportingMessage(spec)));
  const outcome = await ports.stage(spec);
  if (outcome.kind === 'refused') {
    spinner.stop(false, catalog.updateIssue(outcome.issue));
    return 1;
  }
  // 激活前只给人看版本、提交与说明首行：diff 太大，终端里也没人读；哈希由 root 侧复算比对
  spinner.stop(true, stagedLabel(catalog, outcome));
  try {
    if (!(await context.prompter.confirm(catalog.cliMessage({ key: 'confirmActivate' }), false))) {
      context.prompter.note('info', catalog.cliMessage({ key: 'notActivated' }));
      return 1;
    }
    const flag = plan.kind === 'rulesOnly' ? ['--rules-only'] : [];
    const exitCode = renderLine(
      context,
      'activate',
      await context.rootRunner.run({
        entry: 'activate.ts',
        args: [outcome.hash, outcome.staging, outcome.commit, ...flag],
        isFreshPassword: true,
      }),
    );
    if (exitCode === 0 && resolved.remember !== undefined) {
      await ports.rememberSource(resolved.remember);
    }
    return exitCode;
  } finally {
    await ports.removeStaging(outcome.staging);
    await context.rootRunner.forget();
  }
}

/** 一步改规则：写你的配置 → 用已装提交重建 → activate --rules-only；已在且已生效就不重建 */
export async function applyRuleEdit(
  context: CliContext,
  ports: DailyPorts,
  file: string,
  edit: RuleEdit,
  isInstalled: (entry: string) => Promise<boolean>,
): Promise<number> {
  if (!edit.ok) {
    return refuse(context, edit.issue);
  }
  if (edit.isDuplicate) {
    if (await isInstalled(edit.entry)) {
      context.prompter.note(
        'info',
        adminCatalog(context).cliMessage({ key: 'alreadyActive', entry: edit.entry }),
      );
      return 0;
    }
  } else {
    await ports.localFiles.writeText(file, edit.text, USER_FILE_MODE);
    context.prompter.note(
      'success',
      adminCatalog(context).cliMessage({ key: 'saved', file, entry: edit.entry }),
    );
  }
  const commit = parseInstalledCommit(
    await readOrEmpty(ports.fileSystem, ports.paths.releaseState),
  );
  return commit === undefined
    ? refuse(context, { code: 'installedCommitMissing' })
    : stageAndActivate(context, ports, { kind: 'rulesOnly', commit });
}

export function writeStatus(
  context: CliContext,
  rows: readonly { readonly entry: string; readonly isActive: boolean }[],
): number {
  for (const row of rows) {
    context.write(`${row.isActive ? '✓' : '✗'} ${row.entry}\n`);
  }
  if (rows.some((row) => !row.isActive)) {
    context.prompter.note('info', adminCatalog(context).cliMessage({ key: 'inactiveEntries' }));
  }
  return 0;
}
