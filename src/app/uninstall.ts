// uninstall（root；--dry-run 任何账号）：每一项先判归属，只删本工具的东西。写令牌没核到已撤销就停在第一项，什么都不删；
// 其余某项失败记下来接着做，最后有失败就退出 1。
// 顺序：写令牌撤销 → 全局 gitconfig → 凭据与缓存 → sudoers → 状态与日志 → 网关账号 → 链接与版本目录最后：
// 重跑卸载要经它们拉起 root 入口，前面有失败就留着。
// dry-run 与真跑走同一批 decide；改 gitconfig 的几项在 dry-run 里真做在副本上，后面的备份比对因此与真跑一致。
import path from 'node:path';

import {
  GATEWAY_ACCOUNT,
  isOwnAccount,
  parseDsclRecord,
  type AccountRecord,
} from '../domain/gateway-account.ts';
import {
  ENTRY_NEXT_SUFFIX,
  isOwnLink,
  LEGACY_RELEASE,
  type InstallLayout,
} from '../domain/install-layout.ts';
import {
  exactValuePattern,
  GITCONFIG_ABSENT_SUFFIX,
  GITCONFIG_BACKUP_SUFFIX,
  PROBE_MARKERS,
  PUSH_PREFIXES,
  pushRouteKey,
} from '../domain/push-route.ts';
import { isSystemUid } from '../domain/gateway-account.ts';
import { isOwnSudoers } from '../domain/sudoers.ts';
import {
  GATEWAY_HOME_ENTRIES,
  isReleaseDirectoryName,
  isOnlyLogFiles,
  hasFailure,
  type UninstallDecision,
  type UninstallItem,
  type UninstallReportRow,
} from '../domain/uninstall-plan.ts';
import type { AccountDirectory } from '../port/account-directory.ts';
import type { AccountRemoval } from '../port/account-removal.ts';
import { FileNotFoundError, type EntryKind, type FileSystem } from '../port/file-system.ts';
import type { LinkReader } from '../port/link-reader.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import type { ReleaseStore } from '../port/release-store.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';
import type { UserShell } from './canary-user.ts';

const READ_KEYS = ['RealName', 'NFSHomeDirectory', 'UserShell', 'UniqueID', 'IsHidden'] as const;
const KEYCHAIN_SERVICE = 'gitgator-gh-read';
/** security：没有这一项 */
const KEYCHAIN_ITEM_ABSENT = 44;
const KEYCHAIN_MAX_DELETES = 200;

export interface UninstallPaths {
  /** 含 PATH 上的链接（layout.links） */
  readonly layout: InstallLayout;
  readonly sudoersFile: string;
  /** /var/log/gitgator */
  readonly logDirectory: string;
  /** 网关账号家目录（生产 /Users/gitgator） */
  readonly gatewayHome: string;
  readonly userHome: string;
  readonly gitconfig: string;
  /** ~/.local/state/gitgator */
  readonly routeLogDirectory: string;
  /** ~/.config/gitgator */
  readonly userConfigDirectory: string;
}

/** 写令牌：没有待确认的 / 都已撤销（API 回 401）/ 还有能用的 */
export type WriteTokenState = 'none' | 'revoked' | 'live';

export interface UninstallDependencies {
  readonly paths: UninstallPaths;
  readonly isDryRun: boolean;
  readonly isPurge: boolean;
  readonly inspector: PathInspector;
  readonly links: LinkReader;
  /** root 侧删除 */
  readonly store: ReleaseStore;
  readonly fileSystem: FileSystem;
  /** 以你的账号执行：你家目录下的东西都经它删，root 不直接动 */
  readonly shell: UserShell;
  /** 指向给定文件的 gitconfig 读写（dry-run 时是副本） */
  readonly gitConfigFor: (file: string) => UserGitConfig;
  /** 只读路由那几个键的恢复项（由只读路由一侧给出），同样作用在 gitConfigFor 给的文件上 */
  readonly readRouteItems: (gitConfig: UserGitConfig, file: string) => readonly UninstallItem[];
  readonly accounts: AccountDirectory;
  readonly removal: AccountRemoval;
  /** 旧版 X.6：网关账号里的写令牌是否都已撤销（要连 GitHub）；dry-run 不调 */
  readonly checkWriteTokens: () => Promise<WriteTokenState>;
}

