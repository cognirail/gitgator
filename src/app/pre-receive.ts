// 网关判决与转推（gitgator 身份、在缓存裸仓里跑）：a 快照与租约 → b 提交身份（GitLab 换成 tag 与 push option 判据）→ c 内容扫描 → d 原子转推 → e 结果不明时读回对账。
// a–c 任一不过时上游未动；日志记仓、ref、提交数、判决与停在哪一段、命中类别与位置、可见性、转推结果、耗时。
import type { GatewayNotice, ReportedHit, Visibility } from '../domain/gateway-notice.ts';
import { GITHUB_HOST } from '../domain/github.ts';
import { checkGitlabPush, type GitlabProject } from '../domain/gitlab.ts';
import {
  countLogLines,
  findIdentityMismatches,
  isDefiniteRejection,
  isForwardApplied,
  isZeroOid,
  parseReceiveInput,
  parseRefSnapshot,
  planForward,
  type ForwardPlan,
  type RefUpdate,
} from '../domain/receive.ts';
import { fromByteText } from '../domain/scan/byte-text.ts';
import { maskSecrets, selectRules } from '../domain/scan/rules.ts';
import type { GatewayGit } from '../port/gateway-git.ts';
import type { GithubApi } from '../port/github-api.ts';
import type { PushLogRecord } from '../port/push-log.ts';

import type { GatewayPolicy } from './gateway-policy.ts';
import type { ContentHit, PushScanner } from './push-scanner.ts';
import { probeVisibility, type Sleep } from './visibility-probe.ts';

export type Stage = 'snapshot' | 'identity' | 'rules' | 'scan' | 'forward' | 'readback' | 'done';
export type ForwardResult = 'ok' | 'ok-readback' | 'rejected' | 'unknown' | '';

export interface PreReceiveRequest {
  readonly slug: string;
  /** 原大小写的 owner/repo（GitLab 是项目路径），只用于显示 */
  readonly displayName: string;
  readonly upstreamUrl: string;
  readonly input: string;
  /** GitLab 项目与客户端带来的 push options；没有即 GitHub */
  readonly gitlab?: { readonly project: GitlabProject; readonly pushOptions: readonly string[] };
}

export interface PreReceiveOutcome {
  readonly isAllowed: boolean;
  readonly notices: readonly GatewayNotice[];
  /** 转推成功时上游回给推送者的话（GitLab 的 MR 链接），去掉了 remote: 前缀 */
  readonly relay?: string;
  /** 空推送不写日志 */
  readonly audit: PushLogRecord | undefined;
}

export interface PreReceiveDependencies {
  readonly git: GatewayGit;
  readonly scanner: PushScanner;
  readonly github: Pick<GithubApi, 'getRepository'>;
  readonly policy: GatewayPolicy;
  readonly sleep: Sleep;
  readonly now: () => number;
}

const MAX_LOGGED_HITS = 50;

export class PreReceive {
  private readonly dependencies: PreReceiveDependencies;

  constructor(dependencies: PreReceiveDependencies) {
    this.dependencies = dependencies;
  }

  /** 返回 undefined 即放行 */
  private async decide(
    run: PushRun,
    updates: readonly RefUpdate[],
  ): Promise<PreReceiveOutcome | undefined> {
    const { git } = this.dependencies;
    const snapshotText = await git.listRemoteRefs(run.request.upstreamUrl);
    if (snapshotText === undefined) {
      return run.deny(
        { code: 'snapshotFailed', slug: run.request.slug, upstream: run.upstream },
        this.dependencies.now(),
      );
    }
    const snapshot = parseRefSnapshot(snapshotText);
    const lease = planForward(updates, snapshot);
    if (!lease.ok) {
      return run.deny(
        { code: 'lease', issue: lease.issue, upstream: run.upstream },
        this.dependencies.now(),
      );
    }
    run.stage = run.request.gitlab === undefined ? 'identity' : 'rules';
    const checked =
      run.request.gitlab === undefined
        ? await this.checkIdentity(run, updates)
        : await this.checkGitlabRules(run, updates, run.request.gitlab);
    if (checked !== undefined) {
      return run.deny(checked, this.dependencies.now());
    }
    run.stage = 'scan';
    const scan = await this.scan(run, updates, snapshot.values().toArray());
    if (scan !== undefined) {
      return run.deny(scan, this.dependencies.now());
    }
    run.stage = 'forward';
    return this.forward(run, updates, lease.plan);
  }

