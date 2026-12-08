// probe allow|deny（你的账号；同旧版 PR.*）：不经网关、用你平时的凭据直写每个 owner 的 canary。
// allow（撤旧凭据前）：ssh / https / API 每一路要么写得进、要么本来就没配；deny（撤之后）：每一路都写不进，
// 且只读令牌过 read gate、经网关仍推得上。通过就写 ~/.gitgator-probe-<allow|deny>。
import path from 'node:path';

import type { ProbeIssue, ProbeChannelResult } from '../domain/admin-issue.ts';
import type { UserConfig } from '../domain/config.ts';
import { isSameOwner, type GithubRepository } from '../domain/github.ts';
import {
  isProbePassed,
  judgeApiProbe,
  judgeHttpsProbe,
  judgeSshProbe,
  type ProbeOutcome,
} from '../domain/read-route.ts';
import type { CanaryPush, PushAttempt } from '../port/canary-push.ts';
import type { GithubContents } from '../port/github-contents.ts';
import type { LocalFiles } from '../port/local-files.ts';

import { runReadGate, type ReadGateDependencies } from './read-gate.ts';

const MARKER_MODE = 0o600;

export type ProbeWant = 'allow' | 'deny';

export interface ProbeOptions {
  /** 调用方刚核过每个 owner 的 read gate（doctor）：deny 不再重复核 */
  readonly isReadGateDone?: boolean;
}

export type ProbeOutcomeReport =
  | { readonly kind: 'passed'; readonly results: readonly ProbeChannelResult[] }
  | { readonly kind: 'refused'; readonly issue: ProbeIssue };

export interface ProbeDependencies {
  readonly config: UserConfig;
  /** 你的账号家目录：标记写在这里 */
  readonly home: string;
  readonly files: LocalFiles;
  readonly push: CanaryPush;
  /** 你的 gh 令牌（gh auth token，没有就 GH_TOKEN / GITHUB_TOKEN）；只经返回值交回 */
  readonly ghToken: () => Promise<string | undefined>;
  readonly contents: (token: string) => GithubContents;
  readonly gate: ReadGateDependencies;
  readonly pushViaGateway: (canary: GithubRepository) => Promise<PushAttempt>;
  readonly now: () => Date;
}

export class Probe {
  private readonly dependencies: ProbeDependencies;

  constructor(dependencies: ProbeDependencies) {
    this.dependencies = dependencies;
  }

  private marker(want: ProbeWant): string {
    return path.join(this.dependencies.home, `.gitgator-probe-${want}`);
  }

  /** 没有 gh 令牌：这一路本来就写不了，记 info */
  private async probeApi(
    slug: string,
    token: string | undefined,
  ): Promise<ProbeOutcome | 'ratelimit'> {
    if (token === undefined) {
      return 'info';
    }
    const { contents, files, now } = this.dependencies;
    const epoch = String(Math.floor(now().getTime() / 1000));
    const written = await contents(token).writeFile(slug, `gg-probe-${epoch}-api`);
    return judgeApiProbe(
      written.status,
      written.isRateLimited,
      await files.exists(this.marker('allow')),
    );
  }

  private async probeOwner(
    owner: string,
    canary: GithubRepository,
    token: string | undefined,
  ): Promise<readonly ProbeChannelResult[]> {
    const { push } = this.dependencies;
    const slug = `${canary.owner}/${canary.name}`;
    const ssh = await push.direct(slug, 'ssh');
    const https = await push.direct(slug, 'https');
    return [
      { owner, channel: 'ssh', outcome: judgeSshProbe(ssh.isPushed, ssh.output) },
      { owner, channel: 'https', outcome: judgeHttpsProbe(https.isPushed, https.output) },
      { owner, channel: 'api', outcome: await this.probeApi(slug, token) },
    ];
  }

  /** deny 才做：只读令牌过 read gate（调用方刚核过就跳过），网关这条路仍通 */
  private async checkDenyRoutes(
    canaries: readonly (readonly [string, GithubRepository])[],
    isReadGateDone: boolean,
  ): Promise<ProbeIssue | undefined> {
    const { gate, config, pushViaGateway } = this.dependencies;
    if (!isReadGateDone) {
      for (const [owner] of canaries) {
        const verdict = await runReadGate(gate, config, owner);
        if (!verdict.ok) {
          return { code: 'readGateFailed', owner, verdict };
        }
      }
    }
    // 各 owner 推各自的 canary（临时仓、分支名都各自独立），互不相干：同时推，并发数 = owner 数。
    // 等全部结束再判，按 owner 顺序报第一个推不上的；有一路抛错也等其他路收完再抛
    const settled = await Promise.allSettled(canaries.map(([, canary]) => pushViaGateway(canary)));
    for (const [index, [, canary]] of canaries.entries()) {
      const result = settled[index];
      if (result?.status === 'rejected') {
        throw new Error(`gateway push to ${canary.owner}/${canary.name} failed to run`, {
          cause: result.reason,
        });
      }
      if (result !== undefined && !result.value.isPushed) {
        const slug = `${canary.owner}/${canary.name}`;
        return { code: 'canaryPushFailed', canary: slug, detail: result.value.output.trim() };
      }
    }
    return undefined;
  }

  async run(want: ProbeWant, options: ProbeOptions = {}): Promise<ProbeOutcomeReport> {
    const { config, files, ghToken } = this.dependencies;
    const canaries: (readonly [string, GithubRepository])[] = [];
    for (const owner of config.owners) {
      const canary = config.canaries.find((repository) => isSameOwner(repository.owner, owner));
      if (canary === undefined) {
        return { kind: 'refused', issue: { code: 'canaryMissing', owner } };
      }
      canaries.push([owner, canary]);
    }
    const token = await ghToken();
    const results: ProbeChannelResult[] = [];
    for (const [owner, canary] of canaries) {
      results.push(...(await this.probeOwner(owner, canary, token)));
    }
    if (results.some((result) => !isProbePassed(want, result.outcome))) {
      return { kind: 'refused', issue: { code: 'probeFailed', results } };
    }
    const denyIssue =
      want === 'deny'
        ? await this.checkDenyRoutes(canaries, options.isReadGateDone === true)
        : undefined;
    if (denyIssue !== undefined) {
      return { kind: 'refused', issue: denyIssue };
    }
    await files.writeText(
      this.marker(want),
      `${this.dependencies.now().toISOString()}\n`,
      MARKER_MODE,
    );
    return { kind: 'passed', results };
  }
}
