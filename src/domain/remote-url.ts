// 推送地址的结构：https / http / ssh 三种 URL 写法，以及 scp 写法 user@host:path。

export type RemoteScheme = 'https' | 'http' | 'ssh' | 'scp';

export interface RemoteUrl {
  readonly scheme: RemoteScheme;
  /** 连接时交给 ssh 的目标，可带 user@，不带端口 */
  readonly userhost: string;
  /** 小写、不带 user 与端口 */
  readonly host: string;
  readonly port: string | undefined;
  /** 主机之后的部分，不带开头的 / 或 : */
  readonly path: string;
}

const URL_SCHEMES = ['https', 'http', 'ssh'] as const;
const SCHEME_SEPARATOR = '://';

/** 认不出的写法（本地路径、host:path 不带用户等）返回 undefined */
export function parseRemoteUrl(url: string): RemoteUrl | undefined {
  const scheme = URL_SCHEMES.find((candidate) => url.startsWith(`${candidate}${SCHEME_SEPARATOR}`));
  return scheme === undefined
    ? parseScpUrl(url)
    : parseSchemeUrl(scheme, url.slice(scheme.length + SCHEME_SEPARATOR.length));
}

// 各客户端（libcurl、ssh、本实现）对含糊写法的切分可能不同：多个 @、? # \ 空白、非常规主机名一律认不出，按拒推处理
const HOSTNAME = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;
const USER = /^[^@/?#\\\s]+$/;
const PORT = /^\d+$/;

function parseSchemeUrl(scheme: RemoteScheme, rest: string): RemoteUrl | undefined {
  const slash = rest.indexOf('/');
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? '' : rest.slice(slash + 1);
  const at = authority.indexOf('@');
  const user = at === -1 ? undefined : authority.slice(0, at);
  const hostPort = authority.slice(at + 1);
  const colon = hostPort.indexOf(':');
  const hostname = colon === -1 ? hostPort : hostPort.slice(0, colon);
  const rawPort = colon === -1 ? '' : hostPort.slice(colon + 1);
  if (rawPort !== '' && !PORT.test(rawPort)) {
    return undefined;
  }
  return buildRemoteUrl(scheme, user, hostname, rawPort === '' ? undefined : rawPort, path);
}

/** user@host:path；: 前带 / 的是本地路径 */
function parseScpUrl(url: string): RemoteUrl | undefined {
  const colon = url.indexOf(':');
  const userhost = colon === -1 ? '' : url.slice(0, colon);
  const at = userhost.indexOf('@');
  if (at === -1 || userhost.includes('/')) {
    return undefined;
  }
  return buildRemoteUrl(
    'scp',
    userhost.slice(0, at),
    userhost.slice(at + 1),
    undefined,
    url.slice(colon + 1),
  );
}

function buildRemoteUrl(
  scheme: RemoteScheme,
  user: string | undefined,
  hostname: string,
  port: string | undefined,
  path: string,
): RemoteUrl | undefined {
  if (!HOSTNAME.test(hostname) || (user !== undefined && !USER.test(user))) {
    return undefined;
  }
  const userhost = user === undefined ? hostname : `${user}@${hostname}`;
  return { scheme, userhost, host: hostname.toLowerCase(), port, path };
}

/** 打印前去掉 URL 里的 userinfo（可能带令牌）；scp 写法的 user@ 是 ssh 用户名，原样保留 */
export function redactRemoteUrl(url: string): string {
  const separator = url.indexOf(SCHEME_SEPARATOR);
  if (separator === -1) {
    return url;
  }
  const start = separator + SCHEME_SEPARATOR.length;
  const authorityEnd = url.indexOf('/', start);
  const authority = url.slice(start, authorityEnd === -1 ? undefined : authorityEnd);
  const at = authority.lastIndexOf('@');
  return at === -1 ? url : `${url.slice(0, start)}${url.slice(start + at + 1)}`;
}
