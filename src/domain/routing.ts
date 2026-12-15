// 推送分流判据：github.com 与 gitlab_hosts → 网关；放行名单命中 → 原样推送；其余 → 拒绝。真推送与自检共用这一份。
import { parseGitlabProject } from './gitlab.ts';
import { GITHUB_HOST, isSameOwner, parseGithubRepository } from './github.ts';
import { isHostMatch } from './host-pattern.ts';
import { parseRemoteUrl, redactRemoteUrl, type RemoteUrl } from './remote-url.ts';

export interface RoutingPolicy {
  readonly owners: readonly string[];
  readonly passHosts: readonly string[];
  /** 经网关写的 GitLab 主机：先于放行名单判，同一主机不会被原样放行 */
  readonly gitlabHosts: readonly string[];
  /** 仓里同时有这些主机的 remote 时拒推 GitHub（防手滑） */
  readonly refuseRemoteHosts: readonly string[];
}

export type RefuseReason =
  | { readonly code: 'unparseable'; readonly url: string }
  | { readonly code: 'invalidGithubPath'; readonly url: string }
  | { readonly code: 'invalidGitlabPath'; readonly url: string }
  | { readonly code: 'siblingRemoteRefused'; readonly host: string; readonly remote: string }
  | { readonly code: 'ownerNotAllowed'; readonly owner: string }
  | { readonly code: 'sshCommandUnsafe'; readonly source: string; readonly host: string }
  | { readonly code: 'sshCommandNotSsh'; readonly source: string; readonly host: string }
  | { readonly code: 'sshUnresolved'; readonly host: string }
  | { readonly code: 'sshAliasToGithub'; readonly host: string; readonly destination: string }
  | { readonly code: 'sshAliasToGitlab'; readonly host: string; readonly destination: string }
  | { readonly code: 'hostNotAllowed'; readonly host: string };

export type Route =
  /** target：交给网关 receive 的仓标识，github.com/<owner>/<repo> 或 <GitLab 主机>/<项目路径> */
  | { readonly kind: 'gateway'; readonly target: string }
  | { readonly kind: 'pass'; readonly remote: RemoteUrl; readonly pattern: string }
  | { readonly kind: 'refuse'; readonly reason: RefuseReason };

/** 放行名单命中、但走 ssh：别名可能指到 GitHub，要按 ssh 实际连到的主机再判一次 */
export interface PendingSshCheck {
  readonly kind: 'sshCheck';
  readonly remote: RemoteUrl;
  readonly pattern: string;
}

/** siblingRemoteUrls：同一个仓里所有 remote 的 url 与 pushurl */
export function classifyRemote(
  url: string,
  policy: RoutingPolicy,
  siblingRemoteUrls: readonly string[],
): Route | PendingSshCheck {
  const remote = parseRemoteUrl(url);
  if (remote === undefined) {
    return refuse({ code: 'unparseable', url: redactRemoteUrl(url) });
  }
  if (remote.host === GITHUB_HOST) {
    return classifyGithub(url, remote, policy, siblingRemoteUrls);
  }
  if (policy.gitlabHosts.includes(remote.host)) {
    const project = parseGitlabProject(remote.host, remote.path);
    // 网关只按默认端口的 https://<host>/ 转推：http(s) 地址带了别的端口就是另一个服务，不猜
    const isOtherPort =
      (remote.scheme === 'https' || remote.scheme === 'http') &&
      remote.port !== undefined &&
      remote.port !== '443';
    return project === undefined || isOtherPort
      ? refuse({ code: 'invalidGitlabPath', url: redactRemoteUrl(url) })
      : { kind: 'gateway', target: `${project.host}/${project.path}` };
  }
  const pattern = policy.passHosts.find((candidate) => isHostMatch(candidate, remote.host));
  if (pattern === undefined) {
    return refuse({ code: 'hostNotAllowed', host: remote.host });
  }
  return {
    kind: remote.scheme === 'ssh' || remote.scheme === 'scp' ? 'sshCheck' : 'pass',
    remote,
    pattern,
  };
}

function classifyGithub(
  url: string,
  remote: RemoteUrl,
  policy: RoutingPolicy,
  siblingRemoteUrls: readonly string[],
): Route {
  const repository = parseGithubRepository(trimPath(remote.path));
  if (repository === undefined) {
    return refuse({ code: 'invalidGithubPath', url: redactRemoteUrl(url) });
  }
  for (const host of policy.refuseRemoteHosts) {
    const siblingUrl = siblingRemoteUrls.find((candidate) =>
      candidate.toLowerCase().includes(host.toLowerCase()),
    );
    if (siblingUrl !== undefined) {
      return refuse({ code: 'siblingRemoteRefused', host, remote: redactRemoteUrl(siblingUrl) });
    }
  }
  return policy.owners.some((owner) => isSameOwner(owner, repository.owner))
    ? { kind: 'gateway', target: `${GITHUB_HOST}/${repository.owner}/${repository.name}` }
    : refuse({ code: 'ownerNotAllowed', owner: repository.owner });
}

/** ssh 解析出的实际主机名指到 GitHub 或 gitlab_hosts 里的主机就拒（它们只经网关），否则放行 */
export function settleSshCheck(
  check: PendingSshCheck,
  destination: string,
  gitlabHosts: readonly string[],
): Route {
  // 完整域名写法 host. 与 host 是同一台机器
  const host = destination.toLowerCase().replace(/\.$/, '');
  if (host === GITHUB_HOST || host.endsWith(`.${GITHUB_HOST}`)) {
    return refuse({ code: 'sshAliasToGithub', host: check.remote.host, destination: host });
  }
  return gitlabHosts.includes(host)
    ? refuse({ code: 'sshAliasToGitlab', host: check.remote.host, destination: host })
    : { kind: 'pass', remote: check.remote, pattern: check.pattern };
}

function trimPath(path: string): string {
  const withoutLead = path.startsWith('/') ? path.slice(1) : path;
  return withoutLead.endsWith('/') ? withoutLead.slice(0, -1) : withoutLead;
}

function refuse(reason: RefuseReason): Route {
  return { kind: 'refuse', reason };
}
