// doctor（以你的账号）：先全量检测，汇总成失败 / 提示两类与能自动修的项。--fix 的逐项确认与执行在入口层，
// 这里只给按固定顺序排好的修复项。要碰真 GitHub 或网关账号的几项（网关自检、只读路由、只读令牌、deny 探测）由调用方注入。
import path from 'node:path';

import type { CheckSubject } from '../domain/check-record.ts';
import type { CheckStatus } from '../domain/check-row.ts';
import {
  isGatewayUnlogged,
  isRoutedRemote,
  orderFixes,
  READ_RENEW_DAYS,
  recentRecords,
  stripIdentityTime,
  type DoctorFinding,
  type DoctorFix,
  type DoctorReport,
} from '../domain/doctor-check.ts';
import { linkTarget } from '../domain/install-layout.ts';
import { redactRemoteUrl } from '../domain/remote-url.ts';
import type { CheckLog } from '../port/check-log.ts';
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';
import type { LinkReader } from '../port/link-reader.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import type { ProcessRunner, RunResult } from '../port/process-runner.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';
import { Checks } from './checks.ts';
import { INSTALL_STEPS } from './install-flow.ts';
import { isLinkOwn, isPushRouteConfigured } from './install-step-seven.ts';

const TIMEOUT_MS = 60_000;
const LOG_DAYS = 7;
const IGNORED_FIND_ERRORS = [': Permission denied', ': Operation not permitted'];
const GITHUB_REMOTE = /[@/]github\.com[:/]/i;

export type CheckResult = { readonly ok: true } | { readonly ok: false; readonly detail: string };

export type ReadGateResult =
  | { readonly ok: true; readonly expiryDays?: number; readonly expiryDate?: string }
  | { readonly ok: false; readonly isNotFound: boolean; readonly detail: string };

export interface DoctorPaths {
  readonly entry: string;
  /** PATH 上的链接（生产 PRODUCTION_LAYOUT.links） */
  readonly links: readonly string[];
  /** /var/db/gitgator */
  readonly state: string;
  /** 已展开 ~ 的 scan_root */
  readonly scanRoot: string;
  /** ~/.local/state/gitgator/route.jsonl */
  readonly routeLog: string;
  /** /var/log/gitgator/push.jsonl */
  readonly pushLog: string;
  readonly git: string;
}

export interface DoctorDependencies {
  readonly paths: DoctorPaths;
  readonly owners: readonly string[];
  /** 配置里的身份：网关还没激活（没有 policy/identity）时用它 */
  readonly identity: string;
  readonly inspector: PathInspector;
  readonly links: LinkReader;
  readonly gitConfig: UserGitConfig;
  readonly fileSystem: FileSystem;
  readonly runner: ProcessRunner;
  /** 跑 find、git 与 helper 的环境（你自己的 HOME、PATH） */
  readonly env: Readonly<Record<string, string>>;
  /** 旧版 D.2：sudo -n -u gitgator gitgator-serve check */
  readonly gatewayCheck: () => Promise<CheckResult>;
  /** 旧版 D.5：全局只读路由在 */
  readonly readRouteOk: () => Promise<boolean>;
  /** 旧版 D.6：用只读令牌读该 owner 的 canary */
  readonly readGate: (owner: string) => Promise<ReadGateResult>;
  /** 旧版 D.7：完整的 deny 探测（真 GitHub） */
  readonly probeDeny: () => Promise<CheckResult>;
  /** 每项检查结束各记一条（过、提示或没过），给人看的进度 */
  readonly checkLog: CheckLog;
  readonly now: () => Date;
}

class Findings {
  readonly list: DoctorFinding[] = [];
  readonly fixes = new Set<DoctorFix>();

  fail(
    id: DoctorFinding['id'],
    detail: Readonly<Record<string, string>> = {},
    fix?: DoctorFix,
  ): void {
    this.list.push({ id, severity: 'fail', detail });
    if (fix !== undefined) {
      this.fixes.add(fix);
    }
  }

  warn(id: DoctorFinding['id'], detail: Readonly<Record<string, string>>, fix: DoctorFix): void {
    this.list.push({ id, severity: 'warn', detail });
    this.fixes.add(fix);
  }
}

