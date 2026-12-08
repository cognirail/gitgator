// 装机第 4 步（root，在首次 activate 之后）：网关账号与家目录 → sudoers → 网关账号自己的 credential helper
// → 推送日志目录 → 完成标记。重跑只修这几处配置，从不重装网关版本：改规则只走 update + activate。
import path from 'node:path';

import {
  accountAttributes,
  GATEWAY_ACCOUNT,
  isOwnAccount,
  parseDsclRecord,
  parseDsclValues,
  pickUniqueId,
  type AccountRecord,
} from '../domain/gateway-account.ts';
import type { StepFourIssue } from '../domain/admin-issue.ts';
import { isOwnSudoers, isSudoersUsername, renderSudoers } from '../domain/sudoers.ts';
import type { AccountDirectory } from '../port/account-directory.ts';
import type { CheckLog } from '../port/check-log.ts';
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import type { ProcessRunner } from '../port/process-runner.ts';
import type { ReleaseStore } from '../port/release-store.ts';

import { Checks } from './checks.ts';

const READ_KEYS = ['RealName', 'NFSHomeDirectory', 'UserShell', 'UniqueID', 'IsHidden'] as const;
const PRIVATE_DIRECTORY = 0o700;
const SHARED_DIRECTORY = 0o755;
const SUDOERS_MODE = 0o440;
const MARKER_MODE = 0o644;
const COMMAND_TIMEOUT_MS = 30_000;
const VISUDO = '/usr/sbin/visudo';
const STAGE_MARKER = 'stage4';

export interface StepFourPaths {
  /** 固定入口：sudoers 里写它下面的 gitgator-serve */
  readonly entry: string;
  /** /etc/sudoers.d/gitgator */
  readonly sudoersFile: string;
  /** /var/log/gitgator */
  readonly logDirectory: string;
  /** /var/db/gitgator：完成标记写在这里 */
  readonly state: string;
  /** 网关账号的家目录（生产 /Users/gitgator） */
  readonly home: string;
  readonly git: string;
  readonly gitPath: string;
}

export type StepFourOutcome =
  | { readonly kind: 'done'; readonly isAccountCreated: boolean; readonly uniqueId: number }
  | { readonly kind: 'refused'; readonly issue: StepFourIssue };

export interface StepFourDependencies {
  readonly paths: StepFourPaths;
  readonly accounts: AccountDirectory;
  readonly inspector: PathInspector;
  readonly fileSystem: FileSystem;
  readonly store: ReleaseStore;
  readonly runner: ProcessRunner;
  /** 以网关账号、干净环境执行命令的前缀（生产：sudo -u gitgator env -i HOME= PATH=） */
  readonly asGateway: readonly string[];
  /** sudoers 首行标记后的说明（已按语言渲染） */
  readonly sudoersNote: (user: string) => string;
  /** 每项验证结束各记一条（给人看的进度） */
  readonly checkLog: CheckLog;
  readonly now: () => Date;
}

class Refusal extends Error {
  readonly issue: StepFourIssue;