type AccountState =
  { readonly kind: 'own' } | { readonly kind: 'absent' } | { readonly kind: 'foreign' };

function decision(
  action: UninstallDecision['action'],
  target: string,
  reason: string,
): UninstallDecision {
  return { action, target, reason };
}

function isPermissionDenied(error: unknown): boolean {
  const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
  return cause instanceof Error && 'code' in cause && cause.code === 'EACCES';
}

function item(
  id: string,
  decide: () => Promise<UninstallDecision>,
  apply: () => Promise<void> = (): Promise<void> => Promise.resolve(),
): UninstallItem {
  return { id, decide, apply };
}

export class Uninstall {
  private readonly dependencies: UninstallDependencies;
  /** 删账号失败：家目录跟着留下，不留一个没有家目录的账号 */
  private isAccountLeft = false;

  constructor(dependencies: UninstallDependencies) {
    this.dependencies = dependencies;
  }

  private async kindOf(target: string): Promise<EntryKind | undefined> {
    const status = await this.dependencies.inspector.status(target);
    return status?.kind;
  }

  private async isDirectory(target: string): Promise<boolean> {
    return (await this.kindOf(target)) === 'directory';
  }

  private async hasEntries(directory: string): Promise<boolean> {
    const names = await this.dependencies.inspector.list(directory);
    return names.length > 0;
  }

  private async exists(target: string): Promise<boolean> {
    return (await this.dependencies.inspector.status(target)) !== undefined;
  }

  private async asUser(command: string, args: readonly string[]): Promise<void> {
    const result = await this.dependencies.shell.run(command, args);
    if (result.exitCode !== 0) {
      throw new Error(`${command} failed: ${result.stderr.trim()}`);
    }
  }

  private writeTokenItem(): UninstallItem {
    return item('writeToken', async () => {
      if (this.dependencies.isDryRun) {
        return decision('skip', 'write token', 'dryRun');
      }
      const state = await this.dependencies.checkWriteTokens();
      return state === 'live'
        ? decision('fail', 'write token', 'notRevoked')
        : decision('skip', 'write token', state);
    });
  }

  private pushRouteItems(gitConfig: UserGitConfig): UninstallItem[] {
    return PUSH_PREFIXES.map((prefix) => {
      const key = pushRouteKey(prefix);
      return item(
        `pushRoute:${prefix}`,
        async () => {
          const values = await gitConfig.getAll(key);
          return values?.includes(prefix) === true
            ? decision('delete', key, 'own')
            : decision('skip', key, 'absent');
        },
        () => gitConfig.drop(key, exactValuePattern(prefix)),
      );
    });
  }

  /** 安装时 gitconfig 本不存在、现在只剩空白：删掉，回到没有 gitconfig 的状态 */
  private emptyGitconfigItem(file: string): UninstallItem {
    const { paths, shell } = this.dependencies;
    return item(
      'emptyGitconfig',
      async () => {
        const text = (await this.exists(`${paths.gitconfig}${GITCONFIG_ABSENT_SUFFIX}`))
          ? await shell.readText(file)
          : undefined;
        return text?.trim() === ''
          ? decision('delete', paths.gitconfig, 'createdByInstall')
          : decision('skip', paths.gitconfig, 'notEmptyOrPreexisting');
      },
      () => this.asUser('/bin/rm', ['-f', '--', file]),
    );
  }