function nonEmptyLines(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1) ?? '';
}

export class Doctor {
  private readonly dependencies: DoctorDependencies;
  private readonly checks: Checks;

  constructor(dependencies: DoctorDependencies) {
    this.dependencies = dependencies;
    this.checks = new Checks(dependencies.checkLog, dependencies.now);
  }

  /** 跑一项检查并记一条：这期间新增的发现里有 fail 记 fail，只有 warn 记 warn，没有记 ok；subject 可在跑完后才定（带计数） */
  private async section<T>(
    findings: Findings,
    subject: CheckSubject | ((value: T) => CheckSubject),
    body: () => Promise<T>,
  ): Promise<T> {
    const before = findings.list.length;
    const startedAt = this.checks.startedAt();
    const value = await body();
    const added = findings.list.slice(before);
    let status: CheckStatus = 'ok';
    if (added.some((finding) => finding.severity === 'fail')) {
      status = 'fail';
    } else if (added.length > 0) {
      status = 'warn';
    }
    this.checks.record(typeof subject === 'function' ? subject(value) : subject, status, startedAt);
    return value;
  }

  private execute(command: string, args: readonly string[], cwd = '/'): Promise<RunResult> {
    return this.dependencies.runner.run(command, args, {
      cwd,
      env: this.dependencies.env,
      timeoutMs: TIMEOUT_MS,
      stdin: '',
    });
  }

  private git(repository: string, args: readonly string[]): Promise<RunResult> {
    return this.execute(this.dependencies.paths.git, ['-C', repository, ...args]);
  }

  private async isStageDone(stage: number): Promise<boolean> {
    const status = await this.dependencies.inspector.status(
      path.join(this.dependencies.paths.state, `stage${String(stage)}`),
    );
    return status?.kind === 'file';
  }

  /** 只报第一个没做的步：后面的必须按顺序做，依赖它们的检查也会跳过 */
  private async checkInstallSteps(findings: Findings): Promise<void> {
    for (const step of INSTALL_STEPS) {
      if (!(await this.isStageDone(step))) {
        findings.fail('installStep', { step: String(step) });
        return;
      }
    }
  }

  /** 旧版 local_repos：scan_root 下 5 层内的 .git；没权限的目录不算错，其余错误原样报 */
  private async localRepositories(): Promise<{ repositories: string[]; errors: string[] }> {
    const { scanRoot } = this.dependencies.paths;
    const result = await this.execute('/usr/bin/find', [
      scanRoot,
      '-maxdepth',
      '5',
      '-name',
      '.git',
      '(',
      '-type',
      'd',
      '-o',
      '-type',
      'f',
      ')',
      '-not',
      '-path',
      '*/.tmp/*',
      '-not',
      '-path',
      '*/node_modules/*',
    ]);
    const repositories = result.stdout
      .split('\n')
      .filter((line) => line.endsWith('/.git'))
      .map((line) => line.slice(0, -'/.git'.length));
    const errors = nonEmptyLines(result.stderr).filter((line) =>
      IGNORED_FIND_ERRORS.every((suffix) => !line.endsWith(suffix)),
    );
    const unique = [...new Set(repositories)];
    return { repositories: unique.toSorted((left, right) => left.localeCompare(right)), errors };
  }

  private async helperRoute(repository: string, url: string): Promise<string | undefined> {
    const helper = path.join(this.dependencies.paths.entry, 'git-remote-gitgator');
    const result = await this.execute(helper, ['--route', url], repository);
    const [route] = result.stdout.split('\t', 1);
    return result.exitCode === 0 ? route : undefined;
  }

  /** 一个 remote 的每个推送地址；返回检查了几条 */
  private async checkRemoteUrls(
    repository: string,
    remote: string,
    findings: Findings,
  ): Promise<number> {
    const urls = await this.git(repository, ['remote', 'get-url', '--push', '--all', remote]);
    if (urls.exitCode !== 0) {
      findings.fail('remoteRoute', { repository, remote, error: lastLine(urls.stderr) });
      return 0;
    }
    const list = nonEmptyLines(urls.stdout);
    for (const url of list) {
      const route = url.startsWith('gitgator::')
        ? undefined
        : await this.helperRoute(repository, url);
      if (!isRoutedRemote(url, route)) {
        const detail = { repository, remote, url: redactRemoteUrl(url), route: route ?? 'refuse' };
        findings.fail('remoteRoute', detail);
      }
    }
    return list.length;
  }

