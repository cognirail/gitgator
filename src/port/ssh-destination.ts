// ssh 目的地解析接口：按 git 实际会用的 ssh 命令，问出一个 ssh 目标真正连到哪台主机（Host 别名、HostName 都算进去）。

/** text：GIT_SSH_COMMAND > core.sshCommand > ssh 中第一个有值的；source：它来自哪一项 */
export interface SshCommand {
  readonly text: string;
  readonly source: string;
}

export interface SshTarget {
  readonly userhost: string;
  readonly port: string | undefined;
}

export type SshResolution =
  | { readonly ok: true; readonly hostname: string }
  /** source：ssh 命令取自哪里（GIT_SSH_COMMAND / core.sshCommand / 默认）；拒因只说来源，不回显命令本身 */
  | {
      readonly ok: false;
      readonly failure: 'unsafeCommand' | 'notSsh' | 'unresolved';
      readonly source: string;
    };

export interface SshDestinationResolver {
  resolve(target: SshTarget): Promise<SshResolution>;
}
