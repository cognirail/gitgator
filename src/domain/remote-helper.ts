// remote helper 的判决之外的部分：给推送者看的提示，以及放行 ssh 推送时交给远端 shell 的命令。
import type { RemoteUrl } from './remote-url.ts';

export type HelperMessage =
  | { readonly code: 'passed'; readonly host: string; readonly pattern: string }
  /** 网关只接推送；放行分支的 ssh 也只接推送 */
  | { readonly code: 'serviceRefused'; readonly service: string; readonly isPass: boolean }
  /** 没配 GIT_SSH_COMMAND 与 core.sshCommand 时，拒因里说的 ssh 命令来源 */
  | { readonly code: 'defaultSshSource' };

export const RECEIVE_PACK = 'git-receive-pack';
const QUOTE_ESCAPE = String.raw`'\''`;
const BANG_ESCAPE = String.raw`'\!'`;

/** 照 git 的 sq_quote 包单引号（' → '\''，! → '\!'），交给远端 shell */
export function shellQuote(text: string): string {
  const quoted = text.split("'").join(QUOTE_ESCAPE).split('!').join(BANG_ESCAPE);
  return `'${quoted}'`;
}

/** git 自己的写法：scp 写法路径原样；ssh:// 写法是绝对路径，/~user 去掉前导 / */
export function remoteCommandPath(remote: RemoteUrl): string {
  if (remote.scheme !== 'ssh') {
    return remote.path;
  }
  const absolute = `/${remote.path}`;
  return absolute.startsWith('/~') ? absolute.slice(1) : absolute;
}
