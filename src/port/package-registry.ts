// npm registry 的只读接口：查某个版本的下载地址与完整性值，下载 tarball。update 从 npm 来源导出前用它核对字节。

export interface PackageVersion {
  /** tarball 下载地址 */
  readonly tarball: string;
  /** SRI 形式的完整性值，如 sha512-<base64> */
  readonly integrity: string;
}

export interface PackageRegistry {
  /** 这个版本没发布过返回 undefined；网络或格式错误抛出 */
  version(name: string, version: string): Promise<PackageVersion | undefined>;
  download(url: string): Promise<Uint8Array>;
}
