// install 一键的第 1–3 步（以你的账号，旧版 init_config）：语言、config、关键字表、放行主机。每步做完的不再问（中断后重跑从断点续）。
// config 候选先在内存里用运行时同一判据（parseConfig）校验，过了才整份写（0600）；提示文案经 say 渲染。
import type { CliIssue, InstallMessage } from '../domain/admin-issue.ts';
import {
  parseConfig,
  type ConfigIssue,
  type Language,
  type UserConfig,
  withSourceLine,
} from '../domain/config.ts';
import { GITHUB_HOST, isGithubOwner, isSameOwner } from '../domain/github.ts';
import { checkHostPattern, isHostMatch } from '../domain/host-pattern.ts';
import { checkKeywords } from '../domain/release.ts';
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';
import type { Desktop } from '../port/desktop.ts';
import type { LocalFiles } from '../port/local-files.ts';
import type { Prompter } from '../port/prompter.ts';

import type { PushTarget, PushTargetScan } from './push-targets.ts';

const CONFIG_MODE = 0o600;
const PREVIEW_REPOSITORIES = 3;

export interface InitConfigPaths {
  readonly directory: string;
  readonly config: string;
  readonly keywords: string;
  readonly allow: string;
  readonly exampleKeywords: string;
  readonly exampleAllow: string;
}

export interface InitConfigDependencies {
  readonly prompter: Prompter;
  readonly desktop: Desktop;
  readonly files: LocalFiles;
  readonly fileSystem: FileSystem;
  readonly paths: InitConfigPaths;
  readonly pushTargets: () => Promise<PushTargetScan>;
  /** GitHub 匿名 API：login 是不是 org 的公开成员（204）；查不到按否 */
  readonly isPublicMember: (org: string, login: string) => Promise<boolean>;
  /** GitHub 匿名 API：login 的数字 id；查不到返回 undefined，默认身份退化为不带 id 的 noreply */
  readonly userId: (login: string) => Promise<number | undefined>;
  /** 解析出的源码 checkout 真实路径：写进 config 的 source，之后从已装版本跑也找得到 */
  readonly source: string;
  /** 渲染问答的提示与校验结果 */
  readonly say: (message: InstallMessage) => string;
}

export type InitConfigOutcome =
  | { readonly kind: 'done'; readonly config: UserConfig }
  | { readonly kind: 'stopped'; readonly issues: readonly ConfigIssue[] };

const KEY_LINE = (key: string): RegExp => new RegExp(String.raw`^[ \t]*${key}[ \t]*=`, 'm');
const byText = (left: string, right: string): number => left.localeCompare(right);

function words(text: string): string[] {
  return text.split(/\s+/).filter((word) => word !== '');
}

function withTrailingNewline(text: string): string {
  return text === '' || text.endsWith('\n') ? text : `${text}\n`;
}

function isSameBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

export function defaultIdentity(login: string, id: number | undefined): string {
  const prefix = id === undefined ? '' : `${String(id)}+`;
  return `${login} <${prefix}${login}@users.noreply.github.com>`;
}

/** 本地仓 GitHub remote 里出现过、且 login 是其公开成员的 owner（旧版 local_orgs） */
export async function recommendOwners(
  login: string,
  targets: readonly PushTarget[],
  checkMembership: InitConfigDependencies['isPublicMember'],
): Promise<readonly string[]> {
  const candidates = new Map<string, string>();
  for (const target of targets) {
    const [owner = ''] = target.path.split('/', 1);
    if (target.host === GITHUB_HOST && isGithubOwner(owner) && !isSameOwner(owner, login)) {
      candidates.set(owner.toLowerCase(), candidates.get(owner.toLowerCase()) ?? owner);
    }
  }
  const recommended: string[] = [];
  for (const owner of candidates.values()) {
    if (await checkMembership(owner, login)) {
      recommended.push(owner);
    }
  }
  return recommended;
}

export class InitConfig {
  private readonly dependencies: InitConfigDependencies;
  private scan: PushTargetScan | undefined;

  constructor(dependencies: InitConfigDependencies) {
    this.dependencies = dependencies;
  }

  private async targets(): Promise<readonly PushTarget[]> {
    if (this.scan === undefined) {
      this.scan = await this.dependencies.pushTargets();
      const { prompter, say } = this.dependencies;
      for (const detail of this.scan.errors) {
        prompter.note('warn', say({ key: 'init.scanError', detail }));
      }
    }
    return this.scan.targets;
  }

