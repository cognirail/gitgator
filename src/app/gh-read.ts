// gh-read 用例：判参数 → 定 owner（--owner 或 origin）→ 按 owners 规范大小写 → 从 Keychain 取该 owner 的只读令牌。
// 令牌只经返回值交给入口，由入口放进 gh 子进程的环境（GH_TOKEN），不进 argv、不打印。
import {
  canonicalOwner,
  ownerFromOrigin,
  parseGhReadArguments,
  type GhReadIssue,
} from '../domain/gh-read.ts';
import type { ReadTokenStore } from '../port/read-token-store.ts';

export interface GhReadDependencies {
  /** 当前目录 origin 的地址；没有 origin 返回 undefined */
  readonly originUrl: () => Promise<string | undefined>;
  /** 配置里的 owners；配置读不出返回 undefined */
  readonly owners: () => Promise<readonly string[] | undefined>;
  /** 配置文件路径，只用于报错 */
  readonly configFile: string;
  readonly tokens: ReadTokenStore;
}

export type GhReadPlan =
  | {
      readonly kind: 'run';
      readonly owner: string;
      readonly ghArgs: readonly string[];
      readonly token: string;
    }
  | { readonly kind: 'refused'; readonly issue: GhReadIssue };

function refused(issue: GhReadIssue): GhReadPlan {
  return { kind: 'refused', issue };
}

export async function planGhRead(
  dependencies: GhReadDependencies,
  args: readonly string[],
): Promise<GhReadPlan> {
  const parsed = parseGhReadArguments(args);
  if (!parsed.ok) {
    return refused(parsed.issue);
  }
  let owner = parsed.owner;
  if (owner === undefined) {
    const url = await dependencies.originUrl();
    if (url === undefined) {
      return refused({ code: 'ghr.noOrigin' });
    }
    owner = ownerFromOrigin(url);
    if (owner === undefined) {
      return refused({ code: 'ghr.originNotGithub' });
    }
  }
  const owners = await dependencies.owners();
  if (owners === undefined) {
    return refused({ code: 'ghr.configUnreadable', config: dependencies.configFile });
  }
  const canonical = canonicalOwner(owner, owners);
  if (canonical === undefined) {
    return refused({ code: 'ghr.ownerNotConfigured', owner, config: dependencies.configFile });
  }
  const token = await dependencies.tokens.find(canonical);
  return token === undefined
    ? refused({ code: 'ghr.tokenMissing', owner: canonical })
    : { kind: 'run', owner: canonical, ghArgs: parsed.ghArgs, token };
}
