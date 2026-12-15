// 网关对缓存裸仓与 GitHub 上游的 git 操作。失败（退出码非 0）的约定写在各方法上。

export interface PushResult {
  readonly exitCode: number | undefined;
  /** stdout 与 stderr 合并，--porcelain 格式 */
  readonly output: string;
}

export interface GatewayGit {
  /** git ls-remote 的原始输出；失败返回 undefined */
  listRemoteRefs(url: string): Promise<string | undefined>;
  /** git log --format=%h%x1f%an <%ae>%x1f%cn <%ce> <new> --not --all；失败返回 undefined */
  listNewCommitIdentities(newOid: string): Promise<string | undefined>;
  /** git push --porcelain --atomic，每个 push option 一个 -o；退出码由调用方判 */
  push(
    url: string,
    leases: readonly string[],
    refspecs: readonly string[],
    pushOptions: readonly string[],
  ): Promise<PushResult>;
}
