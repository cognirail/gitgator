// admin 面（install 4–7、rotate、read-token、probe、update、activate、doctor、uninstall）与交互 CLI 的文案目录。
// 只给交互 CLI 用；网关与 helper 只加载 catalog.ts，不背这份。每条拒因 = 原因 + 可复制的下一条命令。
import type {
  ActivateIssue,
  AdminDone,
  AdminSource,
  CliFailure,
  CliIssue,
  EntryIssue,
  InstallMessage,
  ProbeChannelResult,
  ProbeIssue,
  ReadTokenIssue,
  RotateIssue,
  StepFiveIssue,
  StepFourIssue,
  StepSevenIssue,
  StepSixIssue,
  UpdateIssue,
} from '../domain/admin-issue.ts';
import type { AdminLine } from '../domain/admin-protocol.ts';
import type { CheckRecord } from '../domain/check-record.ts';
import type { Language } from '../domain/config.ts';
import type { DoctorFinding, DoctorFix } from '../domain/doctor-check.ts';
import type { GhReadIssue } from '../domain/gh-read.ts';
import type { ReadGateVerdict } from '../domain/read-token.ts';
import type { UninstallReportRow } from '../domain/uninstall-plan.ts';

import { ADMIN_EN } from './admin-en.ts';
import { ADMIN_ZH } from './admin-zh.ts';

export type FailedReadGate = Exclude<ReadGateVerdict, { ok: true }>;

/** 交互 CLI 日常命令里的提示、确认与结果行 */
export type CliMessage =
  | { readonly key: 'unknownCommand'; readonly name: string }
  | { readonly key: 'exporting'; readonly revision: string }
  | { readonly key: 'exportingPackage' }
  | { readonly key: 'exportingInstalled' }
  /** 只改规则时代码沿用已装版本：确认页里替代提交说明 */
  | { readonly key: 'installedCodeKept' }
  | { readonly key: 'confirmActivate' }
  | { readonly key: 'notActivated' }
  | { readonly key: 'rootTip'; readonly action: string }
  | { readonly key: 'rootRunning'; readonly action: string }
  | { readonly key: 'rootDone'; readonly action: string }
  | { readonly key: 'alreadyActive'; readonly entry: string }
  | { readonly key: 'saved'; readonly file: string; readonly entry: string }
  | { readonly key: 'inactiveEntries' }
  | { readonly key: 'askWriteToken' }
  | { readonly key: 'askWriteTokenOrKeep' }
  | { readonly key: 'askReadToken'; readonly owner: string }
  | { readonly key: 'revokeWriteTokenFirst' }
  | { readonly key: 'confirmUninstall' }
  | { readonly key: 'notUninstalled' }
  | { readonly key: 'logFiles'; readonly pushLog: string; readonly routeLog: string }
  | { readonly key: 'doctorClean'; readonly remoteCount: number | undefined }
  | { readonly key: 'runAsYourself' }
  | { readonly key: 'status.stepDone'; readonly step: number }
  | { readonly key: 'status.stepMissing'; readonly step: number }
  | { readonly key: 'status.releaseMissing' }
  | { readonly key: 'status.legacyInstall' }
  /** commit 为 undefined：旧版迁移后还没 activate 过，<state>/release 没记提交 */
  | { readonly key: 'status.release'; readonly hash: string; readonly commit: string | undefined };