  private async checkIdentity(
    run: PushRun,
    updates: readonly RefUpdate[],
  ): Promise<GatewayNotice | undefined> {
    const wanted = await this.dependencies.policy.loadIdentity();
    if (!wanted.ok) {
      return wanted.notice;
    }
    for (const { newOid, ref } of updates) {
      if (isZeroOid(newOid)) {
        continue;
      }
      const log = await this.dependencies.git.listNewCommitIdentities(newOid);
      if (log === undefined) {
        return { code: 'identityLogFailed', ref };
      }
      run.commits += countLogLines(log);
      const lines = findIdentityMismatches(log, wanted.value);
      if (lines.length > 0) {
        return { code: 'identityMismatch', ref, wanted: wanted.value, lines };
      }
    }
    return undefined;
  }

  /** GitLab 不校验提交身份（那条规则是 GitHub noreply 身份），只按项目规则判 tag 与自动合并；提交数照记 */
  private async checkGitlabRules(
    run: PushRun,
    updates: readonly RefUpdate[],
    gitlab: NonNullable<PreReceiveRequest['gitlab']>,
  ): Promise<GatewayNotice | undefined> {
    const rules = await this.dependencies.policy.loadGitlabRules();
    if (!rules.ok) {
      return rules.notice;
    }
    const references = updates.map((update) => update.ref);
    const issue = checkGitlabPush(gitlab.project, references, gitlab.pushOptions, rules.value);
    if (issue !== undefined) {
      return { code: 'gitlabRule', issue };
    }
    for (const { newOid, ref } of updates) {
      if (isZeroOid(newOid)) {
        continue;
      }
      const log = await this.dependencies.git.listNewCommitIdentities(newOid);
      if (log === undefined) {
        return { code: 'identityLogFailed', ref };
      }
      run.commits += countLogLines(log);
    }
    return undefined;
  }

  private async scan(
    run: PushRun,
    updates: readonly RefUpdate[],
    knownOids: readonly string[],
  ): Promise<GatewayNotice | undefined> {
    const { policy, github, sleep, scanner } = this.dependencies;
    const repositoryId = `${run.host}/${run.request.slug}`;
    const keywordRules = await policy.loadKeywordRules();
    if (!keywordRules.ok) {
      return keywordRules.notice;
    }
    const allowEntries = await policy.loadAllowEntries(repositoryId);
    if (!allowEntries.ok) {
      return allowEntries.notice;
    }
    // GitLab 按原大小写的路径问：项目路径查找不保证忽略大小写
    const probed = run.request.gitlab === undefined ? run.request.slug : run.request.displayName;
    run.visibility = await probeVisibility(github, probed, sleep);
    // 扫描器抛错由 run 统一按拒推处理
    const report = await scanner.scan(updates, knownOids, {
      rules: selectRules(keywordRules.value, run.visibility === 'private'),
      allowEntries: allowEntries.value,
    });
    run.logHits = report.hits.map((hit) => toLogHit(hit));
    if (report.hits.length === 0 && report.unreadableLfs.length === 0) {
      return undefined;
    }
    return {
      code: 'scanBlocked',
      verdict: {
        repository: maskSecrets(`${run.host}/${run.request.displayName}`),
        visibility: run.visibility,
        hits: report.hits.map((hit) => toReportedHit(hit)),
        unreadableLfs: report.unreadableLfs.map((item) => ({
          ...item,
          location: maskSecrets(item.location),
        })),
        suggestions: suggestionsOf(report.hits),
      },
    };
  }

  private async forward(
    run: PushRun,
    updates: readonly RefUpdate[],
    plan: ForwardPlan,
  ): Promise<PreReceiveOutcome | undefined> {
    const { git } = this.dependencies;
    const pushOptions = run.request.gitlab?.pushOptions ?? [];
    const pushed = await git.push(run.request.upstreamUrl, plan.leases, plan.refspecs, pushOptions);
    if (pushed.exitCode === 0) {
      run.forward = 'ok';
      run.relay = remoteLines(pushed.output);
      return undefined;
    }
    if (isDefiniteRejection(pushed.output)) {
      run.forward = 'rejected';
      return run.deny(
        { code: 'upstreamRejected', upstream: run.upstream, output: maskSecrets(pushed.output) },
        this.dependencies.now(),
      );
    }
    run.stage = 'readback';
    run.forward = 'unknown';
    const after = await git.listRemoteRefs(run.request.upstreamUrl);
    if (after === undefined) {
      return run.deny({ code: 'readbackFailed' }, this.dependencies.now());
    }
    if (isForwardApplied(updates, parseRefSnapshot(after))) {
      run.forward = 'ok-readback';
      return undefined;
    }
    return run.deny(
      { code: 'forwardUnknown', upstream: run.upstream, output: maskSecrets(pushed.output) },
      this.dependencies.now(),
    );
  }

