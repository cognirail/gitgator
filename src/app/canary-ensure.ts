// 每个 owner 一个私有 canary 仓：配置里有就核它在且 private 为 true，404 按原名重建（同旧版）；
// 没有就从 gitgator-canary、-2、-3… 找第一个不存在的名字建私有仓（201），建成立刻交给 save 写回配置（同旧版），
// 后面某个 owner 失败、修好重跑时不会再建一个 -2。
import type { UserConfig } from '../domain/config.ts';
import { isSameOwner, parseGithubRepository, type GithubRepository } from '../domain/github.ts';
import { canaryName } from '../domain/write-token.ts';
import type { GithubAccount } from '../port/github-account.ts';
import type { GithubApi } from '../port/github-api.ts';

const NOT_FOUND = 404;
const CREATED = 201;
/** 同名占用一般不会超过个位数；到上限就报错停下，不无限试 */
const MAX_ATTEMPTS = 20;

export type CanaryIssue =
  | { readonly code: 'canaryNotPrivate'; readonly canary: string }
  | {
      readonly code: 'canaryLookupFailed';
      readonly canary: string;
      readonly status: number | 'network';
    }
  | {
      readonly code: 'canaryCreateFailed';
      readonly canary: string;
      readonly status: number | 'network';
    }
  | { readonly code: 'canaryNamesExhausted'; readonly owner: string };

export type CanaryPlan =
  | {
      readonly ok: true;
      /** 与 owners 同序 */
      readonly canaries: readonly GithubRepository[];
      readonly created: readonly GithubRepository[];
    }
  | { readonly ok: false; readonly issue: CanaryIssue };

/** account 建仓；lookup 以已登记的写令牌查仓（要 private 字段） */
export interface CanaryApis {
  readonly account: GithubAccount;
  readonly lookup: GithubApi;
}

type Found = 'private' | 'absent' | CanaryIssue;

function repository(owner: string, name: string): GithubRepository {
  const parsed = parseGithubRepository(`${owner}/${name}`);
  if (parsed === undefined) {
    throw new Error(`invalid canary name ${owner}/${name}`);
  }
  return parsed;
}

async function find(apis: CanaryApis, slug: string): Promise<Found | 'taken'> {
  const lookup = await apis.lookup.getRepository(slug);
  if (lookup.ok) {
    return lookup.isPrivate === true ? 'private' : 'taken';
  }
  return lookup.status === NOT_FOUND
    ? 'absent'
    : { code: 'canaryLookupFailed', canary: slug, status: lookup.status };
}

async function create(
  apis: CanaryApis,
  canary: GithubRepository,
  login: string,
): Promise<CanaryIssue | undefined> {
  const status = await apis.account.createPrivateRepository(
    canary.owner,
    canary.name,
    isSameOwner(canary.owner, login),
  );
  return status === CREATED
    ? undefined
    : { code: 'canaryCreateFailed', canary: `${canary.owner}/${canary.name}`, status };
}

/** 配置里的：private 就用；404 原名重建；公开或别的状态拒绝 */
async function keepConfigured(
  apis: CanaryApis,
  canary: GithubRepository,
  login: string,
): Promise<CanaryIssue | { readonly isCreated: boolean }> {
  const slug = `${canary.owner}/${canary.name}`;
  const found = await find(apis, slug);
  if (found === 'private') {
    return { isCreated: false };
  }
  if (found === 'taken') {
    return { code: 'canaryNotPrivate', canary: slug };
  }
  return found === 'absent' ? ((await create(apis, canary, login)) ?? { isCreated: true }) : found;
}

async function createFor(
  apis: CanaryApis,
  owner: string,
  login: string,
): Promise<GithubRepository | CanaryIssue> {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const candidate = repository(owner, canaryName(attempt));
    const found = await find(apis, `${owner}/${candidate.name}`);
    if (found === 'private' || found === 'taken') {
      continue;
    }
    return found === 'absent' ? ((await create(apis, candidate, login)) ?? candidate) : found;
  }
  return { code: 'canaryNamesExhausted', owner };
}

/** save 收到配置该有的全部 canary（原有的加上刚建的）；写不进就抛 */
export async function ensureCanaries(
  apis: CanaryApis,
  config: UserConfig,
  save: (canaries: readonly GithubRepository[]) => Promise<void>,
): Promise<CanaryPlan> {
  const canaries: GithubRepository[] = [];
  const created: GithubRepository[] = [];
  const known = [...config.canaries];
  for (const owner of config.owners) {
    const configured = config.canaries.find((canary) => isSameOwner(canary.owner, owner));
    if (configured !== undefined) {
      const kept = await keepConfigured(apis, configured, config.login);
      if ('code' in kept) {
        return { ok: false, issue: kept };
      }
      canaries.push(configured);
      if (kept.isCreated) {
        created.push(configured);
      }
      continue;
    }
    const made = await createFor(apis, owner, config.login);
    if ('code' in made) {
      return { ok: false, issue: made };
    }
    known.push(made);
    await save(known);
    canaries.push(made);
    created.push(made);
  }
  return { ok: true, canaries, created };
}
