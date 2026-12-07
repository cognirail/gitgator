// 本机账号目录（生产是 dscl，root 调用）：只放建网关账号用到的几个操作。
export type AccountLookup =
  | { readonly kind: 'absent' }
  /** 原始 dscl . -read 输出，由 domain 解析 */
  | { readonly kind: 'present'; readonly text: string };

export interface AccountDirectory {
  /** 读不出也不是「不存在」时抛错 */
  read(name: string, keys: readonly string[]): Promise<AccountLookup>;
  usedUniqueIds(): Promise<ReadonlySet<number>>;
  create(name: string): Promise<void>;
  set(name: string, key: string, value: string): Promise<void>;
}
