// install 编排（以你的账号；旧版 cmd_init 的第 4–7 步）：按 stage 标记断点续，每个 root 步先展示计划再确认，
// 经 RootRunner 拉起 root 入口（第一次 sudo -k 要新密码，之后沿用，结束 sudo -k）。probe 与 read-token 进程内调用。
// 写令牌只经 RootRunner 的 stdin 交给 root，不进 argv、不进返回值。
import type { AdminSource, InstallMessage, ProbeChannelResult } from '../domain/admin-issue.ts';
import type { AdminLine } from '../domain/admin-protocol.ts';
import type { Desktop } from '../port/desktop.ts';
import type { Prompter } from '../port/prompter.ts';
import type { RootRun, RootRunner } from '../port/root-runner.ts';

import { REVOKE_PAGES } from './install-step-six.ts';
import type { ProbeOutcomeReport, ProbeWant } from './probe.ts';
import type { ReadTokenOutcome } from './read-token.ts';

export const INSTALL_STEPS = [4, 5, 6, 7] as const;
export type InstallStep = (typeof INSTALL_STEPS)[number];

export const WRITE_TOKEN_PAGE =
  'https://github.com/settings/tokens/new?scopes=repo,workflow&description=gitgator';

/** probe deny 里还写得进的那一路 → 去哪个页面撤（ssh key；https 与 API 可能是 classic、fine-grained 或 OAuth 应用） */
const PAGES_BY_CHANNEL: Readonly<Record<ProbeChannelResult['channel'], readonly string[]>> = {
  ssh: REVOKE_PAGES.slice(0, 1),
  https: REVOKE_PAGES.slice(1),
  api: REVOKE_PAGES.slice(1),
};

/** deny 下这两种结果不用再撤：写不进，或这条路本来就没配 */
const SETTLED: ReadonlySet<ProbeChannelResult['outcome']> = new Set(['no', 'info']);
const FAILED_LINES: ReadonlySet<AdminLine['kind']> = new Set(['refused', 'error', 'usage']);

const ENTRIES: Readonly<Record<InstallStep, string>> = {
  4: 'install-step-four.ts',
  5: 'install-step-five.ts',
  6: 'install-step-six.ts',
  7: 'install-step-seven.ts',
};

export interface InstallFlowDependencies {
  readonly prompter: Prompter;
  readonly desktop: Desktop;
  readonly rootRunner: RootRunner;
  /** 你的账号短名：root 入口的第一个参数 */
  readonly user: string;
  readonly isStageDone: (step: InstallStep) => Promise<boolean>;
  /** ~/.gitgator-probe-<want> 在不在（旧版 probe_ok） */
  readonly isProbeMarked: (want: ProbeWant) => Promise<boolean>;
  readonly probe: (want: ProbeWant) => Promise<ProbeOutcomeReport>;
  readonly readToken: () => Promise<ReadTokenOutcome>;
  /** 每个 root 步确认前展示的计划（已渲染好的行） */
  readonly plan: (step: InstallStep) => Promise<readonly string[]>;
  /** 渲染 root 入口回的一行或 probe / read-token 的拒因（原因 + 下一条命令）；同一个 code 下一步按来源定 */
  readonly describe: (source: AdminSource, line: AdminLine) => string;
  /** 渲染编排自己的提示、确认与停下的原因 */
  readonly say: (message: InstallMessage) => string;
}

export interface InstallRunMode {
  /** 一键 install 续跑：已有 stageN 标记的步跳过。显式点名（gitgator install 5）照跑，各步本身幂等 */
  readonly isResume: boolean;
}

export type InstallFlowOutcome =
  | { readonly kind: 'done' }
  /** text：已渲染好的停下原因与下一条命令 */
  | { readonly kind: 'stopped'; readonly step: InstallStep; readonly text: string };

class Stop extends Error {
  readonly step: InstallStep;
  readonly text: string;

