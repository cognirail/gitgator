// 写令牌落盘与读回（root，在网关家目录里）：先校验后落盘；暂存文件排他创建（O_CREAT|O_EXCL|O_NOFOLLOW，0600），
// 再改属主为 gitgator。上次失败留下的同名暂存文件（家目录 700，只有 gitgator 与 root 能放）先删再建。
import path from 'node:path';

import { GATEWAY_ACCOUNT } from '../domain/gateway-account.ts';
import {
  AUTH_HEADER_NEXT,
  authHeaderText,
  GIT_CREDENTIALS_NEXT,
  gitCredentialsText,
  isTokenFormat,
  judgeWriteToken,
  type WriteTokenVerdict,
} from '../domain/write-token.ts';
import type { GithubAccount } from '../port/github-account.ts';
import type { ReleaseStore } from '../port/release-store.ts';

const CREDENTIAL_MODE = 0o600;
const HEADER_PREFIX = 'Authorization: token ';

export type TokenIssue =
  | { readonly code: 'tokenFormat' }
  | { readonly code: 'tokenRejected'; readonly verdict: Exclude<WriteTokenVerdict, { ok: true }> };

/** 格式 + GET /user（200、scope 恰为 repo, workflow、login 相同）；返回值不含令牌 */
export async function verifyToken(
  token: string,
  login: string,
  accountFor: (token: string) => GithubAccount,
): Promise<TokenIssue | undefined> {
  if (!isTokenFormat(token)) {
    return { code: 'tokenFormat' };
  }
  const verdict = judgeWriteToken(await accountFor(token).getUser(), login);
  return verdict.ok ? undefined : { code: 'tokenRejected', verdict };
}

export interface CredentialPlace {
  readonly store: ReleaseStore;
  readonly home: string;
  readonly gatewayUid: number;
}

/** 写 .gh-auth-header.new 与 .git-credentials.new（不 rename），返回两个路径 */
export async function writeNextCredentials(
  place: CredentialPlace,
  login: string,
  token: string,
): Promise<readonly string[]> {
  const files: (readonly [string, string])[] = [
    [path.join(place.home, AUTH_HEADER_NEXT), authHeaderText(token)],
    [path.join(place.home, GIT_CREDENTIALS_NEXT), gitCredentialsText(login, token)],
  ];
  for (const [file, text] of files) {
    await place.store.removeTree(file);
    await place.store.createExclusive(file, text, CREDENTIAL_MODE);
    await place.store.setOwner(file, place.gatewayUid, GATEWAY_ACCOUNT.primaryGroup);
  }
  return files.map(([file]) => file);
}

/** 从正式 .gh-auth-header 取出令牌（不跟随链接）；格式不对返回 undefined */
export async function readRegisteredToken(
  store: ReleaseStore,
  headerFile: string,
): Promise<string | undefined> {
  const text = new TextDecoder().decode(await store.readRegularFile(headerFile));
  const line = text.split('\n').find((candidate) => candidate.startsWith(HEADER_PREFIX));
  const token = line?.slice(HEADER_PREFIX.length).trim();
  return token !== undefined && isTokenFormat(token) ? token : undefined;
}
