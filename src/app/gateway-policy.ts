// 网关规则目录（root 所有）：keywords · allow · identity · owners。只从这里读例外，不认调用方环境变量。
import path from 'node:path';

import { LANGUAGES, type Language } from '../domain/config.ts';
import type { GatewayNotice } from '../domain/gateway-notice.ts';
import { parseAllowList, type AllowEntry } from '../domain/scan/allow-list.ts';
import { toByteText } from '../domain/scan/byte-text.ts';
import { parseKeywords, type Rule } from '../domain/scan/rules.ts';
import type { FileSystem } from '../port/file-system.ts';

export const POLICY_FILES = ['keywords', 'allow', 'identity', 'owners'] as const;
export type PolicyFile = (typeof POLICY_FILES)[number];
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

  /** 没有有效内容按部件缺失拒推：空规则会让扫描或身份核对整段失效 */
  private empty(file: PolicyFile): PolicyLoad<never> {
    return { ok: false, notice: { code: 'partMissing', part: `policy/${file}` } };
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
    const text = await this.read('owners');
    if (!text.ok) {
      return text;
    }
    const owners = text.value
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    return owners.length === 0 ? this.empty('owners') : { ok: true, value: owners };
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
