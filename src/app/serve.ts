// 网关协议入口（gitgator 身份）：receive 校验仓标识、备好缓存裸仓、从 GitHub 刷新，再交给 git receive-pack；
// visibility 用网关令牌问仓的可见性。执行链与部件预检在任何带凭据的动作之前。check 模式由 GatewayCheck 处理。
import path from 'node:path';

import type { GatewayConfig } from '../domain/gateway-config.ts';
import type { GatewayNotice, Visibility } from '../domain/gateway-notice.ts';
import { parseGatewayTarget } from '../domain/gateway-target.ts';
import { GITHUB_HOST, parseGithubRepository, type GithubRepository } from '../domain/github.ts';
import type { ChainIssue } from '../domain/trust-chain.ts';
import type { CacheGit } from '../port/cache-git.ts';
import type { FileSystem } from '../port/file-system.ts';
import type { GithubApi } from '../port/github-api.ts';
import type { PathInspector } from '../port/path-inspector.ts';

import { POLICY_FILES, type GatewayPolicy } from './gateway-policy.ts';
import { probeVisibility, type Sleep } from './visibility-probe.ts';

export const UPSTREAM_REF_PREFIX = 'refs/upstream/';
/** pre-receive 启动器：钉在每个缓存仓的 core.hooksPath 下 */
export const HOOKS_DIRECTORY = 'hooks';
const PRE_RECEIVE = 'pre-receive';

export type ServeOutcome =
  | { readonly kind: 'refuse'; readonly notices: readonly GatewayNotice[] }
  | { readonly kind: 'visibility'; readonly visibility: Visibility }
  /** 由入口以干净环境执行 git receive-pack；notices 是不拦推送的提示 */
  | {
      readonly kind: 'receivePack';
      readonly repositoryPath: string;
      readonly repository: GithubRepository;
      readonly notices: readonly GatewayNotice[];
    };

export interface ServeDependencies {
  readonly config: GatewayConfig;
  /** 网关安装目录 */
  readonly library: string;
  readonly verifyChain: () => Promise<readonly ChainIssue[]>;
  readonly inspector: PathInspector;
  readonly fileSystem: FileSystem;
  readonly git: CacheGit;
  readonly github: GithubApi;
  readonly policy: GatewayPolicy;
  readonly sleep: Sleep;
}

export class Serve {
  private readonly dependencies: ServeDependencies;

  constructor(dependencies: ServeDependencies) {
    this.dependencies = dependencies;
  }

  private get cacheRoot(): string {
    return path.join(this.dependencies.config.home, 'repos', GITHUB_HOST);
  }

  private get hooksPath(): string {
    return path.join(this.dependencies.library, HOOKS_DIRECTORY);
  }

  private upstreamUrl(slug: string): string {
    return `${this.dependencies.config.upstreamBase}${slug}.git`;
  }

  /** 规则文件与 pre-receive 启动器都在，启动器对网关身份可执行（git 会静默跳过不可执行的 hook） */
  private async checkParts(): Promise<GatewayNotice | undefined> {
    const { inspector, policy } = this.dependencies;
    for (const file of POLICY_FILES) {
      const status = await inspector.status(policy.pathOf(file));
      if (status?.kind !== 'file') {
        return { code: 'partMissing', part: `policy/${file}` };
      }
    }
    const launcher = path.join(this.hooksPath, PRE_RECEIVE);
    const status = await inspector.status(launcher);
    return status?.kind === 'file' && (await inspector.isExecutable(launcher))
      ? undefined
      : { code: 'partMissing', part: `${HOOKS_DIRECTORY}/${PRE_RECEIVE}` };
  }

  private async resolveTarget(raw: string): Promise<GithubRepository | GatewayNotice> {
    const owners = await this.dependencies.policy.loadOwners();
    if (!owners.ok) {
      return owners.notice;
    }
    const target = parseGatewayTarget(raw, owners.value);
    if (!target.ok) {
      return { code: 'target', issue: target.issue };
    }
    const { home } = this.dependencies.config;
    for (const directory of [home, path.join(home, 'repos'), this.cacheRoot]) {
      const status = await this.dependencies.inspector.status(directory);
      if (status?.kind === 'symlink') {
        return { code: 'cacheRootIsLink', path: directory };
      }
    }
    return target.repository;
  }

