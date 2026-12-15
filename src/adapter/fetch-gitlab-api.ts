// 用 node 内置 fetch 问 GitLab 项目的可见性与令牌自身。令牌从网关凭据文件里按主机取，只进请求头（PRIVATE-TOKEN），不进 argv 与日志；不跟重定向，带令牌的头不会被转到别处。
import { findGitlabToken } from '../domain/gitlab.ts';
import type { FileSystem } from '../port/file-system.ts';
import type { GithubApi, RepositoryLookup } from '../port/github-api.ts';
import type { GitlabTokenSelf } from '../port/gitlab-api.ts';

import type { FetchFunction } from './fetch-github-api.ts';

const REQUEST_TIMEOUT_MS = 8000;

/** 只实现可见性探测要的 getRepository：public 算公开，internal 与 private 算私有，其余按未知 */
export class FetchGitlabApi implements Pick<GithubApi, 'getRepository'> {
  private readonly apiBase: string;
  private readonly host: string;
  private readonly credentialsFile: string;
  private readonly fileSystem: FileSystem;
  private readonly fetchFunction: FetchFunction;

  /** apiBase 带结尾斜杠，后接 <主机>/api/v4 */
  constructor(
    options: { readonly apiBase: string; readonly host: string; readonly credentialsFile: string },
    fileSystem: FileSystem,
    fetchFunction: FetchFunction,
  ) {
    this.apiBase = options.apiBase;
    this.host = options.host;
    this.credentialsFile = options.credentialsFile;
    this.fileSystem = fileSystem;
    this.fetchFunction = fetchFunction;
  }

  private async token(): Promise<string | undefined> {
    try {
      return findGitlabToken(await this.fileSystem.readText(this.credentialsFile), this.host);
    } catch {
      return undefined;
    }
  }

  /** 网关自检：令牌是否有效、是否停用、有哪些 scope */
  async getTokenSelf(): Promise<GitlabTokenSelf> {
    const token = await this.token();
    if (token === undefined) {
      return { kind: 'missing' };
    }
    try {
      const response = await this.fetchFunction(
        `${this.apiBase}${this.host}/api/v4/personal_access_tokens/self`,
        {
          headers: { 'PRIVATE-TOKEN': token },
          redirect: 'error',
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
      const body: unknown = response.status === 200 ? await response.json() : undefined;
      if (typeof body !== 'object' || body === null) {
        return { kind: 'rejected' };
      }
      const scopes = 'scopes' in body && Array.isArray(body.scopes) ? body.scopes : [];
      return {
        kind: 'found',
        isActive: 'active' in body && body.active === true,
        scopes: scopes.filter((scope): scope is string => typeof scope === 'string'),
      };
    } catch {
      return { kind: 'rejected' };
    }
  }

  /** slug 是项目路径 */
  async getRepository(slug: string): Promise<RepositoryLookup> {
    const token = await this.token();
    const url = `${this.apiBase}${this.host}/api/v4/projects/${encodeURIComponent(slug)}`;
    let response: Response;
    try {
      response = await this.fetchFunction(url, {
        headers: token === undefined ? {} : { 'PRIVATE-TOKEN': token },
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { ok: false, status: 'network' };
    }
    if (response.status !== 200) {
      return { ok: false, status: response.status };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    const visibility =
      typeof body === 'object' && body !== null && 'visibility' in body
        ? body.visibility
        : undefined;
    return {
      ok: true,
      isPrivate: isPrivateVisibility(visibility),
      parent: undefined,
      fullName: undefined,
    };
  }
}

function isPrivateVisibility(visibility: unknown): boolean | undefined {
  if (visibility === 'public') {
    return false;
  }
  return visibility === 'internal' || visibility === 'private' ? true : undefined;
}