  /** 备份：.absent 只在 gitconfig 已不存在时删；真备份只在与当前 gitconfig 逐字节相同时删，否则留着 */
  private backupItem(file: string): UninstallItem {
    const { paths, shell } = this.dependencies;
    const absent = `${paths.gitconfig}${GITCONFIG_ABSENT_SUFFIX}`;
    const backup = `${paths.gitconfig}${GITCONFIG_BACKUP_SUFFIX}`;
    let target = backup;
    return item(
      'gitconfigBackup',
      async () => {
        if (await this.exists(absent)) {
          target = absent;
          return (await this.exists(file))
            ? decision('keep', absent, 'gitconfigPresent')
            : decision('delete', absent, 'gitconfigAbsent');
        }
        if (!(await this.exists(backup))) {
          return decision('skip', backup, 'absent');
        }
        const [current, saved] = [await shell.readText(file), await shell.readText(backup)];
        return current !== undefined && current === saved
          ? decision('delete', backup, 'matchesGitconfig')
          : decision('keep', backup, 'gitconfigChanged');
      },
      () => this.asUser('/bin/rm', ['-f', '--', target]),
    );
  }

  private userFileItems(): UninstallItem[] {
    const { paths } = this.dependencies;
    return PROBE_MARKERS.map((name) => {
      const target = path.join(paths.userHome, name);
      return item(
        `probe:${name}`,
        async () =>
          (await this.exists(target))
            ? decision('delete', target, 'own')
            : decision('skip', target, 'absent'),
        () => this.asUser('/bin/rm', ['-f', '--', target]),
      );
    });
  }

  /** 只读令牌：所有账号名下的这一服务都删，直到 security 报没有了 */
  private keychainItem(): UninstallItem {
    const { shell } = this.dependencies;
    return item(
      'keychain',
      async () => {
        const found = await shell.run('/usr/bin/security', [
          'find-generic-password',
          '-s',
          KEYCHAIN_SERVICE,
        ]);
        if (found.exitCode === KEYCHAIN_ITEM_ABSENT) {
          return decision('skip', KEYCHAIN_SERVICE, 'absent');
        }
        return found.exitCode === 0
          ? decision('delete', KEYCHAIN_SERVICE, 'own')
          : decision('fail', KEYCHAIN_SERVICE, `security exit ${String(found.exitCode)}`);
      },
      async () => {
        for (let attempt = 0; attempt < KEYCHAIN_MAX_DELETES; attempt += 1) {
          const result = await shell.run('/usr/bin/security', [
            'delete-generic-password',
            '-s',
            KEYCHAIN_SERVICE,
          ]);
          if (result.exitCode === KEYCHAIN_ITEM_ABSENT) {
            return;
          }
          if (result.exitCode !== 0) {
            throw new Error(`security delete-generic-password exit ${String(result.exitCode)}`);
          }
        }
        throw new Error(`more than ${String(KEYCHAIN_MAX_DELETES)} keychain items`);
      },
    );
  }

  private async readAccount(): Promise<AccountRecord | undefined> {
    const lookup = await this.dependencies.accounts.read(GATEWAY_ACCOUNT.name, READ_KEYS);
    return lookup.kind === 'absent' ? undefined : parseDsclRecord(lookup.text);
  }

  private async accountState(): Promise<AccountState> {
    const record = await this.readAccount();
    if (record === undefined) {
      return { kind: 'absent' };
    }
    return { kind: isOwnAccount(record) ? 'own' : 'foreign' };
  }

  /** 旧版 gg_orphan_home：账号没了、家目录还在，是真目录、属主在系统段、且没有账号用这个 uid */
  private async isOrphanHome(): Promise<boolean> {
    const status = await this.dependencies.inspector.status(this.dependencies.paths.gatewayHome);
    if (status?.kind !== 'directory' || !isSystemUid(status.uid)) {
      return false;
    }
    const used = await this.dependencies.accounts.usedUniqueIds();
    return !used.has(status.uid);
  }

  /** 家目录归本工具：账号是本工具建的，或账号已删而家目录成了孤儿 */
  private async isGatewayHomeOwn(): Promise<boolean> {
    const state = await this.accountState();
    return state.kind === 'own' || (state.kind === 'absent' && (await this.isOrphanHome()));
  }

