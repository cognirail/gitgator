// GitLab 侧的名字与网关判据：项目路径、按项目的规则通配（<host>/<路径通配>）、tag 与自动合并的拒推判据。各入口共用这一份。
import { checkHostPattern } from './host-pattern.ts';
import { globToRegExp } from './scan/allow-list.ts';

/** 每一段：字母数字开头，后面字母数字 . _ -；不允许 . 开头（防 . 与 .. 路径穿越） */
const SEGMENT = /^\w[\w.-]{0,254}$/;
/** GitLab 子组最多 20 层，加项目本身 */
const MAX_SEGMENTS = 21;
const GIT_SUFFIX = '.git';

/** <host>/<group>/.../<project>；path 保留原大小写用于显示与转推，slug 是小写形式，缓存路径、规则匹配、allow 都用它 */
export interface GitlabProject {
  readonly host: string;
  readonly path: string;
  readonly slug: string;
}

/** host 已小写；path 是主机之后的部分，可带开头或结尾的 / 与 .git 后缀（只剥一次） */
export function parseGitlabProject(host: string, rawPath: string): GitlabProject | undefined {
  const parts = rawPath.split('/');
  const segments = parts.slice(
    parts.findIndex((part) => part !== ''),
    parts.findLastIndex((part) => part !== '') + 1,
  );
  const last = segments.at(-1);
  if (last?.endsWith(GIT_SUFFIX) === true) {
    segments[segments.length - 1] = last.slice(0, -GIT_SUFFIX.length);
  }
  const path = segments.join('/');
  if (
    !isGitlabHost(host) ||
    segments.length < 2 ||
    segments.length > MAX_SEGMENTS ||
    segments.some((segment) => !SEGMENT.test(segment))
  ) {
    return undefined;
  }
  return { host, path, slug: path.toLowerCase() };
}

/** 网关收到的目标写法 <host>/<path> → 项目；host 必须在 gitlab_hosts 里 */
export function parseGitlabTarget(
  raw: string,
  gitlabHosts: readonly string[],
): GitlabProject | undefined {
  const slash = raw.indexOf('/');
  const host = raw.slice(0, Math.max(slash, 0));
  return gitlabHosts.includes(host) ? parseGitlabProject(host, raw.slice(slash + 1)) : undefined;
}

/** gitlab_hosts 只收精确主机名（小写），不收通配，不能是 github.com */
export function isGitlabHost(host: string): boolean {
  return !host.startsWith('*.') && checkHostPattern(host) === undefined;
}

/** 规则通配 <host>/<路径通配>：host 精确，路径通配语法同 allow 清单（** 跨目录，* 与 ? 不跨 /），按小写匹配 */
export interface ProjectPattern {
  readonly host: string;
  readonly path: RegExp;
}

export function parseProjectPattern(text: string): ProjectPattern | undefined {
  const lowered = text.toLowerCase();
  const slash = lowered.indexOf('/');
  const host = lowered.slice(0, Math.max(slash, 0));
  const glob = lowered.slice(slash + 1);
  // 项目路径不带 .git、不以 / 结尾：写成 clone 地址那样的规则永远不会命中，按格式错误拒，不静默失效
  const isProjectForm = !glob.endsWith(GIT_SUFFIX) && !glob.endsWith('/');
  return isProjectForm && glob !== '' && slash > 0 && isGitlabHost(host) && !/\s/.test(glob)
    ? { host, path: globToRegExp(glob) }
    : undefined;
}

export function isProjectMatched(
  patterns: readonly ProjectPattern[],
  project: GitlabProject,
): boolean {
  return patterns.some(
    (pattern) => pattern.host === project.host && pattern.path.test(project.slug),
  );
}

const TAG_PREFIX = 'refs/tags/';
/** 打开「流水线通过后自动合并」的两个 push option：17.11 起 auto_merge 取代 merge_when_pipeline_succeeds，两个都认 */
const AUTO_MERGE_OPTIONS = new Set([
  'merge_request.merge_when_pipeline_succeeds',
  'merge_request.auto_merge',
]);

export type GitlabRuleIssue =
  | { readonly code: 'tagRefused'; readonly project: string; readonly ref: string }
  | { readonly code: 'autoMergeRefused'; readonly project: string; readonly option: string };

export interface GitlabRules {
  readonly denyTags: readonly ProjectPattern[];
  readonly allowAutoMerge: readonly ProjectPattern[];
}

/** refs：本次推送改动的 ref 名；options：客户端带来的 push options（原样，可能带 =值） */
export function checkGitlabPush(
  project: GitlabProject,
  references: readonly string[],
  options: readonly string[],
  rules: GitlabRules,
): GitlabRuleIssue | undefined {
  const display = `${project.host}/${project.path}`;
  if (isProjectMatched(rules.denyTags, project)) {
    const ref = references.find((name) => name.startsWith(TAG_PREFIX));
    if (ref !== undefined) {
      return { code: 'tagRefused', project: display, ref };
    }
  }
  if (!isProjectMatched(rules.allowAutoMerge, project)) {
    const option = options.find((text) => AUTO_MERGE_OPTIONS.has(optionName(text)));
    if (option !== undefined) {
      return { code: 'autoMergeRefused', project: display, option };
    }
  }
  return undefined;
}

/** push option 的名字部分：去掉 =值，去首尾空白，小写（GitLab 按名字认，不分大小写写法也拦） */
function optionName(text: string): string {
  const equals = text.indexOf('=');
  return (equals === -1 ? text : text.slice(0, equals)).trim().toLowerCase();
}

/** gitgator 家目录下的 GitLab 写令牌文件（gitgator 0600）：git credential-store 格式，一行一个主机 https://<用户>:<令牌>@<主机> */
export const GITLAB_CREDENTIALS = '.gitlab-credentials';

/** 网关对 GitLab 的 git 操作只用这份凭据：先清掉账号全局的 helper，再接 store，令牌不会被写进 GitHub 那份文件 */
export function gitlabCredentialConfig(credentialsFile: string): Readonly<Record<string, string>> {
  return {
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'credential.helper',
    GIT_CONFIG_VALUE_1: `store --file=${credentialsFile}`,
    // 改名 / 迁移后的旧路径会被重定向到别的项目：规则按请求路径判，不跟重定向，失败即关
    GIT_CONFIG_KEY_2: 'http.followRedirects',
    GIT_CONFIG_VALUE_2: 'false',
  };
}

/** 凭据文件里 host 那一行的令牌（credential-store 写的是百分号编码）；没有或不合格返回 undefined */
export function findGitlabToken(text: string, host: string): string | undefined {
  for (const line of text.split('\n')) {
    let url: URL;
    try {
      url = new URL(line.trim());
    } catch {
      continue;
    }
    if (url.protocol === 'https:' && url.hostname === host && url.password !== '') {
      return decodeURIComponent(url.password);
    }
  }
  return undefined;
}