  /** 旧版 repo_routes + D.8：推送目的地没改写到 gitgator:: 的（显式 pushurl、host:path），本地路径与放行除外 */
  private async checkRemotes(repositories: readonly string[], findings: Findings): Promise<number> {
    let count = 0;
    for (const repository of repositories) {
      const remotes = await this.git(repository, ['remote']);
      if (remotes.exitCode !== 0) {
        findings.fail('remoteRoute', { repository, error: lastLine(remotes.stderr) });
        continue;
      }
      const names = nonEmptyLines(remotes.stdout);
      for (const remote of names) {
        count += await this.checkRemoteUrls(repository, remote, findings);
      }
    }
    return count;
  }

  private async readLog(file: string): Promise<string> {
    const parts: string[] = [];
    for (const name of [`${file}.1`, file]) {
      try {
        parts.push(await this.dependencies.fileSystem.readText(name));
      } catch (error) {
        if (!(error instanceof FileNotFoundError)) {
          throw new Error(`cannot read log ${name}`, { cause: error });
        }
      }
    }
    return parts.join('\n');
  }

  private async checkLogs(findings: Findings): Promise<void> {
    const { paths, now } = this.dependencies;
    const routeRecords = recentRecords(await this.readLog(paths.routeLog), now(), LOG_DAYS);
    const pushRecords = recentRecords(await this.readLog(paths.pushLog), now(), LOG_DAYS);
    if (isGatewayUnlogged(routeRecords, pushRecords)) {
      findings.fail('gatewayUnlogged', { log: paths.pushLog });
    }
  }

