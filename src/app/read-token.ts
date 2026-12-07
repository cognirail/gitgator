// read-token（你的账号，不是 root；同旧版 T.*）：先打开读路由，再给每个 owner 备好一把只读令牌。
// 已有令牌过得了 read gate 且剩余 ≥ 30 天就保留；否则让你申请新令牌：候选令牌先过 read gate，再存 Keychain 并读回核对。
import path from 'node:path';

import type { UserConfig } from '../domain/config.ts';
import { GITCONFIG_ABSENT_SUFFIX, GITCONFIG_BACKUP_SUFFIX } from '../domain/push-route.ts';
import {
  formatRouteSnapshot,
  isReadRouteOn,
  READ_HELPER,
  READ_INSTEAD_OF,
  READ_ROUTE_KEYS,
  READ_USE_HTTP_PATH,
  ROUTE_ORIGINAL_SUFFIX,
  ROUTE_WROTE_SUFFIX,
  SCP_GITHUB,
  type ReadRouteValues,
} from '../domain/read-route.ts';
import {
  isReadTokenFormat,
  isReadTokenFresh,
  readTokenRequestUrl,
  type ReadGateVerdict,
} from '../domain/read-token.ts';
import { isTokenFormat } from '../domain/write-token.ts';
import type { LocalFiles } from '../port/local-files.ts';
import type { ReadTokenKeychain } from '../port/read-token-keychain.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';

import { runReadGate, type ReadGateDependencies } from './read-gate.ts';

const PRIVATE_FILE = 0o600;
const STAGE_FIVE = 'stage5';

export type ReadTokenIssue =
  | { readonly code: 'stageFiveMissing' }
  | { readonly code: 'readRouteFailed' }
  | { readonly code: 'tokenNotGiven'; readonly owner: string }
  | { readonly code: 'badTokenFormat'; readonly owner: string }
  | { readonly code: 'readGateFailed'; readonly owner: string; readonly verdict: ReadGateVerdict }
  | { readonly code: 'keychainWriteFailed'; readonly owner: string }
  | { readonly code: 'keychainMismatch'; readonly owner: string };

export type ReadTokenOutcome =
  | { readonly kind: 'done'; readonly kept: readonly string[]; readonly issued: readonly string[] }
  | { readonly kind: 'refused'; readonly issue: ReadTokenIssue };

export interface ReadTokenDependencies {
  readonly config: UserConfig;
  /** 你的家目录：~/.gitconfig 与它的备份、快照在这里 */
  readonly home: string;
  /** /var/db/gitgator：第 5 步的完成标记在这里 */
  readonly state: string;
  /** 固定入口下的 git-credential-gitgator */
  readonly credentialHelper: string;
  readonly gitConfig: UserGitConfig;
  readonly files: LocalFiles;
  readonly keychain: ReadTokenKeychain;
  readonly gate: ReadGateDependencies;
  /** 打开申请页、读你粘贴的令牌；你放弃时返回 undefined。令牌只经返回值交回 */
  readonly askToken: (owner: string, url: string) => Promise<string | undefined>;
}

class Refusal extends Error {
  readonly issue: ReadTokenIssue;

  constructor(issue: ReadTokenIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

/** 三个读路由键的当前值（没有的键 = 空数组） */
export async function readRouteValues(config: UserGitConfig): Promise<ReadRouteValues> {
  const [insteadOf, helper, useHttpPath] = await Promise.all(
    READ_ROUTE_KEYS.map(async (key) => (await config.getAll(key)) ?? []),
  );
  return {
    [READ_INSTEAD_OF]: insteadOf ?? [],
    [READ_HELPER]: helper ?? [],
    [READ_USE_HTTP_PATH]: useHttpPath ?? [],
  };
}

export class ReadTokenSetup {
  private readonly dependencies: ReadTokenDependencies;

  constructor(dependencies: ReadTokenDependencies) {
    this.dependencies = dependencies;
  }

  /** 同旧版 read_route_on：首次留备份与原值快照，之后每次重写三个键并记下写入后的值 */
  private async turnOnReadRoute(): Promise<void> {
    const { gitConfig, files, home, credentialHelper } = this.dependencies;
    const gitconfig = path.join(home, '.gitconfig');
    const absent = `${gitconfig}${GITCONFIG_ABSENT_SUFFIX}`;
    const backup = `${gitconfig}${GITCONFIG_BACKUP_SUFFIX}`;
    if (!(await files.exists(backup)) && !(await files.exists(absent))) {
      const isCopied = await files.copyOnce(gitconfig, backup, PRIVATE_FILE);
      if (!isCopied) {
        await files.writeText(absent, '', PRIVATE_FILE);
      }
    }
    const before = await readRouteValues(gitConfig);
    const original = `${gitconfig}${ROUTE_ORIGINAL_SUFFIX}`;
    if (!(await files.exists(original))) {
      await files.writeText(original, formatRouteSnapshot(before), PRIVATE_FILE);
    }
    if (!before[READ_INSTEAD_OF].includes(SCP_GITHUB)) {
      await gitConfig.add(READ_INSTEAD_OF, SCP_GITHUB);
    }
    await gitConfig.replaceAll(READ_HELPER, '');
    await gitConfig.add(READ_HELPER, credentialHelper);
    await gitConfig.replaceAll(READ_USE_HTTP_PATH, 'true');
    const after = await readRouteValues(gitConfig);
    await files.writeText(
      `${gitconfig}${ROUTE_WROTE_SUFFIX}`,
      formatRouteSnapshot(after),
      PRIVATE_FILE,
    );
    if (!isReadRouteOn(after, credentialHelper)) {
      throw new Refusal({ code: 'readRouteFailed' });
    }
  }

  private async issue(owner: string): Promise<void> {
    const { askToken, gate, config, keychain } = this.dependencies;
    const candidate = await askToken(owner, readTokenRequestUrl(owner));
    if (candidate === undefined) {
      throw new Refusal({ code: 'tokenNotGiven', owner });
    }
    if (!isTokenFormat(candidate)) {
      throw new Refusal({ code: 'badTokenFormat', owner });
    }
    const verdict = await runReadGate(gate, config, owner, candidate);
    if (!verdict.ok) {
      throw new Refusal({ code: 'readGateFailed', owner, verdict });
    }
    if (!isReadTokenFormat(candidate)) {
      throw new Refusal({ code: 'badTokenFormat', owner });
    }
    if (!(await keychain.save(owner, candidate))) {
      throw new Refusal({ code: 'keychainWriteFailed', owner });
    }
    if ((await gate.tokens.find(owner)) !== candidate) {
      throw new Refusal({ code: 'keychainMismatch', owner });
    }
  }

  async run(): Promise<ReadTokenOutcome> {
    const { files, state, config, gate } = this.dependencies;
    try {
      if (!(await files.exists(path.join(state, STAGE_FIVE)))) {
        throw new Refusal({ code: 'stageFiveMissing' });
      }
      await this.turnOnReadRoute();
      const kept: string[] = [];
      const issued: string[] = [];
      for (const owner of config.owners) {
        if (isReadTokenFresh(await runReadGate(gate, config, owner))) {
          kept.push(owner);
          continue;
        }
        await this.issue(owner);
        issued.push(owner);
      }
      return { kind: 'done', kept, issued };
    } catch (error) {
      if (error instanceof Refusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    }
  }
}
