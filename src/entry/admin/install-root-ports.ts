// install 第 4–7 步的生产端口（root 侧，真写）与 admin 入口共用的启动：查账号家目录 → rootSteps 取用例 → 一行 JSON。
// install --dry-run 也从 productionStepPorts 起步，只把写端口换成记录器。
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { DsclAccountDirectory } from '../../adapter/dscl-account-directory.ts';
import { FetchGithubAccount } from '../../adapter/fetch-github-account.ts';
import { FetchGithubApi } from '../../adapter/fetch-github-api.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodeLinkReader } from '../../adapter/node-link-reader.ts';
import { NodeLocalFiles } from '../../adapter/node-local-files.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { StreamCheckLog } from '../../adapter/stream-check-log.ts';
import { ProcessUserGitConfig } from '../../adapter/process-user-git-config.ts';
import { CanaryClient } from '../../app/canary-push.ts';
import { asUserPrefix, invokerHome, UserShell } from '../../app/canary-user.ts';
import { GatewayPolicy } from '../../app/gateway-policy.ts';
import {
  PRODUCTION_INSTALL_LAYOUT,
  rootSteps,
  type InstallStepsLayout,
  type Invoker,
  type StepPorts,
} from '../../app/install-root-steps.ts';
import { formatCheckLine } from '../../domain/check-record.ts';
import { GATEWAY_ACCOUNT } from '../../domain/gateway-account.ts';
import { POLICY_DIRECTORY } from '../../domain/release.ts';
import { selectCatalog } from '../../i18n/catalog.ts';
import type { PushAttempt } from '../../port/canary-push.ts';
import type { CheckLog } from '../../port/check-log.ts';
import type { ProcessRunner } from '../../port/process-runner.ts';

import { fromOutcome, needsRoot, noSuchAccount, type AdminResult } from './admin-main.ts';

/** canary 经网关推送用的 git（与 CLI probe 同一个） */
const CANARY_GIT = '/usr/bin/git';
const SYSTEM_PATH = '/usr/bin:/bin';

export function invokerOf(name: string, home: string): Invoker {
  return { name, home, userConfig: path.join(home, '.config', 'gitgator', 'config') };
}

export function productionStepPorts(
  layout: InstallStepsLayout,
  invoker: Invoker,
  runner: ProcessRunner,
  sudoersNote: (user: string) => string,
  checkLog: CheckLog,
  /** 以你的账号跑命令的前缀：root 侧 sudo -u <你>；install --dry-run 本来就是你，传不经 sudo 的前缀 */
  asUser: readonly string[] = asUserPrefix(invoker.name, invoker.home, layout.entry),
): StepPorts {
  const { gateway } = layout;
  const fileSystem = new NodeFileSystem();
  const shell = new UserShell(runner, asUser);
  return {
    store: new NodeReleaseStore(true),
    accounts: new DsclAccountDirectory(runner),
    inspector: new NodePathInspector(),
    links: new NodeLinkReader(),
    fileSystem,
    files: new NodeLocalFiles(),
    runner,
    gitConfig: new ProcessUserGitConfig({
      git: gateway.git,
      file: path.join(invoker.home, '.gitconfig'),
      runner,
      prefix: asUser,
      env: { PATH: SYSTEM_PATH },
    }),
    accountFor: (token) => new FetchGithubAccount(gateway.apiBase, token, fetch),
    lookupWith: (header) => new FetchGithubApi(gateway.apiBase, header, fileSystem, fetch),
    pushViaGateway: async (canary, identity): Promise<PushAttempt> => {
      const client = new CanaryClient(shell, CANARY_GIT, layout.workParent, () => new Date());
      const result = await client.push(canary, identity);
      return { isPushed: result.isPushed, output: result.output };
    },
    asUser,
    asGateway: [
      '/usr/bin/sudo',
      '-u',
      GATEWAY_ACCOUNT.name,
      '/usr/bin/env',
      '-i',
      `HOME=${gateway.home}`,
      `PATH=${gateway.path}`,
    ],
    sudoersNote,
    checkLog,
  };
}

/** stdin 整段（第 5 步的令牌行） */
export function readStdin(): string {
  return readFileSync(0, 'utf8');
}

/** admin 入口的共同主体：要 root、账号在本机且有家目录，再按入口名跑同一份用例；stdin 过了这些检查才读 */
export async function runInstallStep(
  entry: string,
  invokerName: string,
  args: readonly string[],
  stdin?: () => string,
): Promise<AdminResult> {
  const notRoot = needsRoot();
  if (notRoot !== undefined) {
    return notRoot;
  }
  const runner = new NodeProcessRunner();
  const home = await invokerHome(new DsclAccountDirectory(runner), invokerName);
  if (home === undefined) {
    return noSuchAccount(invokerName);
  }
  const layout = PRODUCTION_INSTALL_LAYOUT;
  const policy = new GatewayPolicy(path.join(layout.entry, POLICY_DIRECTORY), new NodeFileSystem());
  const catalog = selectCatalog(await policy.loadLanguage());
  // 逐项验证以协议行写 stderr：CLI 解析后按界面语言渲染在转圈上方（root 侧不出人话）
  const checkLog = new StreamCheckLog((text) => {
    process.stderr.write(text);
  }, formatCheckLine);
  const invoker = invokerOf(invokerName, home);
  const step = rootSteps(
    layout,
    invoker,
    productionStepPorts(layout, invoker, runner, (user) => catalog.sudoersNote(user), checkLog),
  ).get(entry);
  if (step === undefined) {
    throw new Error(`no install step for ${entry}`);
  }
  return fromOutcome(await step(args, stdin?.()));
}
