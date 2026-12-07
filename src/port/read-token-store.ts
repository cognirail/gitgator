// 你的账号里按 owner 存的 GitHub 只读令牌（拉取用）。令牌只经返回值交给调用方，不落盘、不进日志。
export interface ReadTokenStore {
  /** 没有该 owner 的令牌或读不出来都返回 undefined */
  find(owner: string): Promise<string | undefined>;
}