  /** 缓存仓路径已存在的部分不能是链接，物理路径就是预期位置（不能指到根外，也不能指到根内别的仓） */
  private async prepareRepository(
    raw: string,
    repository: GithubRepository,
  ): Promise<string | GatewayNotice> {
    const { fileSystem, inspector, git } = this.dependencies;
    try {
      await fileSystem.makeDirectory(this.cacheRoot);
    } catch {
      return { code: 'cacheUnavailable' };
    }
    const base = await inspector.realPath(this.cacheRoot);
    if (base === undefined) {
      return { code: 'cacheUnavailable' };
    }
    const repositoryPath = path.join(base, `${repository.slug}.git`);
    for (const directory of [path.dirname(repositoryPath), repositoryPath]) {
      const status = await inspector.status(directory);
      if (status === undefined) {
        continue;
      }
      if (status.kind !== 'directory' || (await inspector.realPath(directory)) !== directory) {
        return { code: 'cachePathUnexpected', raw };
      }
    }
    if ((await inspector.status(repositoryPath)) === undefined) {
      if (!(await git.initBare(repositoryPath, this.hooksPath))) {
        return { code: 'cacheInitFailed', slug: repository.slug };
      }
      const head = await git.remoteDefaultBranch(this.upstreamUrl(repository.slug));
      if (head !== undefined && !(await git.setHead(repositoryPath, head))) {
        return { code: 'cacheInitFailed', slug: repository.slug };
      }
    }
    return (await git.hooksPath(repositoryPath)) === this.hooksPath
      ? repositoryPath
      : { code: 'hooksNotPinned', repository: repositoryPath, hooks: this.hooksPath };
  }

  /** 先单独列出要删的 refs/upstream/*、核成功再删：列失败不能被当成「没有可删的」 */
  private async clearUpstream(repositoryPath: string): Promise<boolean> {
    const references = await this.dependencies.git.listRefs(repositoryPath, UPSTREAM_REF_PREFIX);
    return (
      references !== undefined &&
      (await this.dependencies.git.deleteRefs(repositoryPath, references))
    );
  }

  /** GitHub 是唯一事实源：刷新缓存；fork 仓把上游分支拉到 refs/upstream/*（身份校验豁免这些提交），查不到上游就不豁免 */
  private async refresh(
    repositoryPath: string,
    repository: GithubRepository,
  ): Promise<GatewayNotice | { readonly notices: GatewayNotice[] }> {
    const { git, github } = this.dependencies;
    const { slug } = repository;
    const heads = ['+refs/heads/*:refs/heads/*', '+refs/tags/*:refs/tags/*'];
    if (
      !(await git.fetch(repositoryPath, this.upstreamUrl(slug), heads, {
        isPruned: true,
        isTagFollowing: true,
      }))
    ) {
      return { code: 'refreshFailed', slug };
    }
    if (!(await this.clearUpstream(repositoryPath))) {
      return { code: 'upstreamClearFailed', slug };
    }
    const notices: GatewayNotice[] = [];
    const lookup = await github.getRepository(slug);
    if (!lookup.ok) {
      notices.push({ code: 'forkLookupFailed', slug, status: String(lookup.status) });
      return { notices };
    }
    const parent = lookup.parent === undefined ? undefined : parseGithubRepository(lookup.parent);
    if (parent === undefined) {
      return { notices };
    }
    const upstreamHeads = [`+refs/heads/*:${UPSTREAM_REF_PREFIX}*`];
    const options = { isPruned: false, isTagFollowing: false };
    if (await git.fetch(repositoryPath, this.upstreamUrl(parent.slug), upstreamHeads, options)) {
      return { notices };
    }
    if (!(await this.clearUpstream(repositoryPath))) {
      return { code: 'upstreamClearFailed', slug };
    }
    notices.push({ code: 'forkFetchFailed', parent: `${parent.owner}/${parent.name}` });
    return { notices };
  }

  private async receive(raw: string): Promise<ServeOutcome> {
    const repository = await this.resolveTarget(raw);
    if ('code' in repository) {
      return { kind: 'refuse', notices: [repository] };
    }
    const repositoryPath = await this.prepareRepository(raw, repository);
    if (typeof repositoryPath !== 'string') {
      return { kind: 'refuse', notices: [repositoryPath] };
    }
    const refreshed = await this.refresh(repositoryPath, repository);
    return 'code' in refreshed
      ? { kind: 'refuse', notices: [refreshed] }
      : { kind: 'receivePack', repositoryPath, repository, notices: refreshed.notices };
  }

  /** args 不含 check：check 模式由入口直接交给 GatewayCheck */
  async run(args: readonly string[]): Promise<ServeOutcome> {
    const [mode, raw, ...rest] = args;
    if (mode !== 'receive' && mode !== 'visibility') {
      return { kind: 'refuse', notices: [{ code: 'unknownMode', mode: mode ?? '' }] };
    }
    if (raw === undefined || rest.length > 0) {
      return { kind: 'refuse', notices: [{ code: 'usageRepository', mode }] };
    }
    if (this.dependencies.config.isChainChecked) {
      const issues = await this.dependencies.verifyChain();
      if (issues.length > 0) {
        return { kind: 'refuse', notices: [{ code: 'chainFailed' }] };
      }
    }
    const missing = await this.checkParts();
    if (missing !== undefined) {
      return { kind: 'refuse', notices: [missing] };
    }
    if (mode === 'receive') {
      return this.receive(raw);
    }
    const repository = await this.resolveTarget(raw);
    if ('code' in repository) {
      return { kind: 'refuse', notices: [repository] };
    }
    return {
      kind: 'visibility',
      visibility: await probeVisibility(
        this.dependencies.github,
        repository.slug,
        this.dependencies.sleep,
      ),
    };
  }
}
