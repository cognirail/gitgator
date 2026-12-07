// rotate（root，不检查 stage）：校验新令牌 → 写两个 .new → root 在自己的临时仓（700）里造一个只含固定文件的无父提交，
// 只用 .new 凭据直推到可信状态里 login 本人的 canary 的 gg-rotate-<本地时间> 分支（再删掉）→ 旧 header 移进
// pending-revoke → 两个 .new 换成正式名。推的内容全由 root 写，不碰缓存仓（缓存里有从上游取回、没过扫描的对象）。
// 直推失败删掉 .new、正式文件不动；切换每步查结果，失败报出停在哪一步。
import path from 'node:path';

import type { UserConfig } from '../domain/config.ts';
import { GATEWAY_ACCOUNT } from '../domain/gateway-account.ts';
import { isSameOwner, type GithubRepository } from '../domain/github.ts';
import {
  AUTH_HEADER_NEXT,
  GIT_CREDENTIALS,
  GIT_CREDENTIALS_NEXT,
  localStamp,
  pendingRevokeName,
} from '../domain/write-token.ts';
import type { GithubAccount } from '../port/github-account.ts';
import type { GithubApi } from '../port/github-api.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import type { ProcessRunner, RunResult } from '../port/process-runner.ts';
import type { ReleaseStore } from '../port/release-store.ts';

import { verifyToken, writeNextCredentials, type TokenIssue } from './canary-credentials.ts';
import { readCanaryState } from './canary-state.ts';
import { readUserConfig, UserShell } from './canary-user.ts';
import { AUTH_HEADER_FILE, PENDING_REVOKE_DIRECTORY } from './gateway-check.ts';

const PRIVATE_DIRECTORY = 0o700;
const PRIVATE_FILE = 0o600;
const MASK = '***';
const GIT_TIMEOUT_MS = 120_000;
const WORK_PREFIX = 'rotate-';
const ROTATE_FILE = 'gitgator-rotate';
/** .new 凭据在临时仓里的副本：push 成功后 git 会回写 store 文件，只让它改副本 */
const CREDENTIALS_COPY = 'credentials';
const COMMIT_IDENTITY = ['-c', 'user.name=gitGator', '-c', 'user.email=gitgator@localhost'];

export interface RotatePaths {
  readonly state: string;
  readonly home: string;
  readonly userConfig: string;
  /** root 跑的 git */
  readonly git: string;
  /** 生产 https://github.com/ */
  readonly upstreamBase: string;
}

export type SwitchStep = 'pendingDirectory' | 'retireHeader' | 'credentials' | 'header';

export type RotateIssue =
  | TokenIssue
  | { readonly code: 'configUnreadable'; readonly file: string }
  | { readonly code: 'configInvalid'; readonly file: string }
  | { readonly code: 'noCanaryState' }
  | { readonly code: 'homeUnexpected'; readonly home: string }
  | { readonly code: 'canaryNotOwnPrivate'; readonly canary: string }
  | { readonly code: 'directPushFailed'; readonly canary: string; readonly output: string }
  | { readonly code: 'switchFailed'; readonly step: SwitchStep };

export type RotateOutcome =
  | {
      readonly kind: 'done';
      readonly canary: string;
      /** pending-revoke 下旧 header 的文件名；原先没有 header 为 undefined */
      readonly retiredHeader: string | undefined;
      readonly isBranchLeft: boolean;
    }
  | { readonly kind: 'refused'; readonly issue: RotateIssue };

export interface RotateDependencies {
  readonly paths: RotatePaths;
  readonly store: ReleaseStore;
  readonly inspector: PathInspector;
  readonly runner: ProcessRunner;
  readonly asUser: readonly string[];
  readonly accountFor: (token: string) => GithubAccount;
  /** 以给定 header 文件认证的只读 API：直推前用新令牌复核 canary 仍是 login 本人的私有仓 */
  readonly lookupWith: (authHeaderFile: string) => GithubApi;
  readonly now: () => Date;
}

class Refusal extends Error {
  readonly issue: RotateIssue;

