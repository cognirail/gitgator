// 用内置 fetch 以给定令牌读 canary、试写 contents。令牌只进 Authorization 头；网络错误折成 'network'，不带请求头外抛。
import { parseTokenExpiry, TOKEN_EXPIRATION_HEADER } from '../domain/token-expiry.ts';
import type { CanaryRead } from '../domain/read-token.ts';
import type { ContentsWrite, GithubContents } from '../port/github-contents.ts';

import type { FetchFunction } from './fetch-github-api.ts';

const REQUEST_TIMEOUT_MS = 20_000;
/** 试写的内容：base64("gitgator\n") */
const PROBE_CONTENT = Buffer.from('gitgator\n').toString('base64');

export class FetchGithubContents implements GithubContents {
  private readonly apiBase: string;
  private readonly token: string;
  private readonly fetchFunction: FetchFunction;
  private readonly now: () => Date;

  /** apiBase 不带结尾斜杠 */
  constructor(options: {
    readonly apiBase: string;
    readonly token: string;
    readonly fetchFunction: FetchFunction;
    readonly now: () => Date;
  }) {
    this.apiBase = options.apiBase;
    this.token = options.token;
    this.fetchFunction = options.fetchFunction;
    this.now = options.now;
  }

  private async send(
    method: 'GET' | 'PUT',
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

  async readCanary(slug: string): Promise<CanaryRead> {
    const response = await this.send('GET', `/repos/${slug}`);
    if (response === undefined) {
      return { status: 'network', isPrivate: false, expiry: { state: 'missing' } };
    }
    const expiry = parseTokenExpiry(response.headers.get(TOKEN_EXPIRATION_HEADER), this.now());
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const isPrivate =
      typeof body === 'object' && body !== null && 'private' in body && body.private === true;
    return { status: response.status, isPrivate, expiry };
  }

  async writeFile(slug: string, path: string): Promise<ContentsWrite> {
    const response = await this.send('PUT', `/repos/${slug}/contents/${path}`, {
      message: 'gitgator probe',
      content: PROBE_CONTENT,
    });
    if (response === undefined) {
      return { status: 'network', isRateLimited: false };
    }
    await response.body?.cancel();
    return {
      status: response.status,
      isRateLimited: response.headers.get('x-ratelimit-remaining') === '0',
    };
  }
}
