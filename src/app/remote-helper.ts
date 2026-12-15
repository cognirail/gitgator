// git-remote-gitgator 的判决：读安装目录的分流规则，按批 1 的 RemoteRouter 判；连接阶段要跑什么命令也在这里定，入口只管协议与进程。
import type { GatewayNotice } from '../domain/gateway-notice.ts';
import {
  RECEIVE_PACK,
  remoteCommandPath,
  shellQuote,
  type HelperMessage,
} from '../domain/remote-helper.ts';
import type { Route } from '../domain/routing.ts';
import type { LocalGit } from '../port/local-git.ts';
import type { SshCommand, SshDestinationResolver } from '../port/ssh-destination.ts';

import type { GatewayPolicy } from './gateway-policy.ts';
import { RemoteRouter } from './remote-router.ts';

export interface RemoteHelperDependencies {
  readonly policy: GatewayPolicy;
  readonly localGit: LocalGit;
  /** GIT_SSH_COMMAND 的值（空串按没配） */
  readonly environmentSshCommand: string | undefined;
  /** 没配 ssh 命令时拒因里说的来源 */
  readonly defaultSshSource: string;
  readonly sshResolverFor: (command: SshCommand) => SshDestinationResolver;
  /** 把 ssh 命令切成 argv；不合格（引号、元字符、不是 ssh）返回 undefined */
  readonly parseSshArgv: (text: string) => readonly string[] | undefined;
}

export type HelperDecision =
  | { readonly kind: 'route'; readonly route: Route; readonly ssh: SshCommand }
  | { readonly kind: 'notice'; readonly notice: GatewayNotice };

export interface ServeTarget {
  /** <lib>/gitgator-serve */
  readonly serve: string;
  readonly isViaSudo: boolean;
}

/** 连接阶段交给子进程的命令；receivePack 之外的服务都拒 */
export type Connection =
  | { readonly kind: 'spawn'; readonly command: string; readonly args: readonly string[] }
  | { readonly kind: 'refuse'; readonly message: HelperMessage };

const SUDO = '/usr/bin/sudo';
const GATEWAY_USER = 'gitgator';

export class RemoteHelper {
  private readonly dependencies: RemoteHelperDependencies;

  constructor(dependencies: RemoteHelperDependencies) {
    this.dependencies = dependencies;
  }

  /** GIT_SSH_COMMAND > core.sshCommand > ssh：放行校验与真连接用同一个 */
  private async sshCommand(): Promise<SshCommand> {
    const { environmentSshCommand, localGit, defaultSshSource } = this.dependencies;
    if (environmentSshCommand !== undefined && environmentSshCommand !== '') {
      return { text: environmentSshCommand, source: 'GIT_SSH_COMMAND' };
    }
    const configured = await localGit.sshCommand();
    return configured === undefined
      ? { text: 'ssh', source: defaultSshSource }
      : { text: configured, source: 'core.sshCommand' };
  }

  async decide(url: string): Promise<HelperDecision> {
    const { policy, localGit, sshResolverFor } = this.dependencies;
    const owners = await policy.loadOwners();
    if (!owners.ok) {
      return { kind: 'notice', notice: owners.notice };
    }
    const passHosts = await policy.loadPassHosts();
    if (!passHosts.ok) {
      return { kind: 'notice', notice: passHosts.notice };
    }
    const gitlabHosts = await policy.loadGitlabHosts();
    if (!gitlabHosts.ok) {
      return { kind: 'notice', notice: gitlabHosts.notice };
    }
    const refuseRemoteHosts = await policy.loadRefuseRemoteHosts();
    if (!refuseRemoteHosts.ok) {
      return { kind: 'notice', notice: refuseRemoteHosts.notice };
    }
    const ssh = await this.sshCommand();
    const router = new RemoteRouter(
      {
        owners: owners.value,
        passHosts: passHosts.value,
        gitlabHosts: gitlabHosts.value,
        refuseRemoteHosts: refuseRemoteHosts.value,
      },
      sshResolverFor(ssh),
    );
    const route = await router.route(url, await localGit.remoteUrlLines());
    return { kind: 'route', route, ssh };
  }

  /** 只在 route 为 gateway，或 pass 且走 ssh 时调用（pass 的 http(s) 交给 git-remote-https） */
  connect(
    route: Extract<Route, { kind: 'gateway' | 'pass' }>,
    ssh: SshCommand,
    service: string,
    target: ServeTarget,
  ): Connection {
    const isPass = route.kind === 'pass';
    if (service !== RECEIVE_PACK) {
      return { kind: 'refuse', message: { code: 'serviceRefused', service, isPass } };
    }
    if (route.kind === 'gateway') {
      const serveArgs = ['receive', route.target];
      return target.isViaSudo
        ? {
            kind: 'spawn',
            command: SUDO,
            args: ['-n', '-u', GATEWAY_USER, target.serve, ...serveArgs],
          }
        : { kind: 'spawn', command: target.serve, args: serveArgs };
    }
    const argv = this.dependencies.parseSshArgv(ssh.text);
    const [program, ...options] = argv ?? [];
    if (program === undefined) {
      // 判决时同一段文本已校验通过，这里只为类型收窄；万一走到也按拒处理
      return { kind: 'refuse', message: { code: 'serviceRefused', service, isPass } };
    }
    const { remote } = route;
    const portOptions = remote.port === undefined ? [] : ['-p', remote.port];
    return {
      kind: 'spawn',
      command: program,
      args: [
        ...options,
        ...portOptions,
        remote.userhost,
        `${service} ${shellQuote(remoteCommandPath(remote))}`,
      ],
    };
  }
}
