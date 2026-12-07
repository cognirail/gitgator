// 用内置 fetch 以写令牌身份调 GitHub REST API。令牌只进请求头；报错信息里不带请求头。
import type { GithubAccount, UserProbe } from '../port/github-account.ts';

import type { FetchFunction } from './fetch-github-api.ts';

const REQUEST_TIMEOUT_MS = 20_000;

export class FetchGithubAccount implements GithubAccount {
  private readonly apiBase: string;
  private readonly token: string;
  private readonly fetchFunction: FetchFunction;

  /** apiBase 不带结尾斜杠 */
  constructor(apiBase: string, token: string, fetchFunction: FetchFunction) {
    this.apiBase = apiBase;
    this.token = token;
    this.fetchFunction = fetchFunction;
  }

  private async send(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<Response | undefined> {
    try {
      return await this.fetchFunction(`${this.apiBase}${path}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `token ${this.token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return undefined;
    }
  }

  async getUser(): Promise<UserProbe> {
    const response = await this.send('GET', '/user');
    if (response === undefined) {
      return { status: 'network' };
    }
    if (response.status !== 200) {
      return { status: response.status };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const login =
      typeof body === 'object' && body !== null && 'login' in body && typeof body.login === 'string'
        ? body.login
        : undefined;
    return { status: 200, scopes: response.headers.get('x-oauth-scopes') ?? undefined, login };
  }

  async repositoryStatus(slug: string): Promise<number | 'network'> {
    const response = await this.send('GET', `/repos/${slug}`);
    return response?.status ?? 'network';
  }

  async createPrivateRepository(
    owner: string,
    name: string,
    isOwnAccount: boolean,
  ): Promise<number | 'network'> {
    const path = isOwnAccount ? '/user/repos' : `/orgs/${owner}/repos`;
    const response = await this.send('POST', path, { name, private: true });
    return response?.status ?? 'network';
  }
}
