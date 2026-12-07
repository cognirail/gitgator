// 文案目录：每种语言实现同一份接口，按 domain 的判决类型逐个分支渲染；漏一个分支类型检查就报。
import type { ConfigIssue, Language } from '../domain/config.ts';
import type { GatewayCheckReport } from '../domain/gateway-check-report.ts';
import type { GatewayNotice } from '../domain/gateway-notice.ts';
import type { RefuseReason } from '../domain/routing.ts';
import type { ChainIssue } from '../domain/trust-chain.ts';

import { EN } from './en.ts';
import { ZH } from './zh.ts';

export interface Catalog {
  configIssue(issue: ConfigIssue): string;
  refuseReason(reason: RefuseReason): string;
  gatewayNotice(notice: GatewayNotice): string;
  /** 拒推时给推送者的整段（前后空行、带「拒绝」前缀） */
  refusal(notice: GatewayNotice): string;
  /** 不拦推送的提示，一行 */
  warning(notice: GatewayNotice): string;
  chainIssue(issue: ChainIssue): string;
  gatewayCheck(report: GatewayCheckReport): readonly string[];
}

const CATALOGS = { zh: ZH, en: EN } as const satisfies Record<Language, Catalog>;

export function selectCatalog(language: Language): Catalog {
  return CATALOGS[language];
}
