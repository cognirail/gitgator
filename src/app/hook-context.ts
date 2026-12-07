// pre-receive 拿到的上下文：仓标识只认 serve 校验、规范化后经 GITGATOR_SLUG 传下来的那个，不从 cwd 推；
// cwd 必须正是它的缓存仓。显示名用原大小写，与 slug 不是同一仓就退回 slug。
import path from 'node:path';

import type { GatewayConfig } from '../domain/gateway-config.ts';
import type { GatewayNotice } from '../domain/gateway-notice.ts';
import { isGatewaySlug } from '../domain/gateway-target.ts';
import { GITHUB_HOST } from '../domain/github.ts';
import type { PathInspector } from '../port/path-inspector.ts';

export interface HookContext {
  readonly slug: string;
  readonly displayName: string;
  readonly upstreamUrl: string;
}

export interface HookEnvironment {
  readonly slug: string | undefined;
  readonly name: string | undefined;
  readonly cwd: string;
}

export async function resolveHookContext(
  environment: HookEnvironment,
  config: GatewayConfig,
  inspector: PathInspector,
): Promise<HookContext | GatewayNotice> {
  const { slug } = environment;
  if (slug === undefined || !isGatewaySlug(slug)) {
    return { code: 'slugMissing' };
  }
  const base = await inspector.realPath(path.join(config.home, 'repos', GITHUB_HOST));
  if (base === undefined) {
    return { code: 'cacheUnavailable' };
  }
  if ((await inspector.realPath(environment.cwd)) !== path.join(base, `${slug}.git`)) {
    return { code: 'wrongRepository', slug };
  }
  const name = environment.name;
  return {
    slug,
    displayName: name?.toLowerCase() === slug ? name : slug,
    upstreamUrl: `${config.upstreamBase}${slug}.git`,
  };
}
