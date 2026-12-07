// git credential 协议的一次请求：只答 https://github.com 上、带仓路径（要 credential.useHttpPath）、owner 在名单里的那一种。
import { GITHUB_HOST, isSameOwner } from './github.ts';

export interface CredentialRequest {
  readonly protocol: string;
  readonly host: string;
  readonly path: string;
}

/** 一行一个 key=value，遇到空行结束；不认识的键忽略 */
export function parseCredentialRequest(text: string): CredentialRequest {
  const fields = new Map<string, string>();
  for (const line of text.split('\n')) {
    if (line === '') {
      break;
    }
    const equals = line.indexOf('=');
    if (equals > 0) {
      fields.set(line.slice(0, equals), line.slice(equals + 1));
    }
  }
  return {
    protocol: fields.get('protocol') ?? '',
    host: fields.get('host') ?? '',
    path: fields.get('path') ?? '',
  };
}

/** 该给哪个 owner 的只读令牌：返回名单里的原写法；不该答就 undefined */
export function readTokenOwner(
  request: CredentialRequest,
  owners: readonly string[],
): string | undefined {
  const slash = request.path.indexOf('/');
  if (request.protocol !== 'https' || request.host.toLowerCase() !== GITHUB_HOST || slash <= 0) {
    return undefined;
  }
  const owner = request.path.slice(0, slash);
  return owners.find((listed) => isSameOwner(listed, owner));
}