/** 每种语言提供的文案；adminLine 由 selectAdminCatalog 在这之上统一分派 */
export interface AdminTexts {
  stepFourIssue(issue: StepFourIssue): string;
  stepFiveIssue(issue: StepFiveIssue): string;
  stepSixIssue(issue: StepSixIssue): string;
  stepSevenIssue(issue: StepSevenIssue): string;
  rotateIssue(issue: RotateIssue): string;
  readTokenIssue(issue: ReadTokenIssue): string;
  ghReadIssue(issue: GhReadIssue): string;
  probeIssue(issue: ProbeIssue): string;
  updateIssue(issue: UpdateIssue): string;
  activateIssue(issue: ActivateIssue): string;
  entryIssue(issue: EntryIssue): string;
  cliIssue(issue: CliIssue): string;
  /** root 入口回了 code，但这个 CLI 不认识（CLI 与已装版本不一致） */
  unknownRefusal(code: string): string;
  /** root 入口说参数不对：是 CLI 传错了 */
  rootUsage(usage: string): string;
  /** root 入口意外出错 */
  rootError(message: string): string;
  adminDone(done: AdminDone): string;
  /** CLI 命令用法错误，usage 不含 gitgator 前缀 */
  usage(usage: string): string;
  /** 只读令牌发放门 / 复核没过的原因（read-token、probe、doctor 共用） */
  readGate(owner: string, verdict: FailedReadGate): string;
  /** probe 的一路结果 */
  probeResult(result: ProbeChannelResult): string;
  /** install 第 4–7 步与 doctor 的一条逐项验证记录（不含 ✓ ⚠ ✗ 符号，耗时够长时带上） */
  checkRecord(record: CheckRecord): string;
  /** doctor 的一条发现，已含下一步 */
  doctorFinding(finding: DoctorFinding): string;
  /** doctor --fix 逐项确认时问的那一句 */
  doctorFix(fix: DoctorFix): string;
  /** uninstall 清单的一行：对象 + 动作 + 原因 */
  uninstallRow(row: UninstallReportRow): string;
  cliFailure(failure: CliFailure): string;
  installMessage(message: InstallMessage): string;
  cliMessage(message: CliMessage): string;
}

export interface AdminCatalog extends AdminTexts {
  /** root 入口（或同形的 probe / read-token 结果）的一行渲染成给人看的文字 */
  adminLine(source: AdminSource, line: AdminLine): string;
}

const ENTRY_CODES: ReadonlySet<unknown> = new Set<EntryIssue['code']>([
  'notRoot',
  'noSuchAccount',
  'notOwnName',
]);

// 入口协议只保证有 code；形状按来源信任（同一份代码产出），认不出的 code 由调用方兜底
function sourceIssue(texts: AdminTexts, source: AdminSource, issue: unknown): unknown {
  switch (source) {
    case 'install4': {
      return texts.stepFourIssue(issue as StepFourIssue);
    }
    case 'install5': {
      return texts.stepFiveIssue(issue as StepFiveIssue);
    }
    case 'install6': {
      return texts.stepSixIssue(issue as StepSixIssue);
    }
    case 'install7': {
      return texts.stepSevenIssue(issue as StepSevenIssue);
    }
    case 'rotate': {
      return texts.rotateIssue(issue as RotateIssue);
    }
    case 'activate': {
      return texts.activateIssue(issue as ActivateIssue);
    }
    case 'probe': {
      return texts.probeIssue(issue as ProbeIssue);
    }
    case 'readToken': {
      return texts.readTokenIssue(issue as ReadTokenIssue);
    }
    case 'uninstall': {
      return undefined;
    }
  }
}

function refusal(texts: AdminTexts, source: AdminSource, issue: unknown): string {
  const code =
    typeof issue === 'object' && issue !== null ? (issue as { code?: unknown }).code : undefined;
  if (ENTRY_CODES.has(code)) {
    return texts.entryIssue(issue as EntryIssue);
  }
  // 每个用例的 switch 穷尽自己的联合；运行时 code 不在其中（版本不一致）时 switch 落空返回 undefined
  const text = sourceIssue(texts, source, issue);
  return typeof text === 'string' ? text : texts.unknownRefusal(String(code));
}

function withAdminLine(texts: AdminTexts): AdminCatalog {
  return {
    ...texts,
    adminLine(source: AdminSource, line: AdminLine): string {
      switch (line.kind) {
        case 'refused': {
          return refusal(texts, source, line.issue);
        }
        case 'usage': {
          return texts.rootUsage(String(line.usage));
        }
        case 'error': {
          return texts.rootError(String(line.message));
        }
        default: {
          return texts.adminDone({ ...line, source } as unknown as AdminDone);
        }
      }
    },
  };
}

const ADMIN_CATALOGS = {
  zh: withAdminLine(ADMIN_ZH),
  en: withAdminLine(ADMIN_EN),
} as const satisfies Record<Language, AdminCatalog>;

export function selectAdminCatalog(language: Language): AdminCatalog {
  return ADMIN_CATALOGS[language];
}
