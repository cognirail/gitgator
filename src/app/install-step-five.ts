// 装机第 5 步（root，要求 stage4 标记在）：登记写令牌 → 每个 owner 一个私有 canary → 以你的账号经网关推 canary
// → 闸门用例 → login 本人的 canary 记进可信状态（rotate 只推它）→ stage5 标记。
// 令牌只在内存与 0600 文件里：不进 argv、日志、异常与拒因。你的配置只经 asUser 读写，root 不打开你的文件。
import path from 'node:path';

import type { StepFiveIssue } from '../domain/admin-issue.ts';
import type { UserConfig } from '../domain/config.ts';
import { isSameOwner, type GithubRepository } from '../domain/github.ts';
import { GIT_CREDENTIALS, GIT_CREDENTIALS_NEXT, AUTH_HEADER_NEXT } from '../domain/write-token.ts';
import type { CheckLog } from '../port/check-log.ts';
import type { GithubAccount } from '../port/github-account.ts';
import type { GithubApi } from '../port/github-api.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import type { ProcessRunner } from '../port/process-runner.ts';
import type { ReleaseStore } from '../port/release-store.ts';

import { readRegisteredToken, verifyToken, writeNextCredentials } from './canary-credentials.ts';
import { ensureCanaries } from './canary-ensure.ts';
import { CanaryClient } from './canary-push.ts';
import { writeCanaryState } from './canary-state.ts';
import { Checks } from './checks.ts';
import { readUserConfig, UserShell, withCanaries } from './canary-user.ts';
import { AUTH_HEADER_FILE } from './gateway-check.ts';

const MARKER_MODE = 0o644;

export interface StepFivePaths {
  /** /var/db/gitgator：stage4 / stage5 标记与可信 canary 状态 */
  readonly state: string;
  /** 网关账号家目录 */
  readonly home: string;
  /** 你的 ~/.config/gitgator/config */
  readonly userConfig: string;
  /** 以你的账号建临时仓的父目录 */
  readonly workParent: string;
  /** 你那边跑的 git */
  readonly userGit: string;
}

export type StepFiveOutcome =
  | {
      readonly kind: 'done';
      readonly isTokenRegistered: boolean;
      readonly canaries: readonly string[];
      readonly created: readonly string[];
      /** 探针分支没删掉的 canary（空 canary 的首个分支成了默认分支，只提示） */
      readonly branchesLeft: readonly string[];
    }
  | { readonly kind: 'refused'; readonly issue: StepFiveIssue };

export interface StepFiveDependencies {
  readonly paths: StepFivePaths;
  readonly store: ReleaseStore;
  readonly inspector: PathInspector;
  readonly runner: ProcessRunner;
  /** 以你的账号、干净环境执行的前缀（生产 sudo -u <你> env -i HOME= PATH=<固定入口>:/usr/bin:/bin） */
  readonly asUser: readonly string[];
  /** 以这个令牌调 GitHub（核令牌、建仓） */
  readonly accountFor: (token: string) => GithubAccount;
  /** 以认证头文件查仓（要 private 字段） */
  readonly lookupWith: (authHeaderFile: string) => GithubApi;
  /** 每项验证结束各记一条（给人看的进度） */
  readonly checkLog: CheckLog;
  readonly now: () => Date;
}

class Refusal extends Error {
  readonly issue: StepFiveIssue;