  constructor(step: InstallStep, text: string) {
    super(text);
    this.step = step;
    this.text = text;
  }
}

/** 第 5 步空 stdin 跑出的拒绝：还没登记写令牌，要一枚 */
export function isTokenRequired(line: AdminLine): boolean {
  const issue = line.issue as { readonly code?: unknown } | undefined;
  return line.kind === 'refused' && issue?.code === 'tokenRequired';
}

function stepSource(step: InstallStep): AdminSource {
  return `install${step}`;
}

/** probe deny 里没过的通道对应的撤销页，去重保序 */
export function pagesToRevoke(report: ProbeOutcomeReport): readonly string[] {
  const stillWritable =
    report.kind === 'refused' && report.issue.code === 'probeFailed'
      ? report.issue.results.filter((result) => !SETTLED.has(result.outcome))
      : [];
  return [...new Set(stillWritable.flatMap((result) => PAGES_BY_CHANNEL[result.channel]))];
}

export class InstallFlow {
  private readonly dependencies: InstallFlowDependencies;
  private isPasswordCached = false;

  constructor(dependencies: InstallFlowDependencies) {
    this.dependencies = dependencies;
  }

  private async root(
    step: InstallStep,
    args: readonly string[],
    stdin?: string,
  ): Promise<AdminLine> {
    const { rootRunner, user } = this.dependencies;
    const result = await rootRunner.run({
      entry: ENTRIES[step],
      args: [user, ...args],
      ...(stdin === undefined ? {} : { stdin }),
      isFreshPassword: !this.isPasswordCached,
    });
    this.isPasswordCached = true;
    return result.line;
  }

  private async rootStep(
    step: InstallStep,
    args: readonly string[] = [],
    stdin?: string,
  ): Promise<void> {
    const line = await this.root(step, args, stdin);
    if (FAILED_LINES.has(line.kind)) {
      throw new Stop(step, this.dependencies.describe(stepSource(step), line));
    }
  }

  private async confirmPlan(step: InstallStep): Promise<void> {
    const { prompter, plan, say } = this.dependencies;
    const lines = await plan(step);
    for (const line of lines) {
      prompter.note('info', line);
    }
    if (!(await prompter.confirm(say({ key: 'flow.confirm', step }), true))) {
      throw new Stop(step, say({ key: 'flow.cancelled', step }));
    }
  }

  private async probeOrStop(step: InstallStep, want: ProbeWant): Promise<ProbeOutcomeReport> {
    const report = await this.dependencies.probe(want);
    if (report.kind === 'refused' && report.issue.code !== 'probeFailed') {
      throw new Stop(step, this.dependencies.describe('probe', report));
    }
    return report;
  }

  /** 已登记就不要令牌：先空行跑；root 说要令牌才开申请页、隐藏输入、清剪贴板，再跑一次 */
  private async stepFive(): Promise<void> {
    const { prompter, desktop, say } = this.dependencies;
    await this.confirmPlan(5);
    const first = await this.root(5, [], '');
    if (!isTokenRequired(first)) {
      if (first.kind === 'refused') {
        throw new Stop(5, this.dependencies.describe('install5', first));
      }
      return;
    }
    if (!(await desktop.openUrl(WRITE_TOKEN_PAGE))) {
      prompter.note('info', WRITE_TOKEN_PAGE);
    }
    const token = await prompter.password(say({ key: 'flow.writeToken' }));
    await desktop.clearClipboard();
    if (token === undefined) {
      throw new Stop(5, say({ key: 'flow.tokenNotGiven' }));
    }
    await this.rootStep(5, [], `${token}\n`);
  }