  private async readConfigText(): Promise<string | undefined> {
    try {
      return await this.dependencies.fileSystem.readText(this.dependencies.paths.config);
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        return undefined;
      }
      throw error;
    }
  }

  private async askLanguage(): Promise<Language> {
    const { prompter, say } = this.dependencies;
    const language = await prompter.select<Language>(say({ key: 'init.lang' }), [
      { value: 'zh', label: '1 中文' },
      { value: 'en', label: '2 English' },
    ]);
    return language ?? 'zh';
  }

  private async askLogin(): Promise<string> {
    const { prompter, say } = this.dependencies;
    for (;;) {
      const answer = await prompter.text(say({ key: 'init.login' }));
      const login = answer?.trim() ?? '';
      if (isGithubOwner(login)) {
        return login;
      }
      prompter.note('warn', say({ key: 'init.loginInvalid', value: login }));
    }
  }

  private async askOwners(login: string): Promise<string> {
    const { prompter, isPublicMember, say } = this.dependencies;
    const recommended = await recommendOwners(login, await this.targets(), isPublicMember);
    const initial = [login, ...recommended].join(' ');
    for (;;) {
      const owners = words(
        (await prompter.text(say({ key: 'init.owners' }), { initial })) ?? initial,
      );
      if (owners.length === 0 || owners.some((owner) => !isGithubOwner(owner))) {
        prompter.note('warn', say({ key: 'init.ownersInvalid', value: owners.join(' ') }));
      } else if (owners.some((owner) => isSameOwner(owner, login))) {
        return owners.join(' ');
      } else {
        prompter.note('warn', say({ key: 'init.ownersMissingLogin', login }));
      }
    }
  }

  /** 旧版 init_ask_config：login → owners（推荐公开所在组织）→ identity（默认 noreply）；候选整份校验过才写 */
  private async askConfig(language: Language): Promise<void> {
    const { prompter, files, fileSystem, paths, userId, say } = this.dependencies;
    const login = await this.askLogin();
    const owners = await this.askOwners(login);
    const initial = defaultIdentity(login, await userId(login));
    for (;;) {
      const answer = await prompter.text(say({ key: 'init.identity' }), { initial });
      const identity = answer?.trim() ?? initial;
      const text = `lang = ${language}\nlogin = ${login}\nowners = ${owners}\nidentity = ${identity}\n`;
      const parsed = parseConfig(text);
      if (parsed.ok) {
        await fileSystem.makeDirectory(paths.directory);
        await files.writeText(paths.config, text, CONFIG_MODE);
        prompter.note('success', say({ key: 'init.configWritten', file: paths.config }));
        return;
      }
      prompter.note('warn', say({ key: 'init.configInvalid', issues: parsed.issues }));
    }
  }

  private async appendLine(text: string, line: string): Promise<void> {
    const { files, paths } = this.dependencies;
    await files.writeText(paths.config, `${withTrailingNewline(text)}${line}\n`, CONFIG_MODE);
  }

  /** 旧版 init_keywords：新拷的示例、或仍和示例一样就打开编辑器；不合格（含没有有效行）就回去改 */
  private async ensureKeywords(): Promise<void> {
    const { prompter, desktop, files, fileSystem, paths, say } = this.dependencies;
    const isNew = !(await files.exists(paths.keywords));
    if (isNew && !(await files.copyOnce(paths.exampleKeywords, paths.keywords, CONFIG_MODE))) {
      throw new Error(`missing example ${paths.exampleKeywords}`);
    }
    const example = await fileSystem.readBytes(paths.exampleKeywords);
    const current = await fileSystem.readBytes(paths.keywords);
    let isEditing = isNew || isSameBytes(current, example);
    for (;;) {
      if (isEditing) {
        prompter.note('info', say({ key: 'init.keywordsEdit', file: paths.keywords }));
        await desktop.editFile(paths.keywords);
      }
      const content = await fileSystem.readBytes(paths.keywords);
      const issue = checkKeywords(content);
      if (issue !== undefined) {
        prompter.note('warn', say({ key: 'init.keywordsInvalid', issue }));
        isEditing = true;
        continue;
      }
      if (!isEditing || !isSameBytes(content, example)) {
        return;
      }
      const choice = await prompter.select(say({ key: 'init.keywordsStillExample' }), [
        { value: 'edit', label: 'e' },
        { value: 'continue', label: 'c' },
      ]);
      if (choice === 'continue') {
        return;
      }
    }
  }

  /** 旧版 init_pass_hosts：非 GitHub 推送目的地多选 + 手填（同一判据校验），列出会被拒推的仓，确认后写 */
  private async askPassHosts(): Promise<string> {
    const { prompter, say } = this.dependencies;
    const all = await this.targets();
    const targets = all.filter((target) => target.host !== GITHUB_HOST);
    const hosts = [...new Set(targets.map((target) => target.host))].toSorted(byText);
    for (;;) {
      const choices = hosts.map((host) => {
        const repositories = [
          ...new Set(targets.filter((t) => t.host === host).map((t) => t.repository)),
        ];
        const preview = repositories
          .slice(0, PREVIEW_REPOSITORIES)
          .map((repository) => repository.slice(repository.lastIndexOf('/') + 1));
        return {
          value: host,
          label: host,
          hint: `${String(repositories.length)}: ${preview.join(', ')}`,
        };
      });
      const picked =
        hosts.length > 0
          ? ((await prompter.multiselect(say({ key: 'init.passHosts' }), choices, [])) ?? [])
          : [];
      const extra = await this.askExtraHosts();
      const pass = [...new Set([...picked, ...extra])];
      const refused = targets
        .filter((target) => pass.every((pattern) => !isHostMatch(pattern, target.host)))
        .map(({ repository, host }) => ({ repository, host }))
        .filter(
          (target, index, all) =>
            all.findIndex((t) => t.repository === target.repository && t.host === target.host) ===
            index,
        )
        .toSorted((left, right) =>
          byText(`${left.repository}\n${left.host}`, `${right.repository}\n${right.host}`),
        );
      prompter.note('info', say({ key: 'init.passHostsChosen', hosts: pass }));
      for (const { repository, host } of refused) {
        prompter.note('warn', say({ key: 'init.passHostsRefused', repository, host }));
      }
      if (await prompter.confirm(say({ key: 'init.passHostsConfirm' }), true)) {
        return pass.join(' ');
      }
    }
  }

  private async askExtraHosts(): Promise<readonly string[]> {
    const { prompter, say } = this.dependencies;
    for (;;) {
      const answer = await prompter.text(say({ key: 'init.passHostsExtra' }));
      const extra = words((answer ?? '').toLowerCase());
      let isValid = true;
      for (const pattern of extra) {
        const issue = checkHostPattern(pattern);
        if (issue !== undefined) {
          isValid = false;
          prompter.note('warn', say({ key: 'init.passHostInvalid', pattern, issue }));
        }
      }
      if (isValid) {
        return extra;
      }
    }
  }

  /** source 与解析出的 checkout 不同（含没有）就改成它；同值不写 */
  private async recordSource(): Promise<void> {
    const { files, paths, source } = this.dependencies;
    const next = withSourceLine((await this.readConfigText()) ?? '', source);
    if (next !== undefined) {
      await files.writeText(paths.config, next, CONFIG_MODE);
    }
  }

  async run(): Promise<InitConfigOutcome> {
    const { files, paths } = this.dependencies;
    const existing = await this.readConfigText();
    if (existing === undefined) {
      await this.askConfig(await this.askLanguage());
    } else if (!KEY_LINE('lang').test(existing)) {
      await this.appendLine(existing, `lang = ${await this.askLanguage()}`);
    }
    if (!(await files.copyOnce(paths.exampleAllow, paths.allow, CONFIG_MODE))) {
      throw new Error(`missing example ${paths.exampleAllow}`);
    }
    await this.ensureKeywords();
    const text = (await this.readConfigText()) ?? '';
    if (!KEY_LINE('pass_hosts').test(text)) {
      const pass = await this.askPassHosts();
      await this.appendLine(text, `pass_hosts = ${pass}`.trimEnd());
    }
    await this.recordSource();
    const parsed = parseConfig((await this.readConfigText()) ?? '');
    return parsed.ok
      ? { kind: 'done', config: parsed.config }
      : { kind: 'stopped', issues: parsed.issues };
  }
}

