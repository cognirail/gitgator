// 卸载时删网关账号（生产是 dscl . -delete，root 调用）。
export interface AccountRemoval {
  delete(name: string): Promise<void>;
}
