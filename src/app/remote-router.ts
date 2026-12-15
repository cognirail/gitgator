// 一次推送的完整分流：先按配置判，放行名单里的 ssh 地址再问 ssh 实际连到哪台主机。
import {
  classifyRemote,
  settleSshCheck,
  type Route,
  type RoutingPolicy,
} from '../domain/routing.ts';
import type { SshDestinationResolver, SshResolution } from '../port/ssh-destination.ts';

export class RemoteRouter {
  private readonly policy: RoutingPolicy;
  private readonly sshResolver: SshDestinationResolver;

  constructor(policy: RoutingPolicy, sshResolver: SshDestinationResolver) {
    this.policy = policy;
    this.sshResolver = sshResolver;
  }

  async route(url: string, siblingRemoteUrls: readonly string[]): Promise<Route> {
    const decision = classifyRemote(url, this.policy, siblingRemoteUrls);
    if (decision.kind !== 'sshCheck') {
      return decision;
    }
    const { remote } = decision;
    const resolution = await this.sshResolver.resolve({
      userhost: remote.userhost,
      port: remote.port,
    });
    return resolution.ok
      ? settleSshCheck(decision, resolution.hostname, this.policy.gitlabHosts)
      : refuseUnresolved(resolution, remote.host);
  }
}

function refuseUnresolved(resolution: Extract<SshResolution, { ok: false }>, host: string): Route {
  switch (resolution.failure) {
    case 'unsafeCommand': {
      return {
        kind: 'refuse',
        reason: { code: 'sshCommandUnsafe', source: resolution.source, host },
      };
    }
    case 'notSsh': {
      return {
        kind: 'refuse',
        reason: { code: 'sshCommandNotSsh', source: resolution.source, host },
      };
    }
    case 'unresolved': {
      return { kind: 'refuse', reason: { code: 'sshUnresolved', host } };
    }
  }
}