  constructor(issue: StepFourIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

export class InstallStepFour {
  private readonly dependencies: StepFourDependencies;
  private readonly checks: Checks;

  constructor(dependencies: StepFourDependencies) {
    this.dependencies = dependencies;
    this.checks = new Checks(dependencies.checkLog, dependencies.now);
  }

  private async readAccount(): Promise<AccountRecord | undefined> {
    const lookup = await this.dependencies.accounts.read(GATEWAY_ACCOUNT.name, READ_KEYS);
    return lookup.kind === 'absent' ? undefined : parseDsclRecord(lookup.text);
  }

  /** 新建：家目录必须还不存在；每个属性写完读回核对 */
  private async createAccount(): Promise<number> {
    const { accounts, inspector, store, paths } = this.dependencies;
    if ((await inspector.status(paths.home)) !== undefined) {
      throw new Refusal({ code: 'homeExists', home: paths.home });
    }
    const uniqueId = pickUniqueId(await accounts.usedUniqueIds());
    if (uniqueId === undefined) {
      throw new Refusal({ code: 'noFreeUniqueId' });
    }
    await accounts.create(GATEWAY_ACCOUNT.name);
    for (const [key, value] of accountAttributes(uniqueId)) {
      await accounts.set(GATEWAY_ACCOUNT.name, key, value);
      const lookup = await accounts.read(GATEWAY_ACCOUNT.name, [key]);
      const echoed = lookup.kind === 'present' ? parseDsclValues(lookup.text).get(key) : undefined;
      if (echoed !== value) {
        throw new Refusal({ code: 'attributeMismatch', key });
      }
    }
    await accounts.set(GATEWAY_ACCOUNT.name, 'Password', '*');
    await store.makeDirectory(paths.home, PRIVATE_DIRECTORY);
    await store.setOwner(paths.home, uniqueId, GATEWAY_ACCOUNT.primaryGroup);
    return uniqueId;
  }

  /** 家目录：真目录（不是链接）、属主是网关账号、权限恰为 700 */
  private async checkHome(uniqueId: number): Promise<void> {
    const { inspector, paths } = this.dependencies;
    const status = await inspector.status(paths.home);
    if (
      status?.kind !== 'directory' ||
      status.uid !== uniqueId ||
      status.mode !== PRIVATE_DIRECTORY
    ) {
      throw new Refusal({ code: 'homeUnexpected', home: paths.home });
    }
  }

  private async ensureAccount(): Promise<{ uniqueId: number; isAccountCreated: boolean }> {
    const existing = await this.readAccount();
    if (existing === undefined) {
      const uniqueId = await this.createAccount();
      const created = await this.readAccount();
      if (created === undefined || !isOwnAccount(created)) {
        throw new Refusal({ code: 'foreignAccount' });
      }
      return { uniqueId, isAccountCreated: true };
    }
    if (!isOwnAccount(existing)) {
      throw new Refusal({ code: 'foreignAccount' });
    }
    return { uniqueId: Number(existing.uniqueId), isAccountCreated: false };
  }

  private async readExistingSudoers(): Promise<string | undefined> {
    try {
      return await this.dependencies.fileSystem.readText(this.dependencies.paths.sudoersFile);
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        return undefined;
      }
      throw new Error(`cannot read ${this.dependencies.paths.sudoersFile}`, { cause: error });
    }
  }

  /** 不是本工具写的不覆盖；临时文件放同目录、名字带点（sudo 的 includedir 跳过带点的文件），visudo 过了才 rename */
  private async writeSudoers(user: string): Promise<void> {
    const { paths, store, runner, sudoersNote } = this.dependencies;
    const existing = await this.readExistingSudoers();
    if (existing !== undefined && !isOwnSudoers(existing)) {
      throw new Refusal({ code: 'foreignSudoers', file: paths.sudoersFile });
    }
    const serve = path.join(paths.entry, 'gitgator-serve');
    const text = renderSudoers(user, serve, sudoersNote(user));
    const temporary = path.join(
      path.dirname(paths.sudoersFile),
      `.${path.basename(paths.sudoersFile)}.tmp`,
    );
    await store.writeFile(temporary, text, SUDOERS_MODE);
    await store.setRootOwner(temporary);
    const checked = await runner.run(VISUDO, ['-c', '-q', '-f', temporary], {
      env: { PATH: '/usr/bin:/bin' },
      timeoutMs: COMMAND_TIMEOUT_MS,
      stdin: '',
    });
    if (checked.exitCode !== 0) {
      await store.removeTree(temporary);
      throw new Refusal({ code: 'sudoersInvalid', detail: checked.stderr.trim() });
    }
    await store.rename(temporary, paths.sudoersFile);
  }

  /** 网关账号的全局 gitconfig：只用 store 读写令牌文件，清掉其他 helper */
  private async configureCredentialHelper(): Promise<void> {
    const { runner, asGateway, paths } = this.dependencies;
    const [command, ...prefix] = asGateway;
    if (command === undefined) {
      throw new Error('asGateway prefix is empty');
    }
    const store = `store --file=${path.join(paths.home, '.git-credentials')}`;
    for (const args of [
      ['config', '--global', '--replace-all', 'credential.helper', ''],
      ['config', '--global', '--add', 'credential.helper', store],
    ]) {
      const result = await runner.run(command, [...prefix, paths.git, ...args], {
        cwd: '/',
        timeoutMs: COMMAND_TIMEOUT_MS,
        stdin: '',
      });
      if (result.exitCode !== 0) {
        throw new Refusal({ code: 'credentialHelperFailed', detail: result.stderr.trim() });
      }
    }
  }

  private async prepareLogDirectory(uniqueId: number): Promise<void> {
    const { store, paths } = this.dependencies;
    await store.makeDirectory(paths.logDirectory, SHARED_DIRECTORY);
    await store.setOwner(paths.logDirectory, uniqueId, GATEWAY_ACCOUNT.primaryGroup);
  }

  async run(invoker: string): Promise<StepFourOutcome> {
    const { inspector, store, paths, now } = this.dependencies;
    const { checks } = this;
    try {
      await checks.run({ key: 'invokerName', user: invoker }, () => {
        if (!isSudoersUsername(invoker)) {
          throw new Refusal({ code: 'badInvoker', user: invoker });
        }
        return Promise.resolve();
      });
      await checks.run({ key: 'entryInstalled', entry: paths.entry }, async () => {
        if ((await inspector.realPath(path.join(paths.entry, 'gitgator-serve'))) === undefined) {
          throw new Refusal({ code: 'entryMissing', entry: paths.entry });
        }
      });
      const { uniqueId, isAccountCreated } = await checks.run({ key: 'gatewayAccount' }, () =>
        this.ensureAccount(),
      );
      await checks.run({ key: 'gatewayHome', home: paths.home }, () => this.checkHome(uniqueId));
      await checks.run({ key: 'sudoers', file: paths.sudoersFile }, () =>
        this.writeSudoers(invoker),
      );
      await checks.run({ key: 'credentialHelper' }, () => this.configureCredentialHelper());
      await checks.run({ key: 'logDirectory', path: paths.logDirectory }, () =>
        this.prepareLogDirectory(uniqueId),
      );
      await checks.run({ key: 'stageMarker', stage: 4 }, async () => {
        await store.makeDirectory(paths.state, SHARED_DIRECTORY);
        await store.writeFile(
          path.join(paths.state, STAGE_MARKER),
          `${now().toISOString()}\n`,
          MARKER_MODE,
        );
      });
      return { kind: 'done', isAccountCreated, uniqueId };
    } catch (error) {
      if (error instanceof Refusal) {
        return { kind: 'refused', issue: error.issue };
      }
      throw error;
    }
  }
}
