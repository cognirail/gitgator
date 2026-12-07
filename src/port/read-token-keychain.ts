// 只读令牌写进你的 Keychain（读回走 ReadTokenStore）。
export interface ReadTokenKeychain {
  /** 同 owner 已有就覆盖；返回 security 是否成功 */
  save(owner: string, token: string): Promise<boolean>;
}
