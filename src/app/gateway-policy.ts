// 网关规则目录（root 所有）：keywords · allow · identity · owners。只从这里读例外，不认调用方环境变量。
import path from 'node:path';

import { LANGUAGES, type Language } from '../domain/config.ts';
import { parseProjectPattern, type GitlabRules, type ProjectPattern } from '../domain/gitlab.ts';
import type { GatewayNotice } from '../domain/gateway-notice.ts';
import { parseAllowList, type AllowEntry } from '../domain/scan/allow-list.ts';
import { toByteText } from '../domain/scan/byte-text.ts';
import { parseKeywords, type Rule } from '../domain/scan/rules.ts';
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';

/** 网关推送入口要求必须在的规则文件 */
export const GATEWAY_POLICY_FILES = ['keywords', 'allow', 'identity', 'owners'] as const;
/** 另两份只给 remote helper 分流用（以你的账号读） */
export type PolicyFile =
  | (typeof GATEWAY_POLICY_FILES)[number]
  | 'pass_hosts'
  | 'refuse_remote_hosts'
  | 'gitlab_hosts'
  | 'deny_tags';
const LANGUAGE_FILE = 'lang';

export type PolicyLoad<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly notice: GatewayNotice };

export class GatewayPolicy {
  private readonly directory: string;
  private readonly fileSystem: FileSystem;

  constructor(directory: string, fileSystem: FileSystem) {
    this.directory = directory;
    this.fileSystem = fileSystem;
  }

  private async read(file: PolicyFile): Promise<PolicyLoad<string>> {
    const bytes = await this.readBytes(file);
    return bytes.ok ? { ok: true, value: new TextDecoder().decode(bytes.value) } : bytes;
  }

  /** 读不到（不存在或无权限）一律按规则不可用拒推，不当成空规则 */
  private async readBytes(file: PolicyFile): Promise<PolicyLoad<Uint8Array>> {
    try {
      return { ok: true, value: await this.fileSystem.readBytes(this.pathOf(file)) };
    } catch {
      return { ok: false, notice: { code: 'policyUnreadable', file: this.pathOf(file) } };
    }
  }

  /** 一行一项，去首尾空白，跳过空行 */
  private async readList(file: PolicyFile): Promise<PolicyLoad<readonly string[]>> {
    const text = await this.read(file);
    if (!text.ok) {
      return text;
    }
    const items = text.value
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    return { ok: true, value: items };
  }

  /** 没有有效内容按部件缺失拒推：空规则会让扫描或身份核对整段失效 */
  private empty(file: PolicyFile): PolicyLoad<never> {
    return { ok: false, notice: { code: 'partMissing', part: `policy/${file}` } };
  }

  private async loadProjectPatterns(
    file: 'deny_tags',
  ): Promise<PolicyLoad<readonly ProjectPattern[]>> {
    const items = await this.readList(file);
    if (!items.ok) {
      return items;
    }
    const patterns = items.value.map((item) => parseProjectPattern(item));
    return patterns.every((pattern) => pattern !== undefined)
      ? { ok: true, value: patterns }
      : { ok: false, notice: { code: 'policyUnreadable', file: this.pathOf(file) } };
  }

  pathOf(file: PolicyFile): string {
    return path.join(this.directory, file);
  }

  /** policy/lang 可缺：缺或不认识按 zh */
  async loadLanguage(): Promise<Language> {
    try {
      const text = await this.fileSystem.readText(path.join(this.directory, LANGUAGE_FILE));
      const wanted = text.trim();
      return LANGUAGES.find((language) => language === wanted) ?? 'zh';
    } catch {
      return 'zh';
    }
  }

  /** identity 文件第一行 */
  async loadIdentity(): Promise<PolicyLoad<string>> {
    const text = await this.read('identity');
    if (!text.ok) {
      return text;
    }
    const identity = text.value.split('\n', 1)[0] ?? '';
    return identity.trim() === '' ? this.empty('identity') : { ok: true, value: identity };
  }

  async loadOwners(): Promise<PolicyLoad<readonly string[]>> {
    const owners = await this.readList('owners');
    if (!owners.ok) {
      return owners;
    }
    return owners.value.length === 0 ? this.empty('owners') : owners;
  }

  /** 可以为空：空 = 不放行任何 GitHub 以外的主机 */
  loadPassHosts(): Promise<PolicyLoad<readonly string[]>> {
    return this.readList('pass_hosts');
  }

  /** 可以为空：空 = 不因同仓的其他 remote 拒推 */
  loadRefuseRemoteHosts(): Promise<PolicyLoad<readonly string[]>> {
    return this.readList('refuse_remote_hosts');
  }

  /**
   * 可以为空：空 = 没有经网关的 GitLab 主机。文件不在也按空：升级时规则由已装的旧版渲染，还没有这一份，
   * 这时 GitLab 主机照旧走 pass_hosts，与升级前相同；其他读不到（无权限等）仍按规则不可用拒推
   */
  async loadGitlabHosts(): Promise<PolicyLoad<readonly string[]>> {
    try {
      await this.fileSystem.readBytes(this.pathOf('gitlab_hosts'));
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        return { ok: true, value: [] };
      }
    }
    return this.readList('gitlab_hosts');
  }

  /** 可以为空；任何一行不是合格的项目通配，按规则不可用拒推 */
  async loadGitlabRules(): Promise<PolicyLoad<GitlabRules>> {
    const denyTags = await this.loadProjectPatterns('deny_tags');
    return denyTags.ok ? { ok: true, value: { denyTags: denyTags.value } } : denyTags;
  }

  async loadKeywordRules(): Promise<PolicyLoad<readonly Rule[]>> {
    const bytes = await this.readBytes('keywords');
    if (!bytes.ok) {
      return bytes;
    }
    const parsed = parseKeywords(toByteText(bytes.value));
    if (!parsed.ok) {
      return { ok: false, notice: { code: 'keywordEmpty', line: parsed.emptyWordLine } };
    }
    return parsed.rules.length === 0 ? this.empty('keywords') : { ok: true, value: parsed.rules };
  }

  async loadAllowEntries(repositoryId: string): Promise<PolicyLoad<readonly AllowEntry[]>> {
    const bytes = await this.readBytes('allow');
    if (!bytes.ok) {
      return bytes;
    }
    const parsed = parseAllowList(toByteText(bytes.value), repositoryId);
    return parsed.ok
      ? { ok: true, value: parsed.entries }
      : { ok: false, notice: { code: 'allowColumns', line: parsed.badLine } };
  }
}
