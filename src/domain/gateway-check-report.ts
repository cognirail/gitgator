// 网关只读自检的结果：只含布尔、计数与路径，不含任何凭据。文案由 i18n 渲染。
import type { ChainIssue } from './trust-chain.ts';

export const REQUIRED_TOKEN_SCOPES = 'repo, workflow';
/** GitLab 写令牌恰好这两个 scope：写仓、读项目可见性；不要 api（能调写 API 合并 MR） */
export const REQUIRED_GITLAB_SCOPES: readonly string[] = ['read_api', 'write_repository'];

export type TokenState =
  | 'ok'
  /** 认证头文件不在 */
  | 'missing'
  /** GET /user 不是 200 */
  | 'rejected'
  /** scope 不恰为 repo, workflow */
  | 'wrongScopes';

export type GatewayCheckReport =
  /** 执行链没过：不再执行链上的程序、不带凭据联网，只报这一条 */
  | { readonly kind: 'chainFailed'; readonly issues: readonly ChainIssue[] }
  | {
      readonly kind: 'complete';
      readonly repositoryCount: number;
      /** hooksPath 没钉在网关 hooks 目录的缓存仓（相对 repos/ 的路径） */
      readonly unpinnedRepositories: readonly string[];
      readonly token: TokenState;
      /** 待吊销但仍有效的旧令牌个数 */
      readonly pendingRevoke: number;
      /** gitlab_hosts 里每个主机的写令牌：missing 是凭据文件里没有，rejected 是失效或已停用 */
      readonly gitlabTokens: readonly { readonly host: string; readonly state: TokenState }[];
    };

export function isHealthy(report: GatewayCheckReport): boolean {
  return (
    report.kind === 'complete' &&
    report.unpinnedRepositories.length === 0 &&
    report.token === 'ok' &&
    report.pendingRevoke === 0 &&
    report.gitlabTokens.every((token) => token.state === 'ok')
  );
}
