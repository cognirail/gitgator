// 装机第 6 步（root；同旧版 6.*）：撤掉你账号里能直写 GitHub 的旧凭据，再证明网关这条路仍通。
// 拆两段，中间由入口打开撤销页、等你撤完回车：
//   prepare — 第 5 步已完成、probe allow 已过、读路由已开、每个 owner 有 canary；退出 gh 登录；查到 internet password 只提醒。
//   finish  — 每个 owner 的 canary 经网关推一次都成功，写完成标记。
import path from 'node:path';

import type { StepSixIssue } from '../domain/admin-issue.ts';
import type { UserConfig } from '../domain/config.ts';
import { isSameOwner, type GithubRepository } from '../domain/github.ts';
import { isReadRouteOn } from '../domain/read-route.ts';
import type { PushAttempt } from '../port/canary-push.ts';
import type { CheckLog } from '../port/check-log.ts';
import type { LocalFiles } from '../port/local-files.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';

import type { UserShell } from './canary-user.ts';
import { Checks } from './checks.ts';
import { readRouteValues } from './read-token.ts';

const STAGE_FIVE = 'stage5';
const STAGE_SIX = 'stage6';
const MARKER_MODE = 0o644;
const GH_PATHS = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'] as const;

/** 撤销旧凭据的页面：ssh key、classic 令牌、fine-grained 令牌、已授权的 OAuth 应用 */
export const REVOKE_PAGES = [
  'https://github.com/settings/keys',
  'https://github.com/settings/tokens',
  'https://github.com/settings/personal-access-tokens',
  'https://github.com/settings/applications',
] as const;

export type StepSixPrepared =
  | { readonly kind: 'ready'; readonly isInternetPasswordFound: boolean }
  | { readonly kind: 'refused'; readonly issue: StepSixIssue };

export type StepSixFinished =
  { readonly kind: 'done' } | { readonly kind: 'refused'; readonly issue: StepSixIssue };

export interface StepSixDependencies {
  readonly config: UserConfig;
  /** /var/db/gitgator */
  readonly state: string;
  /** 你的账号家目录（probe 标记在这里） */
  readonly home: string;
  readonly credentialHelper: string;
  readonly security: string;
  /** 看标记在不在；写的只有 root 自己的完成标记 */
  readonly files: LocalFiles;
  readonly inspector: PathInspector;
  /** 以你的账号读 gitconfig */
  readonly gitConfig: UserGitConfig;
  /** 以你的账号跑 gh / security */
  readonly shell: UserShell;
  /** 以你的账号经网关推一次 canary（生产接 CanaryClient.push） */
  readonly pushViaGateway: (canary: GithubRepository) => Promise<PushAttempt>;
  /** 每项验证结束各记一条（给人看的进度） */
  readonly checkLog: CheckLog;
  readonly now: () => Date;
}

class Refusal extends Error {
  readonly issue: StepSixIssue;

  constructor(issue: StepSixIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

export class InstallStepSix {
  private readonly dependencies: StepSixDependencies;
  private readonly checks: Checks;

  constructor(dependencies: StepSixDependencies) {
    this.dependencies = dependencies;
    this.checks = new Checks(dependencies.checkLog, dependencies.now);
  }

  private async mustExist(file: string, refusal: StepSixIssue): Promise<void> {
    if (!(await this.dependencies.files.exists(file))) {
      throw new Refusal(refusal);
    }
  }

  private canaries(): readonly GithubRepository[] {
    return this.dependencies.config.owners.map((owner) => {
      const canary = this.dependencies.config.canaries.find((repository) =>
        isSameOwner(repository.owner, owner),
      );
      if (canary === undefined) {
        throw new Refusal({ code: 'canaryMissing', owner });
      }
      return canary;
    });
  }

  /** gh 不在、没登录、退出失败都不拦：这一步只是尽量清掉它存的令牌 */
  private async logoutGh(): Promise<void> {
    const { inspector, shell } = this.dependencies;
    for (const gh of GH_PATHS) {
      if (await inspector.isExecutable(gh)) {
        try {
          await shell.run(gh, ['auth', 'logout', '--hostname', 'github.com']);
        } catch {
          // 尽力而为：gh 起不来不影响后面的验收
        }
      }
    }
  }

  async prepare(): Promise<StepSixPrepared> {
    const { state, home, gitConfig, credentialHelper, shell, security } = this.dependencies;
    const { checks } = this;
    try {
      await checks.run({ key: 'previousStage', stage: 5 }, () =>
        this.mustExist(path.join(state, STAGE_FIVE), { code: 'stageFiveMissing' }),
      );
      const marker = path.join(home, '.gitgator-probe-allow');
      await checks.run({ key: 'probeMarker', marker }, () =>
        this.mustExist(marker, { code: 'probeAllowMissing', marker }),
      );
      await checks.run({ key: 'readRoute' }, async () => {
        if (!isReadRouteOn(await readRouteValues(gitConfig), credentialHelper)) {
          throw new Refusal({ code: 'readRouteOff' });
        }
      });
      await checks.run({ key: 'canaryPerOwner' }, () => Promise.resolve(this.canaries()));
      await checks.run({ key: 'ghLogout' }, () => this.logoutGh());
      const found = await shell.run(security, ['find-internet-password', '-s', 'github.com']);
      return { kind: 'ready', isInternetPasswordFound: found.exitCode === 0 };
    } catch (error) {
      if (error instanceof Refusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    }
  }

  async finish(): Promise<StepSixFinished> {
    const { pushViaGateway, files, state, now } = this.dependencies;
    try {
      for (const canary of this.canaries()) {
        const slug = `${canary.owner}/${canary.name}`;
        await this.checks.run({ key: 'canaryPush', canary: slug }, async () => {
          const attempt = await pushViaGateway(canary);
          if (!attempt.isPushed) {
            throw new Refusal({
              code: 'canaryPushFailed',
              canary: slug,
              detail: attempt.output.trim(),
            });
          }
        });
      }
      await this.checks.run({ key: 'stageMarker', stage: 6 }, () =>
        files.writeText(path.join(state, STAGE_SIX), `${now().toISOString()}\n`, MARKER_MODE),
      );
      return { kind: 'done' };
    } catch (error) {
      if (error instanceof Refusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    }
  }
}
