// 网关安装目录里的配置文件 <lib>/conf（root 写、只读给网关）：一行一个 KEY=VALUE，不 source、不求值；缺键或多出未知键整份不认。
export interface GatewayConfig {
  /** 网关的固定入口路径（生产 /usr/local/libexec/gitgator，指向当前版本目录的链接）：缓存仓 hooksPath 钉在这里 */
  readonly library: string;
  /** gitgator 账号的家目录：缓存仓、写令牌头文件都在这里 */
  readonly home: string;
  /** 绝对路径的 git（执行链校验覆盖它与它的 exec-path） */
  readonly git: string;
  /** 给 git 子进程的 PATH，冒号分隔的绝对目录 */
  readonly path: string;
  /** 转推目标前缀：生产 https://github.com/，测试可为 file:// */
  readonly upstreamBase: string;
  /** GitHub REST API 根：生产 https://api.github.com，测试可为本机回环地址加端口 */
  readonly apiBase: string;
  readonly isChainChecked: boolean;
  /** 推送日志文件 */
  readonly log: string;
  /** remote helper 经 sudo -n -u gitgator 调网关；false 只给测试（同一用户直调） */
  readonly isServeViaSudo: boolean;
  /** credential helper 读 Keychain 用的程序 */
  readonly security: string;
  /** GitLab 转推前缀，后接 <主机>/<项目路径>.git：生产 https://，测试可为 file:// */
  readonly gitlabUpstreamBase: string;
  /** GitLab API 前缀，后接 <主机>/api/v4：生产 https://，测试可为本机回环地址加端口 */
  readonly gitlabApiBase: string;
}

export type GatewayConfigIssue =
  | { readonly code: 'badLine'; readonly line: number }
  | { readonly code: 'unknownKey'; readonly key: string }
  | { readonly code: 'missingKey'; readonly key: string }
  | { readonly code: 'badValue'; readonly key: string };

export type GatewayConfigParse =
  | { readonly ok: true; readonly config: GatewayConfig }
  | { readonly ok: false; readonly issue: GatewayConfigIssue };

/** 网关配置文件在安装目录里的文件名 */
export const GATEWAY_CONFIG_FILE = 'conf';

const KEYS = [
  'GG_LIBRARY',
  'GG_HOME',
  'GG_GIT',
  'GG_PATH',
  'GG_UPSTREAM_BASE',
  'GG_API_BASE',
  'GG_CHAIN_CHECK',
  'GG_LOG',
  'GG_SUDO',
  'GG_SECURITY',
  'GG_GITLAB_UPSTREAM_BASE',
  'GG_GITLAB_API_BASE',
] as const;
type Key = (typeof KEYS)[number];
/** 缺了取生产值：升级时 conf 由已装的旧版 activate 写出，没有这两行；生产值只能是 https://，缺省不会把转推引到别处 */
const DEFAULTS: Readonly<Partial<Record<Key, string>>> = {
  GG_GITLAB_UPSTREAM_BASE: 'https://',
  GG_GITLAB_API_BASE: 'https://',
};
const KEY_SET: ReadonlySet<string> = new Set(KEYS);

const ABSOLUTE_PATH = /^\/[^\0\n]*$/;
const UPSTREAM_BASE = /^(?:https:\/\/github\.com\/|file:\/\/\/[^\0\n]*\/)$/;
const API_BASE = /^(?:https:\/\/api\.github\.com|http:\/\/127\.0\.0\.1:\d{1,5})$/;
const GITLAB_UPSTREAM_BASE = /^(?:https:\/\/|file:\/\/\/[^\0\n]*\/)$/;
const GITLAB_API_BASE = /^(?:https:\/\/|http:\/\/127\.0\.0\.1:\d{1,5}\/)$/;

const VALIDATORS: Readonly<Record<Key, (value: string) => boolean>> = {
  GG_LIBRARY: (value) => ABSOLUTE_PATH.test(value),
  GG_HOME: (value) => ABSOLUTE_PATH.test(value),
  GG_GIT: (value) => ABSOLUTE_PATH.test(value),
  GG_PATH: (value) => value.split(':').every((directory) => ABSOLUTE_PATH.test(directory)),
  GG_UPSTREAM_BASE: (value) => UPSTREAM_BASE.test(value),
  GG_API_BASE: (value) => API_BASE.test(value),
  GG_CHAIN_CHECK: (value) => value === '0' || value === '1',
  GG_LOG: (value) => ABSOLUTE_PATH.test(value),
  GG_SUDO: (value) => value === '0' || value === '1',
  GG_SECURITY: (value) => ABSOLUTE_PATH.test(value),
  GG_GITLAB_UPSTREAM_BASE: (value) => GITLAB_UPSTREAM_BASE.test(value),
  GG_GITLAB_API_BASE: (value) => GITLAB_API_BASE.test(value),
};

function isKey(name: string): name is Key {
  return KEY_SET.has(name);
}

export function parseGatewayConfig(text: string): GatewayConfigParse {
  const values = new Map<Key, string>();
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '' || line.startsWith('#')) {
      continue;
    }
    const equals = line.indexOf('=');
    if (equals <= 0) {
      return { ok: false, issue: { code: 'badLine', line: index + 1 } };
    }
    const key = line.slice(0, equals);
    if (!isKey(key)) {
      return { ok: false, issue: { code: 'unknownKey', key } };
    }
    const value = line.slice(equals + 1);
    if (!VALIDATORS[key](value)) {
      return { ok: false, issue: { code: 'badValue', key } };
    }
    values.set(key, value);
  }
  const missing = KEYS.find((key) => !values.has(key) && DEFAULTS[key] === undefined);
  if (missing !== undefined) {
    return { ok: false, issue: { code: 'missingKey', key: missing } };
  }
  const read = (key: Key): string => values.get(key) ?? DEFAULTS[key] ?? '';
  return {
    ok: true,
    config: {
      library: read('GG_LIBRARY'),
      home: read('GG_HOME'),
      git: read('GG_GIT'),
      path: read('GG_PATH'),
      upstreamBase: read('GG_UPSTREAM_BASE'),
      apiBase: read('GG_API_BASE'),
      isChainChecked: read('GG_CHAIN_CHECK') === '1',
      log: read('GG_LOG'),
      isServeViaSudo: read('GG_SUDO') === '1',
      security: read('GG_SECURITY'),
      gitlabUpstreamBase: read('GG_GITLAB_UPSTREAM_BASE'),
      gitlabApiBase: read('GG_GITLAB_API_BASE'),
    },
  };
}

/** 安装时写出的配置文本，与 parseGatewayConfig 互逆 */
export function formatGatewayConfig(config: GatewayConfig): string {
  return [
    `GG_LIBRARY=${config.library}`,
    `GG_HOME=${config.home}`,
    `GG_GIT=${config.git}`,
    `GG_PATH=${config.path}`,
    `GG_UPSTREAM_BASE=${config.upstreamBase}`,
    `GG_API_BASE=${config.apiBase}`,
    `GG_CHAIN_CHECK=${config.isChainChecked ? '1' : '0'}`,
    `GG_LOG=${config.log}`,
    `GG_SUDO=${config.isServeViaSudo ? '1' : '0'}`,
    `GG_SECURITY=${config.security}`,
    `GG_GITLAB_UPSTREAM_BASE=${config.gitlabUpstreamBase}`,
    `GG_GITLAB_API_BASE=${config.gitlabApiBase}`,
    '',
  ].join('\n');
}