  private async wantedIdentity(): Promise<string> {
    const { fileSystem, paths, identity } = this.dependencies;
    try {
      const text = await fileSystem.readText(path.join(paths.entry, 'policy', 'identity'));
      const [first = ''] = text.split('\n', 1);
      return first === '' ? identity : first;
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        return identity;
      }
      throw new Error('cannot read policy/identity', { cause: error });
    }
  }

  /** 旧版 ident_check：有 GitHub remote 的仓，git var 算出的作者与提交者身份都要等于网关身份 */
  private async checkIdentity(repositories: readonly string[], findings: Findings): Promise<void> {
    const want = await this.wantedIdentity();
    for (const repository of repositories) {
      const urls = await this.git(repository, [
        'config',
        '--get-regexp',
        String.raw`^remote\..*\.(push)?url$`,
      ]);
      const got = GITHUB_REMOTE.test(urls.stdout)
        ? await this.mismatchedIdentity(repository, want)
        : undefined;
      if (got !== undefined) {
        findings.fail('identity', { repository, got, want });
      }
    }
  }

  /** 作者、提交者身份里第一个不等于 want 的；都相等返回 undefined */
  private async mismatchedIdentity(repository: string, want: string): Promise<string | undefined> {
    for (const key of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
      const result = await this.git(repository, ['var', key]);
      const got = result.exitCode === 0 ? stripIdentityTime(result.stdout) : '';
      if (got !== want) {
        return got;
      }
    }
    return undefined;
  }

  private async checkReadGates(findings: Findings): Promise<void> {
    const { owners, readGate } = this.dependencies;
    for (const owner of owners) {
      await this.section(findings, { key: 'readGate', owner }, async () => {
        const gate = await readGate(owner);
        if (!gate.ok) {
          findings.fail(
            'readGate',
            { owner, error: gate.detail },
            gate.isNotFound ? 'install5' : undefined,
          );
          findings.fixes.add('readToken');
        } else if (gate.expiryDays !== undefined && gate.expiryDays < READ_RENEW_DAYS) {
          findings.warn('readTokenExpiring', { owner, date: gate.expiryDate ?? '' }, 'readToken');
        }
      });
    }
  }

  private async checkStageSix(findings: Findings): Promise<void> {
    const { readRouteOk, probeDeny } = this.dependencies;
    await this.section(findings, { key: 'readRoute' }, async () => {
      if (!(await readRouteOk())) {
        findings.fail('readRoute', {}, 'readToken');
      }
    });
    await this.checkReadGates(findings);
    await this.section(findings, { key: 'probeDeny' }, async () => {
      const probe = await probeDeny();
      if (!probe.ok) {
        findings.fail('probeDeny', { output: probe.detail });
      }
    });
  }

  /**
   * PATH 上的每个链接：缺了 → install 7 补建（state=missing）；
   * 位置上有别的东西 → install 7 会拒，要你先看清移走（state=foreign，不给自动修复）
   */
  private async checkLinks(findings: Findings): Promise<void> {
    const { paths, links, inspector } = this.dependencies;
    for (const link of paths.links) {
      if (await isLinkOwn(links, link, paths.entry)) {
        continue;
      }
      const detail = { link, entry: linkTarget(paths.entry, link) };
      if ((await inspector.status(link)) === undefined) {
        findings.fail('helperLink', { ...detail, state: 'missing' }, 'install7');
      } else {
        findings.fail('helperLink', { ...detail, state: 'foreign' });
      }
    }
  }

  private async checkStageSeven(
    findings: Findings,
    repositories: readonly string[],
  ): Promise<number> {
    const { inspector, paths } = this.dependencies;
    const count = await this.section(
      findings,
      (checked: number) => ({ key: 'remoteRoutes', count: checked }),
      () => this.checkRemotes(repositories, findings),
    );
    await this.section(findings, { key: 'scanRoot', path: paths.scanRoot }, async () => {
      const scanRoot = await inspector.status(paths.scanRoot);
      if (scanRoot?.kind !== 'directory') {
        findings.fail('scanRoot', { path: paths.scanRoot });
      }
    });
    await this.section(findings, { key: 'gatewayLog' }, () => this.checkLogs(findings));
    return count;
  }

  async run(): Promise<DoctorReport> {
    const { paths, inspector, gitConfig, gatewayCheck } = this.dependencies;
    const findings = new Findings();
    await this.section(findings, { key: 'gatewaySelfCheck' }, async () => {
      const gateway = await gatewayCheck();
      if (!gateway.ok) {
        findings.fail('gatewayCheck', { output: gateway.detail });
      }
    });
    await this.section(findings, { key: 'legacySnapshots' }, async () => {
      const snapshots = path.join(paths.state, 'repos');
      const snapshotNames = await inspector.list(snapshots);
      if (snapshotNames.length > 0) {
        findings.fail('legacySnapshots', { path: snapshots });
      }
    });
    // 旧版安装的固定入口是真目录：PATH 链接要指向的启动器不在里面，先 update 迁移再谈链接
    const isLegacyInstall = await this.section(findings, { key: 'legacyInstall' }, async () => {
      const entryStatus = await inspector.status(paths.entry);
      const isLegacy = entryStatus?.kind === 'directory';
      if (isLegacy) {
        findings.fail('legacyInstall', { entry: paths.entry });
      }
      return isLegacy;
    });
    await this.section(findings, { key: 'installSteps' }, () => this.checkInstallSteps(findings));
    const isSevenDone = await this.isStageDone(7);
    if (isSevenDone) {
      await this.section(findings, { key: 'pushRoute' }, async () => {
        if (!(await isPushRouteConfigured(gitConfig))) {
          findings.fail('pushRoute', {}, 'install7');
        }
      });
    }
    if (isSevenDone && !isLegacyInstall) {
      await this.section(findings, { key: 'helperLinks' }, () => this.checkLinks(findings));
    }
    if (await this.isStageDone(6)) {
      await this.checkStageSix(findings);
    }
    const { repositories } = await this.section(
      findings,
      (found: { readonly repositories: readonly string[] }) => ({
        key: 'localRepositories',
        count: found.repositories.length,
      }),
      async () => {
        const found = await this.localRepositories();
        for (const error of found.errors) {
          findings.fail('remoteRoute', { error });
        }
        return found;
      },
    );
    const remoteCount = isSevenDone
      ? await this.checkStageSeven(findings, repositories)
      : undefined;
    await this.section(findings, { key: 'commitIdentity', count: repositories.length }, () =>
      this.checkIdentity(repositories, findings),
    );
    return { findings: findings.list, fixes: orderFixes(findings.fixes), remoteCount };
  }
}
