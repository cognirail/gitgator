// GitHub 侧的名字：owner、仓、owner/repo 引用。各入口（配置、分流、网关）共用这一份判据。

export const GITHUB_HOST = 'github.com';

const OWNER_PATTERN = /^[A-Za-z0-9-]{1,39}$/;
const REPOSITORY_NAME_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;
const GIT_SUFFIX = '.git';

/** owner/repo；owner 与 name 保留原大小写用于显示，slug 是小写形式，网关路径、allow、转推都用它 */
export interface GithubRepository {
  readonly owner: string;
  readonly name: string;
  readonly slug: string;
}

export function isGithubOwner(value: string): boolean {
  return OWNER_PATTERN.test(value);
}

/** 不以 . 开头：. 与 .. 会变成路径穿越，以 . 开头的仓名 GitHub 本身也不允许 */
export function isGithubRepositoryName(value: string): boolean {
  return REPOSITORY_NAME_PATTERN.test(value) && !value.startsWith('.');
}

/** 解析 owner/repo（.git 后缀只剥一次）；不合格返回 undefined */
export function parseGithubRepository(reference: string): GithubRepository | undefined {
  const [owner, rawName, ...rest] = reference.split('/');
  if (owner === undefined || rawName === undefined || rest.length > 0) {
    return undefined;
  }
  const name = rawName.endsWith(GIT_SUFFIX) ? rawName.slice(0, -GIT_SUFFIX.length) : rawName;
  return isGithubOwner(owner) && isGithubRepositoryName(name)
    ? { owner, name, slug: `${owner}/${name}`.toLowerCase() }
    : undefined;
}

export function isSameOwner(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase();
}
