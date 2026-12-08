// admin 用例（install 4–7、rotate、read-token、probe、update、activate）的拒因：app 产出判决，i18n 渲染成文案。
// 放在 domain，i18n 层才能按联合类型穷尽渲染（i18n 只许依赖 domain）。
import type { ConfigIssue } from './config.ts';
import type { HostPatternIssue } from './host-pattern.ts';
import type { ProbeOutcome } from './read-route.ts';
import type { ReadGateVerdict } from './read-token.ts';
import type { PolicyInputIssue } from './release.ts';
import type { UninstallReportRow } from './uninstall-plan.ts';
import type { WriteTokenVerdict } from './write-token.ts';

export type StepFourIssue =
  | { readonly code: 'badInvoker'; readonly user: string }
  | { readonly code: 'entryMissing'; readonly entry: string }
  | { readonly code: 'foreignAccount' }
  | { readonly code: 'homeExists'; readonly home: string }
  | { readonly code: 'noFreeUniqueId' }
  | { readonly code: 'attributeMismatch'; readonly key: string }
  | { readonly code: 'homeUnexpected'; readonly home: string }
  | { readonly code: 'foreignSudoers'; readonly file: string }
  | { readonly code: 'sudoersInvalid'; readonly detail: string }
  | { readonly code: 'credentialHelperFailed'; readonly detail: string };

export type TokenIssue =
  | { readonly code: 'tokenFormat' }
  | { readonly code: 'tokenRejected'; readonly verdict: Exclude<WriteTokenVerdict, { ok: true }> };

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

export type GateIssue =
  | { readonly code: 'gateSecretPassed'; readonly canary: string }
  | { readonly code: 'gateSecretNotScanned'; readonly canary: string; readonly output: string }
  | { readonly code: 'gateWorkflowFailed'; readonly canary: string; readonly output: string };

export type StepFiveIssue =
  | TokenIssue
  | CanaryIssue
  | GateIssue
  | { readonly code: 'stageFourMissing' }
  | { readonly code: 'configUnreadable'; readonly file: string }
  | { readonly code: 'configInvalid'; readonly file: string }
  | { readonly code: 'homeUnexpected'; readonly home: string }
  | { readonly code: 'tokenRequired' }
  | { readonly code: 'headerUnreadable' }
  | { readonly code: 'configWriteFailed'; readonly file: string }
  | { readonly code: 'canaryPushFailed'; readonly canary: string; readonly output: string };

export type StepSixIssue =
  | { readonly code: 'stageFiveMissing' }
  | { readonly code: 'probeAllowMissing'; readonly marker: string }
  | { readonly code: 'readRouteOff' }
  | { readonly code: 'canaryMissing'; readonly owner: string }
  | { readonly code: 'canaryPushFailed'; readonly canary: string; readonly detail: string };

export type NewCloneGateStep = 'clone' | 'push' | 'secretAccepted' | 'scanMarkMissing';

export type StepSevenIssue =
  | { readonly code: 'stageSixMissing' }
  | { readonly code: 'probeDenyMissing' }
  | { readonly code: 'configUnreadable' }
  | { readonly code: 'loginCanaryMissing' }
  | { readonly code: 'foreignHelperLink'; readonly path: string }
  | { readonly code: 'backupFailed'; readonly detail: string }
  | { readonly code: 'routeNotOn' }
  | { readonly code: 'gateFailed'; readonly step: NewCloneGateStep; readonly detail: string };

export type SwitchStep = 'pendingDirectory' | 'retireHeader' | 'credentials' | 'header';

export type RotateIssue =
  | TokenIssue
  | { readonly code: 'configUnreadable'; readonly file: string }
  | { readonly code: 'configInvalid'; readonly file: string }
  | { readonly code: 'noCanaryState' }
  | { readonly code: 'homeUnexpected'; readonly home: string }
  | { readonly code: 'canaryNotOwnPrivate'; readonly canary: string }
  | { readonly code: 'directPushFailed'; readonly canary: string; readonly output: string }
  | { readonly code: 'switchFailed'; readonly step: SwitchStep };

export type ReadTokenIssue =
  | { readonly code: 'stageFiveMissing' }
  | { readonly code: 'readRouteFailed' }
  | { readonly code: 'tokenNotGiven'; readonly owner: string }
  | { readonly code: 'badTokenFormat'; readonly owner: string }
  | {
      readonly code: 'readGateFailed';
      readonly owner: string;
      readonly verdict: Exclude<ReadGateVerdict, { ok: true }>;
    }
  | { readonly code: 'keychainWriteFailed'; readonly owner: string }
  | { readonly code: 'keychainMismatch'; readonly owner: string };

/** probe 的一路结果：某 owner 在 ssh / https / api 上的判定 */
export interface ProbeChannelResult {
  readonly owner: string;
  readonly channel: 'ssh' | 'https' | 'api';
  readonly outcome: ProbeOutcome | 'ratelimit';
}