/** --dry-run 不问不写（旧版）：缺哪步就停下说明，让你先不带 --dry-run 跑完问答 */
export async function checkInitDone(
  fileSystem: FileSystem,
  paths: InitConfigPaths,
): Promise<CliIssue | undefined> {
  const read = async (path: string): Promise<Uint8Array | undefined> => {
    try {
      return await fileSystem.readBytes(path);
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        return undefined;
      }
      throw error;
    }
  };
  const config = await read(paths.config);
  if (config === undefined) {
    return { code: 'dryRunNeedsInit', missing: 'config', file: paths.config };
  }
  const keywords = await read(paths.keywords);
  const example = await read(paths.exampleKeywords);
  if (
    keywords === undefined ||
    checkKeywords(keywords) !== undefined ||
    (example !== undefined && isSameBytes(keywords, example))
  ) {
    return { code: 'dryRunNeedsInit', missing: 'keywords', file: paths.keywords };
  }
  const text = new TextDecoder().decode(config);
  if (!KEY_LINE('pass_hosts').test(text)) {
    return { code: 'dryRunNeedsInit', missing: 'passHosts', file: paths.config };
  }
  const parsed = parseConfig(text);
  return parsed.ok ? undefined : { code: 'configInvalid', issues: parsed.issues };
}
