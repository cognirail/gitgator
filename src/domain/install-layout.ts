// 装机位置：固定入口是指向当前版本目录的链接，升级时原子换链接，入口任何时刻都在（推送中途找 hook 不会落空）。
import type { GatewayConfig } from './gateway-config.ts';

export interface InstallLayout {
  /** 固定入口：sudoers、/usr/local/bin 的链接、全局 gitconfig、缓存仓 hooksPath 都指这里 */
  readonly entry: string;
  /** 版本目录的父目录：每次激活一个 <清单哈希>-<随机后缀> 子目录 */
  readonly releases: string;
  /** root 的工作区：activate 把暂存目录拷到这里再重算哈希 */
  readonly state: string;
  /** PATH 上的链接（第 7 步建、uninstall 删、doctor 查）：各自指向 <入口>/<同名启动器> */
  readonly links: readonly string[];
}

/** 从旧版（入口是真目录）迁过来时，旧目录移到 <releases>/legacy，下一次 activate 成功后删掉 */
export const LEGACY_RELEASE = 'legacy';
/** 换入口时新链接先建在 <entry>.next，再 rename 盖过去 */
export const ENTRY_NEXT_SUFFIX = '.next';

export const PRODUCTION_LAYOUT: InstallLayout = {
  entry: '/usr/local/libexec/gitgator',
  releases: '/usr/local/libexec/gitgator-releases',
  state: '/var/db/gitgator',
  links: ['git-remote-gitgator', 'gitgator', 'gh-read'].map((name) => `/usr/local/bin/${name}`),
};

/** PATH 链接应指向的目标：<入口>/<链接的文件名>（即 release 根下同名启动器，见 LAUNCHERS） */
export function linkTarget(entry: string, link: string): string {
  return `${entry}/${link.slice(link.lastIndexOf('/') + 1)}`;
}

/** 链接是本工具的：readlink 恰为 linkTarget（不解析 ..、不跟随中间链接） */
export function isOwnLink(readTarget: string | undefined, entry: string, link: string): boolean {
  return readTarget === linkTarget(entry, link);
}

const COMMAND_LINE_TOOLS = '/Library/Developer/CommandLineTools/usr/bin';

/** 生产 conf：与旧版激活时写的值相同（GG_CURL 删除；GG_LIBRARY、GG_API_BASE 新增） */
export const PRODUCTION_GATEWAY_CONFIG: GatewayConfig = {
  library: PRODUCTION_LAYOUT.entry,
  home: '/Users/gitgator',
  git: `${COMMAND_LINE_TOOLS}/git`,
  path: `${COMMAND_LINE_TOOLS}:/usr/bin:/bin`,
  upstreamBase: 'https://github.com/',
  apiBase: 'https://api.github.com',
  isChainChecked: true,
  log: '/var/log/gitgator/push.jsonl',
  isServeViaSudo: true,
  security: '/usr/bin/security',
  gitlabUpstreamBase: 'https://',
  gitlabApiBase: 'https://',
};