  private gatewayHomeItems(): UninstallItem[] {
    const { paths, store, inspector } = this.dependencies;
    return GATEWAY_HOME_ENTRIES.map((name) => {
      const target = path.join(paths.gatewayHome, name);
      return item(
        `gatewayHome:${name}`,
        async () => {
          if (!(await this.isDirectory(paths.gatewayHome))) {
            return decision('skip', target, 'absent');
          }
          // 家目录 700：非 root 的 dry-run 进不去，同旧版不可进即跳过
          if (!(await inspector.isExecutable(paths.gatewayHome))) {
            return decision('skip', target, 'unreadable');
          }
          if (!(await this.exists(target))) {
            return decision('skip', target, 'absent');
          }
          return (await this.isGatewayHomeOwn())
            ? decision('delete', target, 'own')
            : decision('skip', target, 'foreignAccount');
        },
        () => store.removeTree(target),
      );
    });
  }

  private sudoersItem(): UninstallItem {
    const { paths, fileSystem, store } = this.dependencies;
    return item(
      'sudoers',
      async () => {
        let text: string;
        try {
          text = await fileSystem.readText(paths.sudoersFile);
        } catch (error) {
          if (error instanceof FileNotFoundError) {
            return decision('skip', paths.sudoersFile, 'absent');
          }
          // 非 root 的 dry-run 读不了 0440 的 sudoers：同旧版不可读即跳过
          if (isPermissionDenied(error)) {
            return decision('skip', paths.sudoersFile, 'unreadable');
          }
          throw error;
        }
        return isOwnSudoers(text)
          ? decision('delete', paths.sudoersFile, 'own')
          : decision('skip', paths.sudoersFile, 'foreign');
      },
      () => store.removeTree(paths.sudoersFile),
    );
  }

  /** PATH 上的链接：只删 readlink 恰为 <入口>/<同名启动器> 的 */
  private linkItems(): UninstallItem[] {
    const { paths, links, store } = this.dependencies;
    return paths.layout.links.map((link) =>
      item(
        `link:${path.basename(link)}`,
        async () => {
          if (isOwnLink(await links.readLink(link), paths.layout.entry, link)) {
            return decision('delete', link, 'own');
          }
          const reason = (await this.exists(link)) ? 'foreign' : 'absent';
          return decision('skip', link, reason);
        },
        () => store.removeTree(link),
      ),
    );
  }

  /** 新布局的链接：指向版本目录父目录下的子目录才算本工具的 */
  private async isReleaseLink(link: string): Promise<boolean> {
    const target = await this.dependencies.links.readLink(link);
    return target !== undefined && path.dirname(target) === this.dependencies.paths.layout.releases;
  }

  /** 旧版布局：入口是真目录，里面有 gitgator-serve 与 conf */
  private async isLegacyEntry(entry: string): Promise<boolean> {
    return (
      (await this.kindOf(path.join(entry, 'gitgator-serve'))) === 'file' &&
      (await this.kindOf(path.join(entry, 'conf'))) === 'file'
    );
  }

  private entryItems(): UninstallItem[] {
    const { paths, store } = this.dependencies;
    const { entry } = paths.layout;
    const next = `${entry}${ENTRY_NEXT_SUFFIX}`;
    return [
      item(
        'entry',
        async () => {
          const kind = await this.kindOf(entry);
          if (kind === undefined) {
            return decision('skip', entry, 'absent');
          }
          if (kind === 'symlink') {
            return (await this.isReleaseLink(entry))
              ? decision('delete', entry, 'own')
              : decision('skip', entry, 'foreign');
          }
          return kind === 'directory' && (await this.isLegacyEntry(entry))
            ? decision('delete', entry, 'legacyLayout')
            : decision('skip', entry, 'foreign');
        },
        () => store.removeTree(entry),
      ),
      item(
        'entryNext',
        async () => {
          if (!(await this.exists(next))) {
            return decision('skip', next, 'absent');
          }
          return (await this.isReleaseLink(next))
            ? decision('delete', next, 'own')
            : decision('skip', next, 'foreign');
        },
        () => store.removeTree(next),
      ),
    ];
  }