export type ProbeIssue =
  | { readonly code: 'canaryMissing'; readonly owner: string }
  | { readonly code: 'probeFailed'; readonly results: readonly ProbeChannelResult[] }
  | {
      readonly code: 'readGateFailed';
      readonly owner: string;
      readonly verdict: Exclude<ReadGateVerdict, { ok: true }>;
    }
  | { readonly code: 'canaryPushFailed'; readonly canary: string; readonly detail: string };

export type UpdateIssue =
  | PolicyInputIssue
  | { readonly code: 'badRevision'; readonly revision: string }
  | { readonly code: 'archiveFailed'; readonly detail: string }
  | { readonly code: 'configMissing'; readonly path: string }
  | { readonly code: 'configInvalid'; readonly issues: readonly ConfigIssue[] }
  | { readonly code: 'policyFileMissing'; readonly path: string }
  | { readonly code: 'nodeChecksum'; readonly url: string }
  | { readonly code: 'packageInfoInvalid'; readonly path: string }
  | { readonly code: 'packageNotPublished'; readonly version: string }
  | { readonly code: 'packageRegistry'; readonly detail: string }
  | { readonly code: 'packageIntegrity'; readonly version: string };

export type ActivateIssue =
  | { readonly code: 'rulesOnlyCodeChanged'; readonly paths: readonly string[] }
  | { readonly code: 'rulesOnlyNothingInstalled'; readonly entry: string }
  | { readonly code: 'badCommit'; readonly commit: string }
  | { readonly code: 'badHash'; readonly hash: string }
  | { readonly code: 'stagingNotAbsolute'; readonly staging: string }
  | { readonly code: 'stagingUnreadable'; readonly staging: string }
  | { readonly code: 'stagingIrregular'; readonly path: string }
  | { readonly code: 'hashMismatch'; readonly expected: string; readonly actual: string }
  | { readonly code: 'nodeChecksum' }
  | { readonly code: 'nodeExtractFailed'; readonly detail: string }
  | { readonly code: 'candidateRejected'; readonly lines: readonly string[] }
  | { readonly code: 'entryIsFile'; readonly entry: string };

/** CLI 自己的失败（不是哪个用例的拒因）：入口把对应错误映射成这里的 code 再渲染 */
export type CliFailure =
  | { readonly code: 'rootEntryBroken'; readonly entry: string }
  | { readonly code: 'rootEntryNotInstalled'; readonly entry: string }
  | { readonly code: 'rootAuthFailed' }
  | { readonly code: 'adminProtocol'; readonly detail: string }
  | { readonly code: 'promptUnavailable'; readonly prompt: string };

/** 一行 admin 结果从哪来：root 入口，或在本进程跑、结果同形的 probe / read-token。同一个 code 在不同来源下一步不同 */
export type AdminSource =
  | 'install4'
  | 'install5'
  | 'install6'
  | 'install7'
  | 'rotate'
  | 'activate'
  | 'uninstall'
  | 'probe'
  | 'readToken';

/** 各 root 入口共用的拒因（admin-main 的 needsRoot / noSuchAccount，uninstall 的名字核对） */
export type EntryIssue =
  | { readonly code: 'notRoot' }
  | { readonly code: 'noSuchAccount'; readonly invoker: string }
  | { readonly code: 'notOwnName'; readonly invoker: string };

/** 交互 CLI 自己判出的拒因（不经 root 入口）；改规则的几条与 app/policy-edit 的 RuleEditIssue 同形，
 * notSourceCheckout 与 app/source-checkout 的 SourceCheckoutIssue 同形 */
export type CliIssue =
  | {
      readonly code: 'notSourceCheckout';
      readonly launcher: string;
      readonly config: string;
      readonly source?: string;
    }
  /** npm 包来源只能导出包本身那一版，不认 update <rev> */
  | { readonly code: 'revisionNotSupported'; readonly revision: string }
  /** install --dry-run 不问不写：问答缺哪一项（config 本身、关键字表、pass_hosts）就停下 */
  | {
      readonly code: 'dryRunNeedsInit';
      readonly missing: 'config' | 'keywords' | 'passHosts';
      readonly file: string;
    }
  | { readonly code: 'installedCommitMissing' }
  | { readonly code: 'repositoryUnknown'; readonly value: string }
  | { readonly code: 'visibilityFailed'; readonly slug: string; readonly detail: string }
  | { readonly code: 'writeTokenNotGiven' }
  | { readonly code: 'configMissing'; readonly path: string }
  | { readonly code: 'configInvalid'; readonly issues: readonly ConfigIssue[] }
  | { readonly code: 'allowRepositoryInvalid'; readonly value: string }
  | { readonly code: 'allowPathInvalid'; readonly value: string }
  | { readonly code: 'allowRuleInvalid'; readonly value: string }
  | { readonly code: 'noteInvalid' }
  | { readonly code: 'keywordInvalid'; readonly value: string }
  | { readonly code: 'passHostInvalid'; readonly value: string }
  | { readonly code: 'passHostMatchesGithub'; readonly value: string };

