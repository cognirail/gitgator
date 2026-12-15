// 本机替身 GitHub API，不碰真 GitHub。默认只认 halo/demo（公开、不是 fork）。
// 装机测试另给：令牌 → 用户（login、scope）、已有的仓、建仓请求记录。
import { createServer, type IncomingMessage } from 'node:http';
import { text } from 'node:stream/consumers';

export interface FakeUser {
  readonly login: string;
  readonly scopes: string;
}

export interface FakeGithubOptions {
  /** 键是令牌 */
  readonly users?: ReadonlyMap<string, FakeUser>;
  /** 已存在的仓 owner/repo（小写比较） */
  readonly repositories?: Iterable<string>;
  /** 在这些 owner（小写）下建仓返回 403；测试可中途删掉，模拟修好权限 */
  readonly forbiddenOwners?: ReadonlySet<string>;
  /** 已转让的仓：键是旧 owner/repo（小写），值是 API 重定向后报出的新 full_name；测试可中途增删 */
  readonly transferred?: ReadonlyMap<string, string>;
  /** GitLab 项目：键是 <主机>/<项目路径>（小写），值是 visibility；请求 /<主机>/api/v4/projects/<编码后的路径> */
  readonly gitlabProjects?: ReadonlyMap<string, string>;
}

export interface FakeGithubApi {
  readonly base: string;
  /** 收到的建仓请求：owner/name */
  readonly created: readonly string[];
  /** 收到过的 Authorization 头 */
  readonly authorizations: readonly string[];
  /** 收到过的 PRIVATE-TOKEN 头（GitLab） */
  readonly gitlabTokens: readonly string[];
  close(): void;
}

interface Reply {
  readonly status: number;
  readonly payload: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

interface State {
  readonly users: ReadonlyMap<string, FakeUser>;
  readonly repositories: Set<string>;
  readonly created: string[];
  readonly forbiddenOwners: ReadonlySet<string>;
  readonly transferred: ReadonlyMap<string, string>;
  readonly gitlabProjects: ReadonlyMap<string, string>;
}

const TOKEN_PREFIX = 'token ';
const PUBLIC_REPOSITORY = 'halo/demo';
const NOT_FOUND: Reply = { status: 404, payload: {} };
const UNAUTHORIZED: Reply = { status: 401, payload: {} };
const FORBIDDEN: Reply = { status: 403, payload: {} };

function userOf(request: IncomingMessage, state: State): FakeUser | undefined {
  const header = request.headers.authorization ?? '';
  return header.startsWith(TOKEN_PREFIX)
    ? state.users.get(header.slice(TOKEN_PREFIX.length))
    : undefined;
}

function nameOf(body: string): string {
  const parsed: unknown = JSON.parse(body);
  return typeof parsed === 'object' && parsed !== null && 'name' in parsed
    ? String(parsed.name)
    : '';
}

function createRepository(state: State, owner: string | undefined, body: string): Reply {
  if (owner === undefined) {
    return UNAUTHORIZED;
  }
  if (state.forbiddenOwners.has(owner.toLowerCase())) {
    return FORBIDDEN;
  }
  const slug = `${owner}/${nameOf(body)}`;
  state.created.push(slug);
  state.repositories.add(slug.toLowerCase());
  return { status: 201, payload: { full_name: slug, private: true } };
}

/** GitLab 的 GET /<主机>/api/v4/projects/<编码后的路径>：只回 visibility；不是这条路由返回 undefined */
function gitlabReply(state: State, request: IncomingMessage, url: string): Reply | undefined {
  const gitlab = /^\/([^/]+)\/api\/v4\/projects\/([^/]+)$/.exec(url);
  if (gitlab === null || request.method !== 'GET') {
    return undefined;
  }
  const key = `${gitlab[1] ?? ''}/${decodeURIComponent(gitlab[2] ?? '')}`.toLowerCase();
  const visibility = state.gitlabProjects.get(key);
  return visibility === undefined ? NOT_FOUND : { status: 200, payload: { visibility } };
}

function reply(state: State, request: IncomingMessage, body: string): Reply {
  const user = userOf(request, state);
  const url = request.url ?? '';
  const gitlab = gitlabReply(state, request, url);
  if (gitlab !== undefined) {
    return gitlab;
  }
  if (url === '/user' && request.method === 'GET') {
    return user === undefined
      ? UNAUTHORIZED
      : { status: 200, payload: { login: user.login }, headers: { 'x-oauth-scopes': user.scopes } };
  }
  const repository = /^\/repos\/([^/]+\/[^/]+)$/.exec(url)?.[1];
  if (repository !== undefined && request.method === 'GET') {
    return state.repositories.has(repository.toLowerCase())
      ? {
          status: 200,
          payload: {
            full_name: state.transferred.get(repository.toLowerCase()) ?? repository,
            private: repository !== PUBLIC_REPOSITORY,
            fork: false,
          },
        }
      : NOT_FOUND;
  }
  if (user === undefined || request.method !== 'POST') {
    return request.method === 'POST' ? UNAUTHORIZED : NOT_FOUND;
  }
  if (url === '/user/repos') {
    return createRepository(state, user.login, body);
  }
  const organization = /^\/orgs\/([^/]+)\/repos$/.exec(url)?.[1];
  return organization === undefined ? NOT_FOUND : createRepository(state, organization, body);
}

export async function startFakeGithubApi(options: FakeGithubOptions = {}): Promise<FakeGithubApi> {
  const state: State = {
    users: options.users ?? new Map<string, FakeUser>(),
    repositories: new Set(
      [...(options.repositories ?? []), PUBLIC_REPOSITORY].map((slug) => slug.toLowerCase()),
    ),
    created: [],
    forbiddenOwners: options.forbiddenOwners ?? new Set<string>(),
    transferred: options.transferred ?? new Map<string, string>(),
    gitlabProjects: options.gitlabProjects ?? new Map<string, string>(),
  };
  const authorizations: string[] = [];
  const gitlabTokens: string[] = [];
  const server = createServer((request, response) => {
    void text(request).then((body) => {
      if (request.headers.authorization !== undefined) {
        authorizations.push(request.headers.authorization);
      }
      const gitlabToken = request.headers['private-token'];
      if (typeof gitlabToken === 'string') {
        gitlabTokens.push(gitlabToken);
      }
      const { status, payload, headers } = reply(state, request, body);
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address !== 'object') {
    throw new Error('fake GitHub API is not listening on a TCP port');
  }
  return {
    base: `http://127.0.0.1:${String(address.port)}`,
    created: state.created,
    authorizations,
    gitlabTokens,
    close: (): void => {
      server.close();
    },
  };
}
