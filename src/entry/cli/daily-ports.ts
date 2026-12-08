// 日常命令（update · allow · keywords · pass · rotate · read-token · probe · doctor · uninstall · log · visibility）共用的接缝：
// 用例与本机副作用都经 DailyPorts（生产实现在 daily-wiring.ts，测试给替身），交互经 CliContext。
// 给人看的文字一律经 admin catalog 渲染（拒因 = 原因 + 下一条命令）。令牌只在内存里，只经 RootRunner 的 stdin 或用例返回值传递。
import { FileNotFoundError, type FileSystem } from '../../port/file-system.ts';
import type { LocalFiles } from '../../port/local-files.ts';
import type { RunResult } from '../../port/process-runner.ts';
import type { ProbeOutcomeReport, ProbeWant } from '../../app/probe.ts';
import type { ReadTokenOutcome } from '../../app/read-token.ts';
import type { UpdateOutcome } from '../../app/release-update.ts';
import type { SourceCheckout } from '../../app/source-checkout.ts';
import type { UserConfigLoad } from '../../app/user-config-file.ts';
import { parseInstalledCommit, type RuleEdit } from '../../app/policy-edit.ts';
import type { AdminSource, CliIssue } from '../../domain/admin-issue.ts';
import type { AdminLine } from '../../domain/admin-protocol.ts';
import type { UserConfig } from '../../domain/config.ts';
import type { DoctorReport } from '../../domain/doctor-check.ts';
import { selectAdminCatalog, type AdminCatalog } from '../../i18n/admin-catalog.ts';

import type { CliContext } from './context.ts';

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
  /** 从 repository（已解析的源 checkout）导出 revision 并暂存 */
  readonly stage: (revision: string, repository: string) => Promise<UpdateOutcome>;
  /** 已装版本 vs 暂存目录的 diff 文本；首装没有已装版本时为空 */
  readonly difference: (staging: string) => Promise<string>;
  readonly removeStaging: (staging: string) => Promise<void>;
  readonly probe: (config: UserConfig, want: ProbeWant) => Promise<ProbeOutcomeReport>;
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

/** 导出暂存 → 展示差异与哈希 → 确认 → activate；暂存目录用完即删（activate 已拷进 root 区） */
export async function stageAndActivate(
  context: CliContext,
  ports: DailyPorts,
  revision: string,
  isRulesOnly: boolean,
): Promise<number> {
  const checkout = await ports.sourceCheckout();
  if (!checkout.ok) {
    return refuse(context, checkout.issue);
  }
  const catalog = adminCatalog(context);
  const spinner = context.prompter.spin(catalog.cliMessage({ key: 'exporting', revision }));
  const outcome = await ports.stage(revision, checkout.path);
  if (outcome.kind === 'refused') {
    spinner.stop(false, catalog.updateIssue(outcome.issue));
    return 1;
  }
  spinner.stop(true, outcome.commit);
  try {
    const difference = await ports.difference(outcome.staging);
    if (difference !== '') {
      context.write(difference.endsWith('\n') ? difference : `${difference}\n`);
    }
    context.write(`hash   ${outcome.hash}\ncommit ${outcome.commit}\n`);
    if (
      !(await context.prompter.confirm(
        catalog.cliMessage({ key: 'confirmActivate', hash: outcome.hash }),
        false,
      ))
    ) {
      context.prompter.note('info', catalog.cliMessage({ key: 'notActivated' }));
      return 1;
    }
    const flag = isRulesOnly ? ['--rules-only'] : [];
    const exitCode = renderLine(
      context,
      'activate',
      await context.rootRunner.run({
        entry: 'activate.ts',
        args: [outcome.hash, outcome.staging, outcome.commit, ...flag],
        isFreshPassword: true,
      }),
    );
    // 从源 checkout 里跑成功：记下 source，之后从 PATH 上的已装版本跑 update / 改规则也找得到它
    if (exitCode === 0 && checkout.isLauncher) {
      await ports.rememberSource(checkout.path);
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
    : stageAndActivate(context, ports, commit, true);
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
