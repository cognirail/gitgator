// 网关只读自检（gitgator 身份）：执行链 · 每个缓存仓 hooksPath 钉住 · 写令牌有效且 scope 恰为 repo, workflow ·
// 待吊销的旧令牌：GET /user 得 401 才删记录（已失效），否则计数。不输出任何凭据。
import path from 'node:path';

import type { GatewayConfig } from '../domain/gateway-config.ts';
import {
  REQUIRED_GITLAB_SCOPES,
  REQUIRED_TOKEN_SCOPES,
  type GatewayCheckReport,
  type TokenState,
} from '../domain/gateway-check-report.ts';
import { GITHUB_HOST } from '../domain/github.ts';
import type { ChainIssue } from '../domain/trust-chain.ts';
import type { CacheGit } from '../port/cache-git.ts';
import type { FileSystem } from '../port/file-system.ts';
import type { GithubApi } from '../port/github-api.ts';
import type { GitlabTokenSelf } from '../port/gitlab-api.ts';
import type { PathInspector } from '../port/path-inspector.ts';

import { HOOKS_DIRECTORY } from './serve.ts';

export const AUTH_HEADER_FILE = '.gh-auth-header';
export const PENDING_REVOKE_DIRECTORY = 'pending-revoke';
const HEADER_SUFFIX = '.header';
const REPOSITORY_SUFFIX = '.git';
const UNAUTHORIZED = 401;

export interface GatewayCheckDependencies {
  readonly config: GatewayConfig;
  readonly verifyChain: () => Promise<readonly ChainIssue[]>;
  readonly inspector: PathInspector;
  readonly fileSystem: FileSystem;
  readonly git: CacheGit;
  /** 用指定认证头文件问 GitHub */
  readonly githubWith: (authHeaderFile: string) => GithubApi;
  readonly gitlabHosts: () => Promise<readonly string[]>;
  /** GET /api/v4/personal_access_tokens/self：missing 是凭据文件里没有这台主机的令牌 */
  readonly gitlabTokenSelf: (host: string) => Promise<GitlabTokenSelf>;
}

export class GatewayCheck {
  private readonly dependencies: GatewayCheckDependencies;

  constructor(dependencies: GatewayCheckDependencies) {
    this.dependencies = dependencies;
  }

  /** repos/github.com/<owner>/<repo>.git，只认目录 */
  private async listRepositories(): Promise<readonly string[]> {
    const { inspector, config } = this.dependencies;
    const root = path.join(config.home, 'repos', GITHUB_HOST);
    const repositories: string[] = [];
    const owners = await inspector.list(root);
    for (const owner of owners) {
      const names = await inspector.list(path.join(root, owner));
      for (const name of names) {
        const repository = path.join(root, owner, name);
        const status = await inspector.status(repository);
        if (name.endsWith(REPOSITORY_SUFFIX) && status?.kind === 'directory') {
          repositories.push(repository);
        }
      }
    }
    return repositories;
  }

  private async isFile(file: string): Promise<boolean> {
    const status = await this.dependencies.inspector.status(file);
    return status?.kind === 'file';
  }

  private async checkToken(): Promise<TokenState> {
    const header = path.join(this.dependencies.config.home, AUTH_HEADER_FILE);
    if (!(await this.isFile(header))) {
      return 'missing';
    }
    const user = await this.dependencies.githubWith(header).getUser();
    if (!user.ok) {
      return 'rejected';
    }
    return user.scopes === REQUIRED_TOKEN_SCOPES ? 'ok' : 'wrongScopes';
  }

  private async checkGitlabToken(host: string): Promise<TokenState> {
    const self = await this.dependencies.gitlabTokenSelf(host);
    if (self.kind !== 'found') {
      return self.kind;
    }
    if (!self.isActive) {
      return 'rejected';
    }
    const scopes = self.scopes.toSorted((left, right) => left.localeCompare(right));
    return scopes.join(',') === REQUIRED_GITLAB_SCOPES.join(',') ? 'ok' : 'wrongScopes';
  }

  /** 旧令牌得 401 才算已吊销、删记录；网络错误或其他状态都按仍有效计数 */
  private async countPendingRevoke(): Promise<number> {
    const { inspector, fileSystem, githubWith, config } = this.dependencies;
    const directory = path.join(config.home, PENDING_REVOKE_DIRECTORY);
    let pending = 0;
    const names = await inspector.list(directory);
    for (const name of names) {
      const header = path.join(directory, name);
      if (!name.endsWith(HEADER_SUFFIX) || !(await this.isFile(header))) {
        continue;
      }
      const user = await githubWith(header).getUser();
      if (!user.ok && user.status === UNAUTHORIZED) {
        await fileSystem.removeFile(header);
      } else {
        pending++;
      }
    }
    return pending;
  }

  async run(): Promise<GatewayCheckReport> {
    const { config, git, verifyChain } = this.dependencies;
    const chainIssues = config.isChainChecked ? await verifyChain() : [];
    if (chainIssues.length > 0) {
      return { kind: 'chainFailed', issues: chainIssues };
    }
    const hooks = path.join(config.library, HOOKS_DIRECTORY);
    const repositories = await this.listRepositories();
    const unpinnedRepositories: string[] = [];
    for (const repository of repositories) {
      if ((await git.hooksPath(repository)) !== hooks) {
        unpinnedRepositories.push(path.relative(path.join(config.home, 'repos'), repository));
      }
    }
    const gitlabHosts = await this.dependencies.gitlabHosts();
    return {
      kind: 'complete',
      repositoryCount: repositories.length,
      unpinnedRepositories,
      token: await this.checkToken(),
      pendingRevoke: await this.countPendingRevoke(),
      gitlabTokens: await Promise.all(
        gitlabHosts.map(async (host) => ({
          host,
          state: await this.checkGitlabToken(host),
        })),
      ),
    };
  }
}