  /** 旧版：正控 probe allow → read-token → root 第 6 步（撤旧凭据前后两段，中间只开还写得进的那几路的撤销页） */
  private async stepSix(): Promise<void> {
    const { prompter, desktop, isProbeMarked, readToken, say } = this.dependencies;
    if (!(await isProbeMarked('allow'))) {
      const allow = await this.probeOrStop(6, 'allow');
      if (allow.kind === 'refused') {
        throw new Stop(6, this.dependencies.describe('probe', allow));
      }
    }
    const read = await readToken();
    if (read.kind === 'refused') {
      throw new Stop(6, this.dependencies.describe('readToken', read));
    }
    await this.confirmPlan(6);
    await this.rootStep(6, ['prepare']);
    const pages = pagesToRevoke(await this.probeOrStop(6, 'deny'));
    for (const page of pages) {
      if (!(await desktop.openUrl(page))) {
        prompter.note('info', page);
      }
    }
    if (pages.length > 0 && !(await prompter.confirm(say({ key: 'flow.revoked' }), false))) {
      throw new Stop(6, say({ key: 'flow.cancelled', step: 6 }));
    }
    await this.rootStep(6, ['finish']);
  }

  /** 旧版：probe deny 不过就提示再撤、重试，直到过或你放弃；再展示计划、确认、root 第 7 步 */
  private async stepSeven(): Promise<void> {
    const { prompter, isProbeMarked, describe, say } = this.dependencies;
    while (!(await isProbeMarked('deny'))) {
      const deny = await this.probeOrStop(7, 'deny');
      if (deny.kind === 'passed') {
        break;
      }
      prompter.note('warn', describe('probe', deny));
      if (!(await prompter.confirm(say({ key: 'flow.retryProbeDeny' }), true))) {
        throw new Stop(7, describe('probe', deny));
      }
    }
    await this.confirmPlan(7);
    await this.rootStep(7);
  }

  private async runStep(step: InstallStep): Promise<void> {
    switch (step) {
      case 4: {
        await this.confirmPlan(4);
        await this.rootStep(4);
        return;
      }
      case 5: {
        await this.stepFive();
        return;
      }
      case 6: {
        await this.stepSix();
        return;
      }
      case 7: {
        await this.stepSeven();
      }
    }
  }

  /** steps 按序跑；续跑模式下已完成的跳过（断点续）。任一步失败就停在那一步，后面的不跑 */
  async run(steps: readonly InstallStep[], mode: InstallRunMode): Promise<InstallFlowOutcome> {
    const { prompter, isStageDone, rootRunner, say } = this.dependencies;
    try {
      for (const [index, step] of steps.entries()) {
        const position = { index: index + 1, total: steps.length, step };
        if (mode.isResume && (await isStageDone(step))) {
          prompter.note('success', say({ key: 'flow.stepSkipped', ...position }));
          continue;
        }
        prompter.note('step', say({ key: 'flow.stepStart', ...position }));
        await this.runStep(step);
        prompter.note('success', say({ key: 'flow.stepDone', ...position }));
      }
      return { kind: 'done' };
    } catch (error) {
      if (error instanceof Stop) {
        return { kind: 'stopped', step: error.step, text: error.text };
      }
      throw error;
    } finally {
      if (this.isPasswordCached) {
        await rootRunner.forget();
      }
    }
  }
}

/** root 入口在本进程里的替身：入口名 → 用例（参数不含开头的账号短名） */
export type RootStep = (args: readonly string[], stdin: string | undefined) => Promise<AdminLine>;

/** install --dry-run：不 sudo，把 root 入口换成本进程里接了记录器的同一用例 */
export class InProcessRootRunner implements RootRunner {
  private readonly steps: ReadonlyMap<string, RootStep>;

  constructor(steps: ReadonlyMap<string, RootStep>) {
    this.steps = steps;
  }

  async run(request: RootRun): Promise<{ readonly exitCode: number; readonly line: AdminLine }> {
    const step = this.steps.get(request.entry);
    if (step === undefined) {
      throw new Error(`no in-process step for ${request.entry}`);
    }
    const line = await step(request.args.slice(1), request.stdin);
    return { exitCode: line.kind === 'refused' ? 1 : 0, line };
  }

  forget(): Promise<void> {
    return Promise.resolve();
  }
}