  constructor(issue: StepFiveIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

function slugOf(canary: GithubRepository): string {
  return `${canary.owner}/${canary.name}`;
}

export class InstallStepFive {
  private readonly dependencies: StepFiveDependencies;
  private readonly shell: UserShell;
  private readonly checks: Checks;

  constructor(dependencies: StepFiveDependencies) {
    this.dependencies = dependencies;
    this.shell = new UserShell(dependencies.runner, dependencies.asUser);
    this.checks = new Checks(dependencies.checkLog, dependencies.now);
  }

  private async readConfig(): Promise<{ readonly text: string; readonly config: UserConfig }> {
    const file = this.dependencies.paths.userConfig;
    const read = await readUserConfig(this.shell, file);
    if (!read.ok) {
      throw new Refusal({ code: 'configUnreadable', file });
    }
    if (!read.parsed.ok) {
      throw new Refusal({ code: 'configInvalid', file });
    }
    return { text: read.text, config: read.parsed.config };
  }

  private async gatewayUid(): Promise<number> {
    const { inspector, paths } = this.dependencies;
    const status = await inspector.status(paths.home);
    if (status?.kind !== 'directory') {
      throw new Refusal({ code: 'homeUnexpected', home: paths.home });
    }
    return status.uid;
  }

  private async isRegistered(): Promise<boolean> {
    const { store, paths } = this.dependencies;
    const file = path.join(paths.home, GIT_CREDENTIALS);
    if ((await store.kind(file)) !== 'file') {
      return false;
    }
    const content = await store.readRegularFile(file);
    return content.length > 0;
  }

  /** 先校验后落盘：.new 两份写好再 rename 成正式名 */
  private async register(token: string | undefined, login: string): Promise<void> {
    const { store, paths, accountFor } = this.dependencies;
    if (token === undefined) {
      throw new Refusal({ code: 'tokenRequired' });
    }
    const issue = await verifyToken(token, login, accountFor);
    if (issue !== undefined) {
      throw new Refusal(issue);
    }
    const place = { store, home: paths.home, gatewayUid: await this.gatewayUid() };
    await writeNextCredentials(place, login, token);
    await store.rename(
      path.join(paths.home, AUTH_HEADER_NEXT),
      path.join(paths.home, AUTH_HEADER_FILE),
    );
    await store.rename(
      path.join(paths.home, GIT_CREDENTIALS_NEXT),
      path.join(paths.home, GIT_CREDENTIALS),
    );
  }

  /** 已登记就用正式 .gh-auth-header 里的令牌（同旧版） */
  private async apiToken(token: string | undefined, isRegistered: boolean): Promise<string> {
    if (!isRegistered && token !== undefined) {
      return token;
    }
    const header = path.join(this.dependencies.paths.home, AUTH_HEADER_FILE);
    const registered = await readRegisteredToken(this.dependencies.store, header);
    if (registered === undefined) {
      throw new Refusal({ code: 'headerUnreadable' });
    }
    return registered;
  }

  private async prepareCanaries(
    token: string,
    text: string,
    config: UserConfig,
  ): Promise<{
    readonly canaries: readonly GithubRepository[];
    readonly created: readonly string[];
  }> {
    const { accountFor, lookupWith, paths } = this.dependencies;
    const plan = await ensureCanaries(
      { account: accountFor(token), lookup: lookupWith(path.join(paths.home, AUTH_HEADER_FILE)) },
      config,
      async (canaries) => {
        if (!(await this.shell.writeText(paths.userConfig, withCanaries(text, canaries)))) {
          throw new Refusal({ code: 'configWriteFailed', file: paths.userConfig });
        }
      },
    );
    if (!plan.ok) {
      throw new Refusal(plan.issue);
    }
    return { canaries: plan.canaries, created: plan.created.map((canary) => slugOf(canary)) };
  }

  /** 每个 canary 推一次；返回没删掉分支的 canary */
  private async pushAll(
    client: CanaryClient,
    canaries: readonly GithubRepository[],
    config: UserConfig,
  ): Promise<readonly string[]> {
    const branchesLeft: string[] = [];
    for (const canary of canaries) {
      await this.checks.run({ key: 'canaryPush', canary: slugOf(canary) }, async () => {
        const result = await client.push(canary, config.identity);
        if (!result.isPushed) {
          throw new Refusal({
            code: 'canaryPushFailed',
            canary: slugOf(canary),
            output: result.output.slice(0, 500),
          });
        }
        if (result.isBranchLeft) {
          branchesLeft.push(slugOf(canary));
        }
      });
    }
    return branchesLeft;
  }

  async run(token: string | undefined): Promise<StepFiveOutcome> {
    const { store, paths, now } = this.dependencies;
    const { checks } = this;
    try {
      await checks.run({ key: 'previousStage', stage: 4 }, async () => {
        if ((await store.kind(path.join(paths.state, 'stage4'))) !== 'file') {
          throw new Refusal({ code: 'stageFourMissing' });
        }
      });
      const { text, config } = await checks.run({ key: 'userConfig', file: paths.userConfig }, () =>
        this.readConfig(),
      );
      await checks.run({ key: 'gatewayHome', home: paths.home }, () => this.gatewayUid());
      const { isRegistered, apiToken } = await checks.run({ key: 'writeToken' }, async () => {
        const isKept = await this.isRegistered();
        if (!isKept) {
          await this.register(token, config.login);
        }
        return { isRegistered: isKept, apiToken: await this.apiToken(token, isKept) };
      });
      const { canaries, created } = await checks.run({ key: 'canaries' }, () =>
        this.prepareCanaries(apiToken, text, config),
      );
      const client = new CanaryClient(this.shell, paths.userGit, paths.workParent, now);
      const branchesLeft = await this.pushAll(client, canaries, config);
      const [first] = canaries;
      // login 必在 owners 里（配置校验保证），所以一定有它本人的 canary
      const own = canaries.find((canary) => isSameOwner(canary.owner, config.login));
      if (first === undefined || own === undefined) {
        throw new Error('no canary for the gate or for login');
      }
      const gateCanary = slugOf(first);
      for (const [subject, gate] of [
        [{ key: 'gateSecretBlocked', canary: gateCanary }, client.gateSecret.bind(client)],
        [{ key: 'gateWorkflowPushed', canary: gateCanary }, client.gateWorkflow.bind(client)],
      ] as const) {
        await checks.run(subject, async () => {
          const issue = await gate(first, config.identity);
          if (issue !== undefined) {
            throw new Refusal(issue);
          }
        });
      }
      await checks.run({ key: 'stageMarker', stage: 5 }, async () => {
        await writeCanaryState(store, paths.state, own);
        await store.writeFile(
          path.join(paths.state, 'stage5'),
          `${now().toISOString()}\n`,
          MARKER_MODE,
        );
      });
      return {
        kind: 'done',
        isTokenRegistered: !isRegistered,
        canaries: canaries.map((canary) => slugOf(canary)),
        created,
        branchesLeft,
      };
    } catch (error) {
      if (error instanceof Refusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    }
  }
}
