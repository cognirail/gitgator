// 装机第 7 步（root，第 6 步之后）：/usr/local/bin 的链接（git-remote-gitgator、gitgator、gh-read） → 首次改写前备份你的 ~/.gitconfig
// → 四条全局 pushInsteadOf 并读回 → 新克隆闸门（全新克隆、不加任何参数直接推送，正常推送要过、含密钥的要被拦）→ 完成标记。
// 改你的 gitconfig 与跑 git 都经 asUser 前缀以你的账号执行；链接与标记以 root 写。
import { randomBytes } from 'node:crypto';
import path from 'node:path';

import type { NewCloneGateStep, StepSevenIssue } from '../domain/admin-issue.ts';
import type { Identity } from '../domain/identity.ts';
import { isOwnLink, linkTarget } from '../domain/install-layout.ts';
import {
  GITCONFIG_ABSENT_SUFFIX,
  GITCONFIG_BACKUP_SUFFIX,
  isPushRouteOn,
  PROBE_MARKERS,
  PUSH_PREFIXES,
  pushRouteKey,
} from '../domain/push-route.ts';
import type { CheckLog } from '../port/check-log.ts';
import type { LinkReader } from '../port/link-reader.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import type { ReleaseStore } from '../port/release-store.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';
import { isScanHit } from './canary-push.ts';
import { Checks } from './checks.ts';
import { readUserConfig, type UserShell } from './canary-user.ts';

const SHARED_DIRECTORY = 0o755;
const MARKER_MODE = 0o644;
const STAGE_MARKER = 'stage7';
const PREVIOUS_MARKER = 'stage6';
/** 闸门要被拦下的样例：运行时拼出，源码里不出现形似密钥的字面量 */
const SAMPLE_SECRET = `AKIA${'Q'.repeat(16)}`;
const PROBE_BRANCH_PREFIX = 'gg-probe-';
const MS_PER_SECOND = 1000;
const RANDOM_BYTES = 3;

export interface StepSevenPaths {
  /** 固定入口：每个链接指向 <入口>/<同名启动器> */
  readonly entry: string;
  /** PATH 上的链接（生产 PRODUCTION_LAYOUT.links） */
  readonly links: readonly string[];
  /** /var/db/gitgator */
  readonly state: string;
  /** 你的家目录：probe 标记在这里 */
  readonly userHome: string;
  /** 你的 ~/.gitconfig */
  readonly gitconfig: string;
  /** ~/.config/gitgator/config */
  readonly userConfig: string;
  /** 闸门克隆用的上游前缀（生产 https://github.com/） */
  readonly upstreamBase: string;
  readonly git: string;
}

export type StepSevenOutcome =
  | {
      readonly kind: 'done';
      readonly isLinkCreated: boolean;
      readonly isBackupTaken: boolean;
      /** 推成功但删不掉的一次性探针分支（只告警） */
      readonly leftBranches: readonly string[];
    }
  | { readonly kind: 'refused'; readonly issue: StepSevenIssue };

export interface StepSevenDependencies {
  readonly paths: StepSevenPaths;
  readonly inspector: PathInspector;
  readonly links: LinkReader;
  readonly store: ReleaseStore;
  /** 以你的账号执行（生产 sudo -u <你> env -i HOME= PATH=） */
  readonly shell: UserShell;
  readonly gitConfig: UserGitConfig;
  /** 每项验证结束各记一条（给人看的进度） */
  readonly checkLog: CheckLog;
  readonly now: () => Date;
}

class Refusal extends Error {
  readonly issue: StepSevenIssue;