  /** 版本目录：只删名字是 <哈希>-<后缀> 或 legacy 的子目录；全是本工具的才连父目录一起删 */
  private async releaseItems(): Promise<UninstallItem[]> {
    const { paths, inspector, store } = this.dependencies;
    const { releases } = paths.layout;
    if (!(await this.isDirectory(releases))) {
      return [item('releases', () => Promise.resolve(decision('skip', releases, 'absent')))];
    }
    const names = await inspector.list(releases);
    const releasesDecision = names.every((name) => isReleaseDirectoryName(name, LEGACY_RELEASE))
      ? decision('delete', releases, 'own')
      : decision('keep', releases, 'foreignEntries');
    const children = names.map((name) => {
      const target = path.join(releases, name);
      return item(
        `release:${name}`,
        () =>
          Promise.resolve(
            isReleaseDirectoryName(name, LEGACY_RELEASE)
              ? decision('delete', target, 'own')
              : decision('skip', target, 'foreign'),
          ),
        () => store.removeTree(target),
      );
    });
    return [
      ...children,
      item(
        'releases',
        () => Promise.resolve(releasesDecision),
        () => store.removeTree(releases),
      ),
    ];
  }

  /** 状态目录：旧版 add 留下的 repos/ 快照不移植，有快照就整个状态目录留给旧版卸载处理（方案 §3.9） */
  private stateItems(): UninstallItem[] {
    const { paths, store } = this.dependencies;
    const { state } = paths.layout;
    const snapshots = path.join(state, 'repos');
    return [
      item(
        'state',
        async () => {
          if (!(await this.isDirectory(state))) {
            return decision('skip', state, 'absent');
          }
          return (await this.hasEntries(snapshots))
            ? decision('keep', state, 'legacySnapshots')
            : decision('delete', state, 'own');
        },
        () => store.removeTree(state),
      ),
    ];
  }

  private logItem(
    id: string,
    directory: string,
    base: string,
    remove: () => Promise<void>,
  ): UninstallItem {
    const { inspector } = this.dependencies;
    return item(
      id,
      async () => {
        if (!(await this.isDirectory(directory))) {
          return decision('skip', directory, 'absent');
        }
        return isOnlyLogFiles(await inspector.list(directory), base)
          ? decision('delete', directory, 'own')
          : decision('skip', directory, 'foreignEntries');
      },
      remove,
    );
  }

  private logItems(): UninstallItem[] {
    const { paths, store } = this.dependencies;
    return [
      this.logItem('pushLog', paths.logDirectory, 'push.jsonl', () =>
        store.removeTree(paths.logDirectory),
      ),
      this.logItem('routeLog', paths.routeLogDirectory, 'route.jsonl', () =>
        this.asUser('/bin/rm', ['-rf', '--', paths.routeLogDirectory]),
      ),
    ];
  }

  private accountItems(): UninstallItem[] {
    const { paths, removal, store } = this.dependencies;
    const name = GATEWAY_ACCOUNT.name;
    return [
      item('canaryRepositories', () =>
        Promise.resolve(decision('skip', 'canary repositories', 'remainOnGithub')),
      ),
      item(
        'gatewayAccount',
        async () => {
          const state = await this.accountState();
          return state.kind === 'own'
            ? decision('delete', name, 'own')
            : decision('skip', name, state.kind);
        },
        async () => {
          try {
            await removal.delete(name);
          } catch (error) {
            this.isAccountLeft = true;
            throw error;
          }
        },
      ),
      item(
        'gatewayHomeDirectory',
        async () => {
          const kind = await this.kindOf(paths.gatewayHome);
          if (kind === undefined) {
            return decision('skip', paths.gatewayHome, 'absent');
          }
          if (kind !== 'directory') {
            return decision('keep', paths.gatewayHome, 'notADirectory');
          }
          if (!(await this.isGatewayHomeOwn())) {
            return decision('skip', paths.gatewayHome, 'foreignAccount');
          }
          return this.isAccountLeft
            ? decision('keep', paths.gatewayHome, 'accountNotDeleted')
            : decision('delete', paths.gatewayHome, 'own');
        },
        () => store.removeTree(paths.gatewayHome),
      ),
    ];
  }

