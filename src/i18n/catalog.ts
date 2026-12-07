// 文案目录：每种语言实现同一份接口，按 domain 的判决类型逐个分支渲染；漏一个分支类型检查就报。
import type { ConfigIssue, Language } from '../domain/config.ts';
import type { RefuseReason } from '../domain/routing.ts';

import { EN } from './en.ts';
import { ZH } from './zh.ts';

export interface Catalog {
  configIssue(issue: ConfigIssue): string;
  refuseReason(reason: RefuseReason): string;
}

const CATALOGS = { zh: ZH, en: EN } as const satisfies Record<Language, Catalog>;

export function selectCatalog(language: Language): Catalog {
  return CATALOGS[language];
}
