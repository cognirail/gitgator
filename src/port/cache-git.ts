// serve 对网关缓存裸仓的 git 操作。返回 false / undefined 即该步失败，由调用方按步骤给拒因。

export interface FetchOptions {
  /** 删掉上游已没有的 ref */
  readonly isPruned: boolean;
  /** false 时加 --no-tags：fork 上游的 tag 不进缓存仓 */
  readonly isTagFollowing: boolean;
}

export interface CacheGit {
  /** git init --bare 并钉 core.hooksPath */
  initBare(repository: string, hooksPath: string): Promise<boolean>;
  /** ls-remote --symref <url> HEAD 里的默认分支 ref；拿不到返回 undefined */
  remoteDefaultBranch(url: string): Promise<string | undefined>;
  setHead(repository: string, ref: string): Promise<boolean>;
  /** core.hooksPath 当前值；没设返回 undefined */
  hooksPath(repository: string): Promise<string | undefined>;
  fetch(
    repository: string,
    url: string,
    refspecs: readonly string[],
    options: FetchOptions,
  ): Promise<boolean>;
  /** prefix 下的全部 ref 名；列失败返回 undefined（不能当成「没有」） */
  listRefs(repository: string, prefix: string): Promise<readonly string[] | undefined>;
  deleteRefs(repository: string, references: readonly string[]): Promise<boolean>;
}
