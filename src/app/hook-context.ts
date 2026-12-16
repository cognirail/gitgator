// pre-receive 拿到的上下文：仓标识只认 serve 校验、规范化后经 GITGATOR_SLUG（GitLab 是 GITGATOR_GITLAB）传下来的那个，不从 cwd 推；
// cwd 必须正是它的缓存仓。显示名用原大小写，与 slug 不是同一仓就退回 slug。
import path from 'node:path';

import type { GatewayConfig } from '../domain/gateway-config.ts';
import type { GatewayNotice } from '../domain/gateway-notice.ts';
import { isGatewaySlug } from '../domain/gateway-target.ts';
import { GITHUB_HOST } from '../domain/github.ts';
import { parseGitlabTarget, type GitlabProject } from '../domain/gitlab.ts';
import type { PathInspector } from '../port/path-inspector.ts';

export interface HookContext {
  readonly slug: string;
  readonly displayName: string;
  readonly upstreamUrl: string;
  readonly gitlab?: { readonly project: GitlabProject; readonly pushOptions: readonly string[] };
}

export interface HookEnvironment {
  readonly slug: string | undefined;
  readonly name: string | undefined;
  /** GITGATOR_GITLAB：<主机>/<项目路径>，有它就是 GitLab 推送 */
  readonly gitlab: string | undefined;
  /** receive-pack 收下的 push options（GIT_PUSH_OPTION_<n>） */
  readonly pushOptions: readonly string[];
  readonly cwd: string;
}

/** receive-pack 把 push options 放进 GIT_PUSH_OPTION_COUNT 与 GIT_PUSH_OPTION_<n> */
export function readPushOptions(env: Readonly<Record<string, string | undefined>>): string[] {
  const count = Number(env.GIT_PUSH_OPTION_COUNT ?? '0');
  return Array.from({ length: Number.isInteger(count) ? count : 0 }, (_, index) => {
    return env[`GIT_PUSH_OPTION_${String(index)}`] ?? '';
  });
}

async function isCacheRepository(
  cwd: string,
  root: string,
  slug: string,
  inspector: PathInspector,
): Promise<boolean | undefined> {
  const base = await inspector.realPath(root);
  return base === undefined
    ? undefined
    : (await inspector.realPath(cwd)) === path.join(base, `${slug}.git`);
}

async function resolveGitlabContext(
  target: string,
  environment: HookEnvironment,
  config: GatewayConfig,
  inspector: PathInspector,
  gitlabHosts: readonly string[],
): Promise<HookContext | GatewayNotice> {
  const project = parseGitlabTarget(target, gitlabHosts);
  if (project === undefined) {
    return { code: 'slugMissing' };
  }
  const root = path.join(config.home, 'repos', project.host);
  const isCache = await isCacheRepository(environment.cwd, root, project.slug, inspector);
  if (isCache !== true) {
    return isCache === undefined
      ? { code: 'cacheUnavailable' }
      : { code: 'wrongRepository', slug: target };
  }
  return {
    slug: project.slug,
    displayName: project.path,
    upstreamUrl: `${config.gitlabUpstreamBase}${project.host}/${project.path}.git`,
    gitlab: { project, pushOptions: environment.pushOptions },
  };
}

export async function resolveHookContext(
  environment: HookEnvironment,
  config: GatewayConfig,
  inspector: PathInspector,
  gitlabHosts: readonly string[],
): Promise<HookContext | GatewayNotice> {
  if (environment.gitlab !== undefined) {
    return resolveGitlabContext(environment.gitlab, environment, config, inspector, gitlabHosts);
  }
  const { slug } = environment;
  if (slug === undefined || !isGatewaySlug(slug)) {
    return { code: 'slugMissing' };
  }
  const root = path.join(config.home, 'repos', GITHUB_HOST);
  const isCache = await isCacheRepository(environment.cwd, root, slug, inspector);
  if (isCache !== true) {
    return isCache === undefined ? { code: 'cacheUnavailable' } : { code: 'wrongRepository', slug };
  }
  const name = environment.name;
  const displayName = name?.toLowerCase() === slug ? name : slug;
  // 转推用原大小写：GitHub 对大小写不符的路径照收，但会提示「This repository moved」
  return { slug, displayName, upstreamUrl: `${config.upstreamBase}${displayName}.git` };
}