/** root 入口成功时那一行的结构（与 app 各用例 outcome 的非 refused 分支同形），按来源区分。
 * 字段都可缺：这一行跨进程而来，CLI 与已装入口的版本可能不一致，缺字段时少说一句，不崩 */
export type AdminDone =
  | {
      readonly source: 'install4';
      readonly isAccountCreated?: boolean;
      readonly uniqueId?: number;
    }
  | {
      readonly source: 'install5';
      readonly isTokenRegistered?: boolean;
      readonly canaries?: readonly string[];
      readonly created?: readonly string[];
      readonly branchesLeft?: readonly string[];
    }
  | {
      readonly source: 'install6';
      readonly kind: 'ready';
      readonly isInternetPasswordFound?: boolean;
    }
  | { readonly source: 'install6'; readonly kind: 'done' }
  | {
      readonly source: 'install7';
      readonly isLinkCreated?: boolean;
      readonly isBackupTaken?: boolean;
      readonly leftBranches?: readonly string[];
    }
  | {
      readonly source: 'rotate';
      readonly canary?: string;
      readonly retiredHeader?: string;
      readonly isBranchLeft?: boolean;
    }
  | {
      readonly source: 'activate';
      readonly release?: string;
      readonly removed?: readonly string[];
      readonly left?: readonly string[];
      readonly isCommitRecorded?: boolean;
    }
  | {
      readonly source: 'uninstall';
      readonly isDryRun?: boolean;
      readonly rows?: readonly UninstallReportRow[];
    }
  | { readonly source: 'probe'; readonly results?: readonly ProbeChannelResult[] }
  | {
      readonly source: 'readToken';
      readonly kept?: readonly string[];
      readonly issued?: readonly string[];
    };

/** install 进度行里的位置：第 index / total 个，跑的是第 step 步 */
export interface InstallPosition {
  readonly index: number;
  readonly total: number;
  readonly step: number;
}

/** install 流程（init 问答、编排提示、每步计划）与桌面等待的提示 */
export type InstallMessage =
  | { readonly key: 'init.lang' }
  | { readonly key: 'init.login' }
  | { readonly key: 'init.loginInvalid'; readonly value: string }
  | { readonly key: 'init.owners' }
  | { readonly key: 'init.ownersInvalid'; readonly value: string }
  | { readonly key: 'init.ownersMissingLogin'; readonly login: string }
  | { readonly key: 'init.identity' }
  | { readonly key: 'init.configWritten'; readonly file: string }
  | { readonly key: 'init.configInvalid'; readonly issues: readonly ConfigIssue[] }
  | { readonly key: 'init.scanError'; readonly detail: string }
  | { readonly key: 'init.keywordsEdit'; readonly file: string }
  | { readonly key: 'init.keywordsInvalid'; readonly issue: PolicyInputIssue }
  | { readonly key: 'init.keywordsStillExample' }
  | { readonly key: 'init.passHosts' }
  | { readonly key: 'init.passHostsChosen'; readonly hosts: readonly string[] }
  | { readonly key: 'init.passHostsRefused'; readonly repository: string; readonly host: string }
  | { readonly key: 'init.passHostsConfirm' }
  | { readonly key: 'init.passHostsExtra' }
  | {
      readonly key: 'init.passHostInvalid';
      readonly pattern: string;
      readonly issue: HostPatternIssue;
    }
  | ({ readonly key: 'flow.stepStart' } & InstallPosition)
  | ({ readonly key: 'flow.stepDone' } & InstallPosition)
  | ({ readonly key: 'flow.stepSkipped' } & InstallPosition)
  | { readonly key: 'flow.confirm'; readonly step: number }
  | { readonly key: 'flow.cancelled'; readonly step: number }
  | { readonly key: 'flow.writeToken' }
  | { readonly key: 'flow.tokenNotGiven' }
  | { readonly key: 'flow.revoked' }
  | { readonly key: 'flow.retryProbeDeny' }
  /** install --dry-run 的一行：写动作只记不做（planned），或只有 root / 网关账号读得到（unseen） */
  | { readonly key: 'dryRun.planned'; readonly words: readonly string[] }
  | { readonly key: 'dryRun.unseen'; readonly words: readonly string[]; readonly detail?: string }
  | {
      readonly key: 'dryRun.undecidable';
      readonly words: readonly string[];
      readonly detail?: string;
    }
  | {
      readonly key: 'plan.4';
      readonly account: string;
      readonly sudoers: string;
      readonly logDirectory: string;
    }
  | { readonly key: 'plan.5'; readonly home: string }
  | { readonly key: 'plan.6'; readonly gitconfig: string }
  | { readonly key: 'plan.7'; readonly gitconfig: string; readonly links: readonly string[] }
  | { readonly key: 'desktop.waitEnter' };
