// remote helper 在推送者的仓目录里要问 git 的几件事（以你的账号，读你的 gitconfig）。

export interface LocalGit {
  /** 本仓所有 remote 的 url / pushurl 配置行（「键 值」整行，与旧版 grep 的范围一致）；读不到返回空 */
  remoteUrlLines(): Promise<readonly string[]>;
  /** core.sshCommand 的值；没配返回 undefined */
  sshCommand(): Promise<string | undefined>;
  /** git --exec-path：放行的 https 推送交给这里的 git-remote-https */
  execPath(): Promise<string>;
}
