// 读路由：你的全局 gitconfig 里让 github.com 拉取走只读令牌的三处设置（同旧版 read_route_on），
// 以及直推探针（probe）对 git / API 输出的判据。
export const READ_INSTEAD_OF = 'url.https://github.com/.insteadOf';
export const READ_HELPER = 'credential.https://github.com.helper';
export const READ_USE_HTTP_PATH = 'credential.https://github.com.useHttpPath';
export const READ_ROUTE_KEYS = [READ_INSTEAD_OF, READ_HELPER, READ_USE_HTTP_PATH] as const;
export type ReadRouteKey = (typeof READ_ROUTE_KEYS)[number];

/** scp 写法的 github 地址改写成 https，拉取才会问 credential helper */
export const SCP_GITHUB = 'git@github.com:';

export type ReadRouteValues = Readonly<Record<ReadRouteKey, readonly string[]>>;

/** 三处都到位：insteadOf 含 scp 前缀；helper 恰为「空值（清掉继承的 osxkeychain）+ 本工具 helper」；useHttpPath=true */
export function isReadRouteOn(values: ReadRouteValues, credentialHelper: string): boolean {
  const helpers = values[READ_HELPER];
  return (
    values[READ_INSTEAD_OF].includes(SCP_GITHUB) &&
    helpers.length === 2 &&
    helpers[0] === '' &&
    helpers[1] === credentialHelper &&
    values[READ_USE_HTTP_PATH].length === 1 &&
    values[READ_USE_HTTP_PATH][0] === 'true'
  );
}

/** 读路由改写前、改写后两份快照，接在 ~/.gitconfig 后面（同旧版 RR_ORIG / RR_WROTE） */
export const ROUTE_ORIGINAL_SUFFIX = '.gitgator-orig';
export const ROUTE_WROTE_SUFFIX = '.gitgator-wrote';

/** 一个键的快照段：一行一个「键<TAB>=值」，没有的键「键<TAB>-」（同旧版 kv_dump） */
export function formatKeySnapshot(key: ReadRouteKey, values: readonly string[]): string {
  return values.length === 0
    ? `${key}\t-\n`
    : values.map((value) => `${key}\t=${value}\n`).join('');
}

/** 读路由改动前的原值快照（供 uninstall 还原） */
export function formatRouteSnapshot(values: ReadRouteValues): string {
  return READ_ROUTE_KEYS.map((key) => formatKeySnapshot(key, values[key])).join('');
}

/** 从整份快照取出一个键的段（格式同 formatKeySnapshot）；快照里没有这个键返回空串 */
export function keySnapshot(text: string, key: ReadRouteKey): string {
  return text
    .split('\n')
    .filter((line) => line.split('\t', 1)[0] === key)
    .map((line) => `${line}\n`)
    .join('');
}

/** 键段还原成值列表：「键<TAB>-」为 []；段为空或有认不出的行返回 undefined */
export function parseKeySnapshot(
  segment: string,
  key: ReadRouteKey,
): readonly string[] | undefined {
  if (segment === `${key}\t-\n`) {
    return [];
  }
  const lines = segment.replace(/\n$/, '').split('\n');
  const prefix = `${key}\t=`;
  const isReadable = segment !== '' && lines.every((line) => line.startsWith(prefix));
  return isReadable ? lines.map((line) => line.slice(prefix.length)) : undefined;
}

export type ProbeOutcome = 'ok' | 'no' | 'info' | 'other';

const SSH_DENIED = /Permission denied \(publickey\)|denied to|not granted|ERROR: Permission/;
const SSH_NO_KEY = 'Permission denied (publickey)';
const HTTPS_DENIED =
  /Permission .* denied|Write access to repository not granted|could not read Username|Authentication failed|terminal prompts disabled|403/;
const HTTPS_NO_CREDENTIAL = /could not read Username|terminal prompts disabled/;

/** ssh 直推：推成 = ok；没有 key 只是信息；被拒且是权限原因 = no */
export function judgeSshProbe(isPushed: boolean, output: string): ProbeOutcome {
  if (isPushed) {
    return 'ok';
  }
  if (output.includes(SSH_NO_KEY)) {
    return 'info';
  }
  return SSH_DENIED.test(output) ? 'no' : 'other';
}

export function judgeHttpsProbe(isPushed: boolean, output: string): ProbeOutcome {
  if (isPushed) {
    return 'ok';
  }
  if (HTTPS_NO_CREDENTIAL.test(output)) {
    return 'info';
  }
  return HTTPS_DENIED.test(output) ? 'no' : 'other';
}

/** API 直写：201 写进去了；401 / 403（非限流）/ 404（已证实仓在、只是藏起来）= 写不进 */
export function judgeApiProbe(
  status: number | 'network',
  isRateLimited: boolean,
  isCanaryKnownPrivate: boolean,
): ProbeOutcome | 'ratelimit' {
  if (status === 201) {
    return 'ok';
  }
  if (status === 401) {
    return 'no';
  }
  if (status === 403) {
    return isRateLimited ? 'ratelimit' : 'no';
  }
  return status === 404 && isCanaryKnownPrivate ? 'no' : 'other';
}

/** allow 要求每一路都写得进（info = 这条路本来就没配，不算失败）；deny 要求每一路都写不进 */
export function isProbePassed(
  want: 'allow' | 'deny',
  outcome: ProbeOutcome | 'ratelimit',
): boolean {
  return want === 'allow'
    ? outcome === 'ok' || outcome === 'info'
    : outcome === 'no' || outcome === 'info';
}
