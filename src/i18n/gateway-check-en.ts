import type { GatewayCheckReport, TokenState } from '../domain/gateway-check-report.ts';
import type { ChainIssue } from '../domain/trust-chain.ts';

export function renderChainIssueEn(issue: ChainIssue): string {
  switch (issue.code) {
    case 'missing': {
      return `missing ${issue.path}`;
    }
    case 'linkInLibrary': {
      return `links are not allowed in the install directory: ${issue.path}`;
    }
    case 'entryElsewhere': {
      return `entry ${issue.path} does not point to the running release ${issue.library} (retry if an upgrade is switching)`;
    }
    case 'writable': {
      const mode = issue.mode.toString(8);
      return `writable by non-root ${issue.path} (uid=${String(issue.uid)} gid=${String(issue.gid)} mode=${mode}, from ${issue.via})`;
    }
    case 'execPathFailed': {
      return `cannot get the exec-path of ${issue.git}`;
    }
  }
}

const TOKEN_FAILURES: Readonly<Record<Exclude<TokenState, 'ok'>, string>> = {
  missing: 'auth header of the gateway write token is missing: register the write token again',
  rejected: 'write token authentication failed',
  wrongScopes: 'write token scope is not repo, workflow',
};

/** One item per line; failures start with FAIL */
export function renderGatewayCheckEn(report: GatewayCheckReport): readonly string[] {
  if (report.kind === 'chainFailed') {
    return [
      'FAIL execution chain check failed',
      ...report.issues.map((issue) => `  ${renderChainIssueEn(issue)}`),
    ];
  }
  return [
    ...report.unpinnedRepositories.map(
      (repository) => `FAIL hooksPath of gateway cache repo ${repository} is not pinned`,
    ),
    `${String(report.repositoryCount)} gateway cache repos`,
    ...(report.token === 'ok' ? [] : [`FAIL ${TOKEN_FAILURES[report.token]}`]),
    ...(report.pendingRevoke === 0
      ? []
      : [
          `FAIL ${String(report.pendingRevoke)} old write tokens are still valid: delete the old gitgator at https://github.com/settings/tokens`,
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
      return `the gateway credentials file has no GitLab write token for ${host}`;
    }
    case 'rejected': {
      return `GitLab write token for ${host} failed authentication or is inactive`;
    }
    case 'wrongScopes': {
      return `GitLab write token for ${host} must have exactly the scopes read_api, write_repository`;
    }
  }
}
