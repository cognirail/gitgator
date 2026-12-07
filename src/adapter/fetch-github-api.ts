// 用 node 内置 fetch 调 GitHub REST API。令牌放在认证头文件里（一行一个「名: 值」），只进请求头，不进 argv 与日志。
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';
import type { GithubApi, RepositoryLookup, UserLookup } from '../port/github-api.ts';

export type FetchFunction = (input: string, init: RequestInit) => Promise<Response>;

/** 与旧版可见性探测一致：单次 8 秒；推送时最多试 4 次，API 不通最坏约 39 秒 */
const REQUEST_TIMEOUT_MS = 8000;

export class FetchGithubApi implements GithubApi {
  private readonly apiBase: string;
  private readonly authHeaderFile: string | undefined;
  private readonly fileSystem: FileSystem;
  private readonly fetchFunction: FetchFunction;

  /** apiBase 不带结尾斜杠；authHeaderFile 为 undefined 即匿名，文件不存在也按匿名 */
  constructor(
    apiBase: string,
    authHeaderFile: string | undefined,
    fileSystem: FileSystem,
    fetchFunction: FetchFunction,
  ) {
    this.apiBase = apiBase;
    this.authHeaderFile = authHeaderFile;
    this.fileSystem = fileSystem;
    this.fetchFunction = fetchFunction;
  }

  private async request(
    path: string,
  ): Promise<
    | { readonly ok: true; readonly body: unknown; readonly scopes: string | undefined }
    | { readonly ok: false; readonly status: number | 'network' }
  > {
    const headers = { Accept: 'application/vnd.github+json', ...(await this.readAuthHeaders()) };
    let response: Response;
    try {
      response = await this.fetchFunction(`${this.apiBase}${path}`, {
        headers,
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
    return { ok: true, body, scopes: response.headers.get('x-oauth-scopes') ?? undefined };
  }

  private async readAuthHeaders(): Promise<Record<string, string>> {
    if (this.authHeaderFile === undefined) {
      return {};
    }
    let text: string;
    try {
      text = await this.fileSystem.readText(this.authHeaderFile);
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        return {};
      }
      throw new Error(`cannot read GitHub auth header file ${this.authHeaderFile}`, {
        cause: error,
      });
    }
    return parseHeaderLines(text);
  }

  async getRepository(slug: string): Promise<RepositoryLookup> {
    const response = await this.request(`/repos/${slug}`);
    if (!response.ok) {
      return response;
    }
    const body = response.body;
    const isPrivate =
      isRecord(body) && typeof body.private === 'boolean' ? body.private : undefined;
    const parent = isRecord(body) && body.fork === true ? readFullName(body.parent) : undefined;
    const fullName = isRecord(body) ? readFullName(body) : undefined;
    return { ok: true, isPrivate, parent, fullName };
  }

  async getUser(): Promise<UserLookup> {
    const response = await this.request('/user');
    return response.ok ? { ok: true, scopes: response.scopes } : response;
  }
}

/** curl -H @文件 的格式：一行一个「名: 值」，空行与没有冒号的行跳过 */
export function parseHeaderLines(text: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0) {
      headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
    }
  }
  return headers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readFullName(parent: unknown): string | undefined {
  return isRecord(parent) && typeof parent.full_name === 'string' ? parent.full_name : undefined;
}
