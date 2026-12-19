// 网关收到的仓标识 github.com/<owner>/<repo>[.git]：严格校验后给出规范化 slug（小写）与显示名（原大小写）。
import {
  GITHUB_HOST,
  isSameOwner,
  parseGithubRepository,
  type GithubRepository,
} from './github.ts';

export type TargetIssue =
  | { readonly code: 'unrecognized'; readonly raw: string }
  | { readonly code: 'ownerNotAllowed'; readonly owner: string };

export type TargetDecision =
  | { readonly ok: true; readonly repository: GithubRepository }
  | { readonly ok: false; readonly issue: TargetIssue };

const PREFIX = `${GITHUB_HOST}/`;

export function parseGatewayTarget(raw: string, owners: readonly string[]): TargetDecision {
  const repository = raw.startsWith(PREFIX)
    ? parseGithubRepository(raw.slice(PREFIX.length))
    : undefined;
  if (repository === undefined) {
    return { ok: false, issue: { code: 'unrecognized', raw } };
  }
  return owners.some((owner) => isSameOwner(owner, repository.owner))
    ? { ok: true, repository }
    : { ok: false, issue: { code: 'ownerNotAllowed', owner: repository.owner } };
}

const SLUG = /^[a-z0-9-]{1,39}\/[a-z0-9._-]{1,100}$/;

/** serve 规范化后经环境变量传给 pre-receive 的 slug：只认小写 owner/repo，仓名段不是 `.` 或 `..` */
export function isGatewaySlug(value: string): boolean {
  const [, name] = value.split('/', 2);
  return SLUG.test(value) && name !== '.' && name !== '..';
}
