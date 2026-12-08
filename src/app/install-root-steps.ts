// install 第 4–7 步 root 用例的唯一装配：admin 入口（真跑，root）与 install --dry-run（本进程，写端口换成记录器）都从这里取用例，
// 两边只差传进来的 StepPorts。参数与 stdin 同 root 入口（不含账号短名）。
import path from 'node:path';

import type { AdminLine } from '../domain/admin-protocol.ts';
import type { GatewayConfig } from '../domain/gateway-config.ts';
import type { GithubRepository } from '../domain/github.ts';
import type { Identity } from '../domain/identity.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../domain/install-layout.ts';
import type { AccountDirectory } from '../port/account-directory.ts';
import type { PushAttempt } from '../port/canary-push.ts';
import type { CheckLog } from '../port/check-log.ts';
import type { FileSystem } from '../port/file-system.ts';
import type { GithubAccount } from '../port/github-account.ts';
import type { GithubApi } from '../port/github-api.ts';
import type { LinkReader } from '../port/link-reader.ts';
import type { LocalFiles } from '../port/local-files.ts';
import type { PathInspector } from '../port/path-inspector.ts';
import type { ProcessRunner } from '../port/process-runner.ts';
import type { ReleaseStore } from '../port/release-store.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';

import { readUserConfig, UserShell } from './canary-user.ts';
import type { RootStep } from './install-flow.ts';
import { InstallStepFive } from './install-step-five.ts';
import { InstallStepFour } from './install-step-four.ts';
import { InstallStepSeven } from './install-step-seven.ts';
import { InstallStepSix } from './install-step-six.ts';

/** install 用到的固定位置；测试换成临时目录 */
export interface InstallStepsLayout {
  readonly entry: string;
  readonly state: string;
  readonly sudoersFile: string;
  readonly logDirectory: string;
  /** PATH 上的链接，各指 <entry>/<同名启动器> */
  readonly links: readonly string[];
  readonly credentialHelper: string;
  readonly workParent: string;
  readonly gateway: GatewayConfig;
}

export const PRODUCTION_INSTALL_LAYOUT: InstallStepsLayout = {
  entry: PRODUCTION_LAYOUT.entry,
  state: PRODUCTION_LAYOUT.state,
  sudoersFile: '/etc/sudoers.d/gitgator',
  logDirectory: '/var/log/gitgator',
  links: PRODUCTION_LAYOUT.links,
  credentialHelper: path.join(PRODUCTION_LAYOUT.entry, 'git-credential-gitgator'),
  workParent: '/private/tmp',
  gateway: PRODUCTION_GATEWAY_CONFIG,
};

/** 你的账号：短名、家目录、配置文件 */
export interface Invoker {
  readonly name: string;
  readonly home: string;
  readonly userConfig: string;
}

/** root 用例的依赖；dry-run 时写能力全部是记录器 */
export interface StepPorts {
  readonly store: ReleaseStore;
  readonly accounts: AccountDirectory;
  readonly inspector: PathInspector;
  readonly links: LinkReader;
  readonly fileSystem: FileSystem;
  readonly files: LocalFiles;
  readonly runner: ProcessRunner;
  readonly gitConfig: UserGitConfig;
  readonly accountFor: (token: string) => GithubAccount;
  readonly lookupWith: (authHeaderFile: string) => GithubApi;
  readonly pushViaGateway: (canary: GithubRepository, identity: Identity) => Promise<PushAttempt>;
  readonly asUser: readonly string[];
  readonly asGateway: readonly string[];
  readonly sudoersNote: (user: string) => string;
  /** 各步逐项验证记录的去处：root 入口写 stderr，dry-run 写终端 */
  readonly checkLog: CheckLog;
}

function now(): Date {
  return new Date();
}

/** 第 4–7 步 admin 入口的用例，按入口名 */
export function rootSteps(
  layout: InstallStepsLayout,
  invoker: Invoker,
  ports: StepPorts,
): ReadonlyMap<string, RootStep> {
  const { gateway } = layout;
  const { inspector } = ports;
  const shell = new UserShell(ports.runner, ports.asUser);
  const stepSix = async (args: readonly string[]): Promise<AdminLine> => {
    const read = await readUserConfig(shell, invoker.userConfig);
    if (!read.ok || !read.parsed.ok) {
      return { kind: 'refused', issue: { code: 'configUnreadable', file: invoker.userConfig } };
    }
    const { config } = read.parsed;
    const step = new InstallStepSix({
      config,
      state: layout.state,
      home: invoker.home,
      credentialHelper: layout.credentialHelper,
      security: gateway.security,
      files: ports.files,
      inspector,
      gitConfig: ports.gitConfig,
      shell,
      pushViaGateway: (canary): Promise<PushAttempt> =>
        ports.pushViaGateway(canary, config.identity),
      checkLog: ports.checkLog,
      now,
    });
    return args[0] === 'finish' ? step.finish() : step.prepare();
  };
  return new Map<string, RootStep>([
    [
      'install-step-four.ts',
      (): Promise<AdminLine> =>
        new InstallStepFour({
          paths: {
            entry: layout.entry,
            sudoersFile: layout.sudoersFile,
            logDirectory: layout.logDirectory,
            state: layout.state,
            home: gateway.home,
            git: gateway.git,
            gitPath: gateway.path,
          },
          accounts: ports.accounts,
          inspector,
          fileSystem: ports.fileSystem,
          store: ports.store,
          runner: ports.runner,
          asGateway: ports.asGateway,
          sudoersNote: ports.sudoersNote,
          checkLog: ports.checkLog,
          now,
        }).run(invoker.name),
    ],
    [
      'install-step-five.ts',
      (_args, stdin = ''): Promise<AdminLine> => {
        const [line = ''] = stdin.split('\n', 1);
        const token = line.trim();
        return new InstallStepFive({
          paths: {
            state: layout.state,
            home: gateway.home,
            userConfig: invoker.userConfig,
            workParent: layout.workParent,
            userGit: gateway.git,
          },
          store: ports.store,
          inspector,
          runner: ports.runner,
          asUser: ports.asUser,
          accountFor: ports.accountFor,
          lookupWith: ports.lookupWith,
          checkLog: ports.checkLog,
          now,
        }).run(token === '' ? undefined : token);
      },
    ],
    ['install-step-six.ts', stepSix],
    [
      'install-step-seven.ts',
      (): Promise<AdminLine> =>
        new InstallStepSeven({
          paths: {
            entry: layout.entry,
            links: layout.links,
            state: layout.state,
            userHome: invoker.home,
            gitconfig: path.join(invoker.home, '.gitconfig'),
            userConfig: invoker.userConfig,
            upstreamBase: gateway.upstreamBase,
            git: gateway.git,
          },
          inspector,
          links: ports.links,
          store: ports.store,
          shell,
          gitConfig: ports.gitConfig,
          checkLog: ports.checkLog,
          now,
        }).run(),
    ],
  ]);
}
