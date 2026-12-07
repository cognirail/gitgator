// git-credential-gitgator 的一次调用：只响应 get；该答时输出用户名与令牌两行，其余情况什么都不输出（git 接着问别的 helper）。
import { parseCredentialRequest, readTokenOwner } from '../domain/credential-request.ts';
import type { ReadTokenStore } from '../port/read-token-store.ts';

/** fine-grained 令牌经 HTTPS 用的固定用户名 */
const TOKEN_USERNAME = 'x-access-token';

export async function answerCredential(
  operation: string | undefined,
  input: string,
  owners: readonly string[],
  store: ReadTokenStore,
): Promise<string> {
  if (operation !== 'get') {
    return '';
  }
  const owner = readTokenOwner(parseCredentialRequest(input), owners);
  if (owner === undefined) {
    return '';
  }
  const token = await store.find(owner);
  return token === undefined
    ? ''
    : ['username=' + TOKEN_USERNAME, 'password=' + token, ''].join('\n');
}
