// 网关账号 gitgator：隐藏的系统账号，不能登录、没有密码，家目录 700 只放缓存仓与写令牌。
// 重跑安装时按这几个属性认「是不是本工具建的」：同名但属性不符的账号不接管（旧版 gg_user_check 同一判据）。

export const GATEWAY_ACCOUNT = {
  name: 'gitgator',
  realName: 'gitGator',
  home: '/Users/gitgator',
  shell: '/usr/bin/false',
  /** staff */
  primaryGroup: 20,
} as const;

/** 系统账号段：400–499，避开 500 起的普通用户 */
const FIRST_UID = 400;
const LAST_UID = 499;
const OWN_UID = /^4\d\d$/;

/** 网关账号所在的系统 uid 段（建账号时就从这里选） */
export function isSystemUid(uid: number): boolean {
  return uid >= FIRST_UID && uid <= LAST_UID;
}

export interface AccountRecord {
  readonly realName: string | undefined;
  readonly home: string | undefined;
  readonly shell: string | undefined;
  readonly uniqueId: string | undefined;
  readonly isHidden: string | undefined;
}

/** dscl . -read 的输出：值可能折到下一行（「键:\n 值」），原生属性带 dsAttrTypeNative: 前缀 */
export function parseDsclValues(text: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  const joined = text.replaceAll(/:\n +/g, ': ');
  for (const rawLine of joined.split('\n')) {
    const line = rawLine.startsWith('dsAttrTypeNative:')
      ? rawLine.slice('dsAttrTypeNative:'.length)
      : rawLine;
    const colon = line.indexOf(': ');
    if (colon > 0) {
      values.set(line.slice(0, colon), line.slice(colon + 2));
    }
  }
  return values;
}

export function parseDsclRecord(text: string): AccountRecord {
  const values = parseDsclValues(text);
  return {
    realName: values.get('RealName'),
    home: values.get('NFSHomeDirectory'),
    shell: values.get('UserShell'),
    uniqueId: values.get('UniqueID'),
    isHidden: values.get('IsHidden'),
  };
}

export function isOwnAccount(record: AccountRecord): boolean {
  return (
    record.realName === GATEWAY_ACCOUNT.realName &&
    record.home === GATEWAY_ACCOUNT.home &&
    record.shell === GATEWAY_ACCOUNT.shell &&
    record.isHidden === '1' &&
    record.uniqueId !== undefined &&
    OWN_UID.test(record.uniqueId)
  );
}

/** 400 起第一个没被占的 uid；系统段用满返回 undefined */
export function pickUniqueId(used: ReadonlySet<number>): number | undefined {
  for (let uid = FIRST_UID; uid <= LAST_UID; uid++) {
    if (!used.has(uid)) {
      return uid;
    }
  }
  return undefined;
}

/** 新建账号时逐项写入并读回核对的属性（密码 * 另写，读不回） */
export function accountAttributes(uniqueId: number): ReadonlyMap<string, string> {
  return new Map([
    ['UniqueID', String(uniqueId)],
    ['PrimaryGroupID', String(GATEWAY_ACCOUNT.primaryGroup)],
    ['UserShell', GATEWAY_ACCOUNT.shell],
    ['NFSHomeDirectory', GATEWAY_ACCOUNT.home],
    ['RealName', GATEWAY_ACCOUNT.realName],
    ['IsHidden', '1'],
  ]);
}