  constructor(issue: StepSevenIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

/** 旧版 helper_ours：是链接、readlink 恰为 <入口>/<同名启动器> */
export async function isLinkOwn(links: LinkReader, link: string, entry: string): Promise<boolean> {
  return isOwnLink(await links.readLink(link), entry, link);
}

/** 旧版 route_ok：四个键各恰好一个值、等于前缀本身 */
export async function isPushRouteConfigured(gitConfig: UserGitConfig): Promise<boolean> {
  const values = new Map<string, readonly string[] | undefined>();
  for (const prefix of PUSH_PREFIXES) {
    values.set(pushRouteKey(prefix), await gitConfig.getAll(pushRouteKey(prefix)));
  }
  return isPushRouteOn(values);
}

export class InstallStepSeven {
  private readonly dependencies: StepSevenDependencies;
  private readonly checks: Checks;

  constructor(dependencies: StepSevenDependencies) {
    this.dependencies = dependencies;
    this.checks = new Checks(dependencies.checkLog, dependencies.now);
  }

  private async mustBeFile(file: string, refusal: StepSevenIssue): Promise<void> {
    if (!(await this.isFile(file))) {
      throw new Refusal(refusal);
    }
  }

  private async isFile(file: string): Promise<boolean> {
    const status = await this.dependencies.inspector.status(file);
    return status?.kind === 'file';
  }

  /** login 的 canary 与配置里的提交身份（网关要求 author / committer 等于它，旧版 ID_NAME / ID_EMAIL） */
  private async loginCanary(): Promise<{ readonly slug: string; readonly identity: Identity }> {
    const { shell, paths } = this.dependencies;
    const read = await readUserConfig(shell, paths.userConfig);
    if (!read.ok || !read.parsed.ok) {
      throw new Refusal({ code: 'configUnreadable' });
    }
    const { login, canaries, identity } = read.parsed.config;
    const canary = canaries.find((item) => item.owner.toLowerCase() === login.toLowerCase());
    if (canary === undefined) {
      throw new Refusal({ code: 'loginCanaryMissing' });
    }
    return { slug: canary.slug, identity };
  }

  /**
   * 已是本工具的链接不动；该位置有别的东西（指向别处、普通文件、悬空链接）拒绝；否则新建。
   * 先全部判完再建：任何一个要拒时一个都不建。返回是否新建了至少一个。
   */
  private async linkCommands(): Promise<boolean> {
    const { inspector, links, store, paths } = this.dependencies;
    const missing: string[] = [];
    for (const link of paths.links) {
      if (await isLinkOwn(links, link, paths.entry)) {
        continue;
      }
      if ((await inspector.status(link)) !== undefined) {
        throw new Refusal({ code: 'foreignHelperLink', path: link });
      }
      missing.push(link);
    }
    for (const link of missing) {
      await store.makeDirectory(path.dirname(link), SHARED_DIRECTORY);
      await store.makeSymlink(linkTarget(paths.entry, link), link);
      await store.setRootOwner(link);
    }
    return missing.length > 0;
  }

  /** 只备份一次、从不覆盖：有 gitconfig 就 cp -p，没有就留 .absent 标记 */
  private async backupGitconfig(): Promise<boolean> {
    const { inspector, shell, paths } = this.dependencies;
    const backup = `${paths.gitconfig}${GITCONFIG_BACKUP_SUFFIX}`;
    const absent = `${paths.gitconfig}${GITCONFIG_ABSENT_SUFFIX}`;
    if (
      (await inspector.status(backup)) !== undefined ||
      (await inspector.status(absent)) !== undefined
    ) {
      return false;
    }
    const result =
      (await inspector.status(paths.gitconfig)) === undefined
        ? await shell.run('/usr/bin/touch', [absent])
        : await shell.run('/bin/cp', ['-p', paths.gitconfig, backup]);
    if (result.exitCode !== 0) {
      throw new Refusal({ code: 'backupFailed', detail: result.stderr.trim() });
    }
    return true;
  }

  private async routeOn(): Promise<void> {
    const { gitConfig } = this.dependencies;
    for (const prefix of PUSH_PREFIXES) {
      await gitConfig.replaceAll(pushRouteKey(prefix), prefix);
    }
    if (!(await isPushRouteConfigured(gitConfig))) {
      throw new Refusal({ code: 'routeNotOn' });
    }
  }

  private async git(
    cwd: string,
    args: readonly string[],
  ): Promise<{ ok: boolean; output: string }> {
    const result = await this.dependencies.shell.run(this.dependencies.paths.git, args, { cwd });
    return { ok: result.exitCode === 0, output: `${result.stdout}${result.stderr}` };
  }

  private async isGitOk(cwd: string, args: readonly string[]): Promise<boolean> {
    const result = await this.git(cwd, args);
    return result.ok;
  }

  private async isCommitted(directory: string, file: string, text: string): Promise<boolean> {
    const isWritten = await this.dependencies.shell.writeText(path.join(directory, file), text);
    // 同一秒重跑时 README 内容不变：允许空提交，推送照样要经网关
    const commit = ['commit', '--quiet', '--allow-empty', '-m', `gitgator gate ${file}`];
    return (
      isWritten &&
      (await this.isGitOk(directory, ['add', '--', file])) &&
      (await this.isGitOk(directory, commit))
    );
  }

  private gateFailure(step: NewCloneGateStep, detail: string): Refusal {
    return new Refusal({ code: 'gateFailed', step, detail: detail.trim() });
  }

  /**
   * 旧版 probe_push：推一次性分支 gg-probe-<秒>-<随机>，不动 canary 默认分支；推成功就删掉，
   * 删不掉记进 left（新建空 canary 第一次推的分支会成为默认分支，删不掉，留着不影响）
   */
  private async probePush(
    directory: string,
    left: string[],
  ): Promise<{ ok: boolean; output: string }> {
    const seconds = String(Math.floor(this.dependencies.now().getTime() / MS_PER_SECOND));
    const branch = `${PROBE_BRANCH_PREFIX}${seconds}-${randomBytes(RANDOM_BYTES).toString('hex')}`;
    const push = await this.git(directory, [
      'push',
      '--quiet',
      'origin',
      `HEAD:refs/heads/${branch}`,
    ]);
    if (
      push.ok &&
      !(await this.isGitOk(directory, ['push', '--quiet', 'origin', `:refs/heads/${branch}`]))
    ) {
      left.push(branch);
    }
    return push;
  }

  /** 旧版 new_clone_gate：全新克隆不加任何参数推送——只靠全局改写与 helper 链接把推送送进网关 */
  private async newCloneGate(
    canary: string,
    identity: Identity,
    directory: string,
  ): Promise<readonly string[]> {
    const { paths, now } = this.dependencies;
    await this.checks.run({ key: 'gateClone', canary }, async () => {
      const clone = await this.git('/', [
        'clone',
        '--quiet',
        `${paths.upstreamBase}${canary}.git`,
        directory,
      ]);
      if (!clone.ok) {
        throw this.gateFailure('clone', clone.output);
      }
    });
    await this.git(directory, ['config', 'user.name', identity.name]);
    await this.git(directory, ['config', 'user.email', identity.email]);
    const left: string[] = [];
    await this.checks.run({ key: 'gatePush', canary }, async () => {
      const stamp = now().toISOString();
      if (!(await this.isCommitted(directory, 'README.md', `gitgator gate ${stamp}\n`))) {
        throw this.gateFailure('push', 'commit failed');
      }
      const push = await this.probePush(directory, left);
      if (!push.ok) {
        throw this.gateFailure('push', push.output);
      }
    });
    await this.checks.run({ key: 'gateSecretBlocked', canary }, async () => {
      if (!(await this.isCommitted(directory, 'key.txt', `${SAMPLE_SECRET}\n`))) {
        throw this.gateFailure('secretAccepted', 'commit failed');
      }
      const secret = await this.probePush(directory, left);
      if (secret.ok) {
        throw this.gateFailure('secretAccepted', '');
      }
      if (!isScanHit(secret.output)) {
        throw this.gateFailure('scanMarkMissing', secret.output);
      }
    });
    return left;
  }

  private async runGate(canary: string, identity: Identity): Promise<readonly string[]> {
    const { shell } = this.dependencies;
    const made = await shell.run('/usr/bin/mktemp', ['-d', '-t', 'gg-clone']);
    const parent = made.stdout.trim();
    if (parent === '' || made.exitCode !== 0) {
      throw this.gateFailure('clone', made.stderr);
    }
    try {
      return await this.newCloneGate(canary, identity, path.join(parent, 'canary'));
    } finally {
      await shell.run('/bin/rm', ['-rf', '--', parent]);
    }
  }

  async run(): Promise<StepSevenOutcome> {
    const { store, paths, now } = this.dependencies;
    const { checks } = this;
    try {
      await checks.run({ key: 'previousStage', stage: 6 }, () =>
        this.mustBeFile(path.join(paths.state, PREVIOUS_MARKER), { code: 'stageSixMissing' }),
      );
      const denyMarker = path.join(paths.userHome, PROBE_MARKERS[1]);
      await checks.run({ key: 'probeMarker', marker: denyMarker }, () =>
        this.mustBeFile(denyMarker, { code: 'probeDenyMissing' }),
      );
      const { slug, identity } = await checks.run({ key: 'loginCanary' }, () => this.loginCanary());
      const isLinkCreated = await checks.run({ key: 'helperLinks' }, () => this.linkCommands());
      const isBackupTaken = await checks.run(
        { key: 'gitconfigBackup', file: paths.gitconfig },
        () => this.backupGitconfig(),
      );
      await checks.run({ key: 'pushRoute' }, () => this.routeOn());
      const leftBranches = await this.runGate(slug, identity);
      await checks.run({ key: 'stageMarker', stage: 7 }, () =>
        store.writeFile(
          path.join(paths.state, STAGE_MARKER),
          `${now().toISOString()}\n`,
          MARKER_MODE,
        ),
      );
      return { kind: 'done', isLinkCreated, isBackupTaken, leftBranches };
    } catch (error) {
      if (error instanceof Refusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    }
  }
}