  constructor(issue: RotateIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

export class RotateWriteToken {
  private readonly dependencies: RotateDependencies;

  constructor(dependencies: RotateDependencies) {
    this.dependencies = dependencies;
  }

  private async readConfig(): Promise<UserConfig> {
    const { runner, asUser, paths } = this.dependencies;
    const read = await readUserConfig(new UserShell(runner, asUser), paths.userConfig);
    if (!read.ok) {
      throw new Refusal({ code: 'configUnreadable', file: paths.userConfig });
    }
    if (!read.parsed.ok) {
      throw new Refusal({ code: 'configInvalid', file: paths.userConfig });
    }
    return read.parsed.config;
  }

  private async gatewayUid(): Promise<number> {
    const { inspector, paths } = this.dependencies;
    const status = await inspector.status(paths.home);
    if (status?.kind !== 'directory') {
      throw new Refusal({ code: 'homeUnexpected', home: paths.home });
    }
    return status.uid;
  }

  /** 只用 .new 凭据：先清空继承的 helper，整条 store 配置作一个 -c 参数 */
  private pushArgs(credentials: string, url: string, refspec: string): readonly string[] {
    return [
      '-c',
      'credential.helper=',
      '-c',
      `credential.helper=store --file=${credentials}`,
      'push',
      '--quiet',
      '--no-verify',
      url,
      refspec,
    ];
  }

  /** 在 root 的临时仓里跑 git：整份替换环境，不读系统与全局配置、不弹提示 */
  private git(work: string, args: readonly string[]): Promise<RunResult> {
    const { runner, paths } = this.dependencies;
    return runner.run(paths.git, args, {
      cwd: work,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: work,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
      },
      stdin: '',
      timeoutMs: GIT_TIMEOUT_MS,
    });
  }

  /** 建仓、写固定文件、提交（无父提交）；返回 store 凭据副本的路径 */
  private async prepareWork(work: string, credentialsNext: string): Promise<string> {
    const { store, now } = this.dependencies;
    const credentials = path.join(work, CREDENTIALS_COPY);
    const content = new TextDecoder().decode(await store.readRegularFile(credentialsNext));
    await store.createExclusive(credentials, content, PRIVATE_FILE);
    await store.writeFile(path.join(work, ROTATE_FILE), `${now().toISOString()}\n`, PRIVATE_FILE);
    const steps: readonly (readonly string[])[] = [
      ['init', '--quiet'],
      ['add', '--', ROTATE_FILE],
      [...COMMIT_IDENTITY, 'commit', '--quiet', '--no-verify', '-m', 'gitgator rotate'],
    ];
    for (const args of steps) {
      const result = await this.git(work, args);
      if (result.exitCode !== 0) {
        throw new Error(
          `git ${args.join(' ')} failed in rotate workspace: ${result.stderr.trim()}`,
        );
      }
    }
    return credentials;
  }

  /** 状态登记之后仓可能被改成公开或换了主人：用新令牌（.new header）现查，不是 login 本人的私有仓就拒并删掉 .new */
  private async ensureOwnPrivate(
    canary: GithubRepository,
    login: string,
    credentialsNext: string,
  ): Promise<void> {
    const { paths, store, lookupWith } = this.dependencies;
    const header = path.join(paths.home, AUTH_HEADER_NEXT);
    const lookup = isSameOwner(canary.owner, login)
      ? await lookupWith(header).getRepository(canary.slug)
      : undefined;
    // 仓转让后旧地址会重定向到新主人的仓：以 API 返回的现名为准再比一次
    const [owner, name] = lookup?.ok === true ? (lookup.fullName ?? '').split('/') : [];
    const isStillOwn =
      owner !== undefined &&
      isSameOwner(owner, login) &&
      name?.toLowerCase() === canary.name.toLowerCase();
    if (isStillOwn && lookup?.ok === true && lookup.isPrivate === true) {
      return;
    }
    await store.removeTree(header);
    await store.removeTree(credentialsNext);
    throw new Refusal({ code: 'canaryNotOwnPrivate', canary: `${canary.owner}/${canary.name}` });
  }

  /** 推上了就删分支（删不掉只提示）；返回分支是否留下 */
  private async directPush(
    canary: GithubRepository,
    credentialsNext: string,
    token: string,
  ): Promise<boolean> {
    const { paths, now, store } = this.dependencies;
    const url = `${paths.upstreamBase}${canary.slug}.git`;
    const branch = `refs/heads/gg-rotate-${localStamp(now())}`;
    const work = await store.makeTemporaryDirectory(paths.state, WORK_PREFIX);
    try {
      const credentials = await this.prepareWork(work, credentialsNext);
      const pushed = await this.git(work, this.pushArgs(credentials, url, `HEAD:${branch}`));
      if (pushed.exitCode !== 0) {
        await store.removeTree(path.join(paths.home, AUTH_HEADER_NEXT));
        await store.removeTree(credentialsNext);
        const output = `${pushed.stdout}${pushed.stderr}`.split(token).join(MASK).trim();
        throw new Refusal({
          code: 'directPushFailed',
          canary: `${canary.owner}/${canary.name}`,
          output: output.slice(0, 500),
        });
      }
      const deleted = await this.git(work, this.pushArgs(credentials, url, `:${branch}`));
      return deleted.exitCode !== 0;
    } finally {
      await store.removeTree(work);
    }
  }

  private async step(step: SwitchStep, action: () => Promise<void>): Promise<void> {
    try {
      await action();
    } catch {
      throw new Refusal({ code: 'switchFailed', step });
    }
  }

  /** pending-revoke（700，属主 gitgator，核过）→ 旧 header 移进去 → 两个 .new 换成正式名 */
  private async switchFiles(uid: number): Promise<string | undefined> {
    const { store, inspector, paths, now } = this.dependencies;
    const pending = path.join(paths.home, PENDING_REVOKE_DIRECTORY);
    await this.step('pendingDirectory', async () => {
      await store.makeDirectory(pending, PRIVATE_DIRECTORY);
      await store.setOwner(pending, uid, GATEWAY_ACCOUNT.primaryGroup);
      const status = await inspector.status(pending);
      if (status?.kind !== 'directory' || status.uid !== uid || status.mode !== PRIVATE_DIRECTORY) {
        throw new Error('pending-revoke unexpected');
      }
    });
    const header = path.join(paths.home, AUTH_HEADER_FILE);
    const retired = (await store.kind(header)) === 'file' ? pendingRevokeName(now()) : undefined;
    if (retired !== undefined) {
      await this.step('retireHeader', () => store.rename(header, path.join(pending, retired)));
    }
    await this.step('credentials', () =>
      store.rename(
        path.join(paths.home, GIT_CREDENTIALS_NEXT),
        path.join(paths.home, GIT_CREDENTIALS),
      ),
    );
    await this.step('header', () => store.rename(path.join(paths.home, AUTH_HEADER_NEXT), header));
    return retired;
  }

  async run(token: string): Promise<RotateOutcome> {
    const { store, paths, accountFor } = this.dependencies;
    try {
      const config = await this.readConfig();
      const issue = await verifyToken(token, config.login, accountFor);
      if (issue !== undefined) {
        throw new Refusal(issue);
      }
      const canary = await readCanaryState(store, paths.state);
      if (canary === undefined) {
        throw new Refusal({ code: 'noCanaryState' });
      }
      const uid = await this.gatewayUid();
      const [, credentials] = await writeNextCredentials(
        { store, home: paths.home, gatewayUid: uid },
        config.login,
        token,
      );
      if (credentials === undefined) {
        throw new Error('credentials file not written');
      }
      await this.ensureOwnPrivate(canary, config.login, credentials);
      const isBranchLeft = await this.directPush(canary, credentials, token);
      const retiredHeader = await this.switchFiles(uid);
      return {
        kind: 'done',
        canary: `${canary.owner}/${canary.name}`,
        retiredHeader,
        isBranchLeft,
      };
    } catch (error) {
      if (error instanceof Refusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    }
  }
}
