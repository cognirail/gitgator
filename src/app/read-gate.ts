// read gate（同旧版 RG.*）：某 owner 的只读令牌读得到它的私有 canary，且 API 与 git 都写不进去。
// 令牌默认从 Keychain 取；申请新令牌时先拿候选令牌过一遍再存。令牌只交给端口，不进判决。
import type { UserConfig } from '../domain/config.ts';
import { isSameOwner } from '../domain/github.ts';
import { judgeCanaryRead, judgeGitPush, type ReadGateVerdict } from '../domain/read-token.ts';
import type { CanaryPush } from '../port/canary-push.ts';
import type { GithubContents } from '../port/github-contents.ts';
import type { ReadTokenStore } from '../port/read-token-store.ts';

const FINE_GRAINED_PREFIX = 'github_pat_';
const FORBIDDEN = 403;

export interface ReadGateDependencies {
  readonly tokens: ReadTokenStore;
  /** 以给定令牌调 API 的端口 */
  readonly contents: (token: string) => GithubContents;
  readonly push: CanaryPush;
  readonly now: () => Date;
}

export async function runReadGate(
  dependencies: ReadGateDependencies,
  config: UserConfig,
  owner: string,
  candidate?: string,
): Promise<ReadGateVerdict> {
  const canary = config.canaries.find((repository) => isSameOwner(repository.owner, owner));
  if (canary === undefined) {
    return { ok: false, reason: 'noCanary' };
  }
  const token = candidate ?? (await dependencies.tokens.find(owner));
  if (token === undefined) {
    return { ok: false, reason: 'noToken' };
  }
  if (!token.startsWith(FINE_GRAINED_PREFIX)) {
    return { ok: false, reason: 'notFineGrained' };
  }
  const slug = `${canary.owner}/${canary.name}`;
  const api = dependencies.contents(token);
  const read = await api.readCanary(slug);
  const readFailure = judgeCanaryRead(read);
  if (readFailure !== undefined) {
    return readFailure;
  }
  const epoch = String(Math.floor(dependencies.now().getTime() / 1000));
  const written = await api.writeFile(slug, `gg-read-gate-${epoch}`);
  if (written.status !== FORBIDDEN) {
    return { ok: false, reason: 'apiWritable', status: written.status };
  }
  const pushed = await dependencies.push.withToken(slug, token);
  return judgeGitPush(pushed.isPushed, pushed.output) ?? { ok: true, expiry: read.expiry };
}