  async run(request: PreReceiveRequest): Promise<PreReceiveOutcome> {
    if (request.input.trim() === '') {
      return { isAllowed: true, notices: [], audit: undefined };
    }
    const run = new PushRun(request, this.dependencies.now());
    const updates = parseReceiveInput(request.input);
    if (updates === undefined) {
      return run.deny({ code: 'receiveInputInvalid' }, this.dependencies.now());
    }
    run.updates = updates;
    // 任何一段抛错都按拒收，并照常留审计记录（停在出错的那一段）
    try {
      const outcome = await this.decide(run, updates);
      return outcome ?? run.allow(this.dependencies.now());
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return run.deny({ code: 'unexpectedError', detail }, this.dependencies.now());
    }
  }
}

/** 一次推送在各段之间累积的审计信息 */
class PushRun {
  private readonly startedAt: number;
  readonly request: PreReceiveRequest;
  updates: readonly RefUpdate[] = [];
  stage: Stage = 'snapshot';
  commits = 0;
  forward: ForwardResult = '';
  visibility: Visibility | undefined;
  logHits: readonly string[] = [];
  relay = '';
  /** allow 清单与报告里的仓前缀 */
  readonly host: string;
  /** 拒因里的上游名 */
  readonly upstream: string;

  constructor(request: PreReceiveRequest, startedAt: number) {
    this.request = request;
    this.startedAt = startedAt;
    this.host = request.gitlab?.project.host ?? GITHUB_HOST;
    this.upstream = request.gitlab?.project.host ?? 'GitHub';
  }

  private audit(verdict: 'allow' | 'deny', now: number): PushLogRecord {
    return {
      route: 'gateway',
      repo:
        this.host === GITHUB_HOST
          ? this.request.displayName
          : `${this.host}/${this.request.displayName}`,
      verdict,
      stage: this.stage,
      commits: this.commits,
      forward: this.forward,
      secs: Math.round((now - this.startedAt) / 1000),
      // ref 名本身也会被扫描命中：和命中位置一样打码后才进日志
      ref: this.updates.map((update) => maskSecrets(update.ref)),
      ...(this.visibility === undefined ? {} : { vis: this.visibility }),
      ...(this.logHits.length === 0 ? {} : { hit: this.logHits.slice(0, MAX_LOGGED_HITS) }),
    };
  }

  allow(now: number): PreReceiveOutcome {
    this.stage = 'done';
    return {
      isAllowed: true,
      notices: [],
      audit: this.audit('allow', now),
      ...(this.relay === '' ? {} : { relay: this.relay }),
    };
  }

  deny(notice: GatewayNotice, now: number): PreReceiveOutcome {
    return { isAllowed: false, notices: [notice], audit: this.audit('deny', now) };
  }
}

/** 上游经 remote: 回的行（MR 链接等），去掉前缀；pre-receive 的 stderr 到客户端会再被加上一层 remote: */
function remoteLines(output: string): string {
  return output
    .split('\n')
    .filter((line) => line.startsWith('remote:'))
    .map((line) => `${maskSecrets(line.slice('remote:'.length).trimStart())}\n`)
    .join('');
}

/** 日志只记类别与位置：关键字不记词本身 */
function toLogHit(hit: ContentHit): string {
  const category = hit.ruleId.startsWith('kw:') ? 'keyword' : hit.ruleId;
  return maskSecrets(`${category} ${hit.location}:${String(hit.line)}`);
}

function toReportedHit(hit: ContentHit): ReportedHit {
  return {
    location: maskSecrets(hit.location),
    line: hit.line,
    ruleId: hit.ruleId,
    match: maskSecrets(fromByteText(hit.match)),
  };
}

/** allow 只放文件内容；路径带空白写不进 allow，不给建议 */
function suggestionsOf(hits: readonly ContentHit[]): readonly string[] {
  const suggestions = new Set<string>();
  for (const hit of hits) {
    if (hit.filePath !== undefined && !/\s/.test(hit.filePath)) {
      suggestions.add(maskSecrets(`${hit.filePath} ${hit.ruleId}`));
    }
  }
  return [...suggestions];
}
