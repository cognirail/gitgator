import type { GatewayCheckReport, TokenState } from '../domain/gateway-check-report.ts';
import type { ChainIssue } from '../domain/trust-chain.ts';

export function renderChainIssueZh(issue: ChainIssue): string {
  switch (issue.code) {
    case 'missing': {
      return `缺失 ${issue.path}`;
    }
    case 'linkInLibrary': {
      return `安装目录里不许有链接：${issue.path}`;
    }
    case 'entryElsewhere': {
      return `入口 ${issue.path} 没有指向正在运行的版本 ${issue.library}（升级切换中请重试）`;
    }
    case 'writable': {
      const mode = issue.mode.toString(8);
      return `可被非 root 改写 ${issue.path}（uid=${String(issue.uid)} gid=${String(issue.gid)} mode=${mode}，来自 ${issue.via}）`;
    }
    case 'execPathFailed': {
      return `取不到 ${issue.git} 的 exec-path`;
    }
  }
}

const TOKEN_FAILURES: Readonly<Record<Exclude<TokenState, 'ok'>, string>> = {
  missing: '网关写令牌的认证头不在：重新登记写令牌',
  rejected: '写令牌认证失败',
  wrongScopes: '写令牌的 scope 不是 repo, workflow',
};

/** 每行一项；失败项以 FAIL 开头 */
export function renderGatewayCheckZh(report: GatewayCheckReport): readonly string[] {
  if (report.kind === 'chainFailed') {
    return [
      'FAIL 执行链校验未过',
      ...report.issues.map((issue) => `  ${renderChainIssueZh(issue)}`),
    ];
  }
  return [
    ...report.unpinnedRepositories.map(
      (repository) => `FAIL 网关缓存仓 ${repository} 的 hooksPath 未钉住`,
    ),
    `网关缓存仓 ${String(report.repositoryCount)} 个`,
    ...(report.token === 'ok' ? [] : [`FAIL ${TOKEN_FAILURES[report.token]}`]),
    ...(report.pendingRevoke === 0
      ? []
      : [
          `FAIL 还有 ${String(report.pendingRevoke)} 枚旧写令牌未失效：到 https://github.com/settings/tokens 删掉旧的 gitgator`,
        ]),
    ...report.gitlabTokens
      .filter((token): token is GitlabTokenFailure => token.state !== 'ok')
      .map(({ host, state }) => `FAIL ${renderGitlabToken(host, state)}`),
  ];
}

interface GitlabTokenFailure {
  readonly host: string;
  readonly state: Exclude<TokenState, 'ok'>;
}

function renderGitlabToken(host: string, state: Exclude<TokenState, 'ok'>): string {
  switch (state) {
    case 'missing': {
      return `网关凭据文件里没有 ${host} 的 GitLab 写令牌`;
    }
    case 'rejected': {
      return `${host} 的 GitLab 写令牌认证失败或已停用`;
    }
    case 'wrongScopes': {
      return `${host} 的 GitLab 写令牌 scope 必须恰为 read_api, write_repository`;
    }
  }
}