  private purgeItem(): UninstallItem {
    const { paths, isPurge } = this.dependencies;
    const target = paths.userConfigDirectory;
    return item(
      'userConfig',
      async () => {
        if (!(await this.exists(target))) {
          return decision('skip', target, 'absent');
        }
        return isPurge ? decision('delete', target, 'purge') : decision('keep', target, 'noPurge');
      },
      () => this.asUser('/bin/rm', ['-rf', '--', target]),
    );
  }

  /** 前面有失败就不删：删了 PATH 链接、固定入口或版本目录，gitgator uninstall 便没法重跑 */
  private keptForRerun(each: UninstallItem, rows: readonly UninstallReportRow[]): UninstallItem {
    return item(
      each.id,
      async () => {
        const decided = await each.decide();
        return decided.action === 'delete' && hasFailure(rows)
          ? decision('keep', decided.target, 'neededForRerun')
          : decided;
      },
      () => each.apply(),
    );
  }

  /** dry-run 时 gitconfig 改在副本上：返回副本路径与清理函数；真跑直接用原文件 */
  private async workingGitconfig(): Promise<{ file: string; cleanup: () => Promise<void> }> {
    const { isDryRun, paths, shell } = this.dependencies;
    if (!isDryRun) {
      return { file: paths.gitconfig, cleanup: (): Promise<void> => Promise.resolve() };
    }
    const made = await shell.run('/usr/bin/mktemp', ['-d', '-t', 'gg-uninstall']);
    const directory = made.stdout.trim();
    if (directory === '' || made.exitCode !== 0) {
      throw new Error(`mktemp failed: ${made.stderr.trim()}`);
    }
    const file = path.join(directory, 'gitconfig');
    if (await this.exists(paths.gitconfig)) {
      await this.asUser('/bin/cp', ['-p', '--', paths.gitconfig, file]);
    }
    return { file, cleanup: () => this.asUser('/bin/rm', ['-rf', '--', directory]) };
  }

  /** rehearse：dry-run 里也执行（只用于作用在 gitconfig 副本上的项） */
  private async process(
    items: readonly UninstallItem[],
    isRehearsed: boolean,
    rows: UninstallReportRow[],
  ): Promise<void> {
    const shouldApply = !this.dependencies.isDryRun || isRehearsed;
    for (const each of items) {
      let decided: UninstallDecision | undefined;
      try {
        decided = await each.decide();
        if (shouldApply && (decided.action === 'delete' || decided.action === 'restore')) {
          await each.apply();
        }
        rows.push({ id: each.id, ...decided });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        rows.push({ id: each.id, action: 'fail', target: decided?.target ?? '', reason });
      }
    }
  }

  async run(): Promise<readonly UninstallReportRow[]> {
    const { gitConfigFor, readRouteItems } = this.dependencies;
    const rows: UninstallReportRow[] = [];
    await this.process([this.writeTokenItem()], false, rows);
    if (hasFailure(rows)) {
      return rows;
    }
    const working = await this.workingGitconfig();
    try {
      const gitConfig = gitConfigFor(working.file);
      await this.process(
        [
          ...this.pushRouteItems(gitConfig),
          ...readRouteItems(gitConfig, working.file),
          this.emptyGitconfigItem(working.file),
        ],
        true,
        rows,
      );
      await this.process([this.backupItem(working.file), ...this.userFileItems()], false, rows);
    } finally {
      await working.cleanup();
    }
    await this.process(
      [
        this.keychainItem(),
        ...this.gatewayHomeItems(),
        this.sudoersItem(),
        ...this.stateItems(),
        ...this.logItems(),
        ...this.accountItems(),
        this.purgeItem(),
      ],
      false,
      rows,
    );
    const launchers = [
      ...this.linkItems(),
      ...this.entryItems(),
      ...(await this.releaseItems()),
    ].map((each) => this.keptForRerun(each, rows));
    await this.process(launchers, false, rows);
    return rows;
  }
}
