// uninstall <你的账号短名> [--dry-run] [--purge]：真跑要 root（由你在自己的终端以 sudo -k /usr/bin/env -i <node> <本文件> … 启动），
// --dry-run 可以你自己跑（不经 sudo，以你的账号直接执行）。stdout 写逐项报告（JSON；批 4 渲染成文案），有失败退出 1。
// 写令牌撤销的确认页（旧版 open 设置页并等回车）由批 4 的 CLI 在调用本入口前做；这里只核对令牌已撤销。
import { userInfo } from 'node:os';
import path from 'node:path';

import { DsclAccountDirectory } from '../../adapter/dscl-account-directory.ts';
import { DsclAccountRemoval } from '../../adapter/dscl-account-removal.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodeLinkReader } from '../../adapter/node-link-reader.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { ProcessUserGitConfig } from '../../adapter/process-user-git-config.ts';
import { asUserPrefix, invokerHome, UserShell } from '../../app/canary-user.ts';
import { readRouteUninstallItems } from '../../app/read-route-uninstall.ts';
import { Uninstall, type WriteTokenState } from '../../app/uninstall.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';
import { hasFailure } from '../../domain/uninstall-plan.ts';
import type { ReleaseStore } from '../../port/release-store.ts';

const HELPER_LINK = '/usr/local/bin/git-remote-gitgator';
const SUDOERS_FILE = '/etc/sudoers.d/gitgator';
const LOG_DIRECTORY = '/var/log/gitgator';
const GIT = '/usr/bin/git';
const UNAUTHORIZED = 401;
const API_TIMEOUT_MS = 20_000;

/** 网关账号里待确认撤销的写令牌请求头：.gh-auth-header 与 pending-revoke/*.header（只认普通文件） */
async function writeTokenHeaders(store: ReleaseStore, home: string): Promise<string[]> {
  const pending = path.join(home, 'pending-revoke');
  const pendingNames = await store.list(pending);
  const candidates = [
    path.join(home, '.gh-auth-header'),
    ...pendingNames
      .filter((name) => name.endsWith('.header'))
      .map((name) => path.join(pending, name)),
  ];
  const headers: string[] = [];
  for (const file of candidates) {
    if ((await store.kind(file)) === 'file') {
      headers.push(new TextDecoder().decode(await store.readRegularFile(file)));
    }
  }
  return headers;
}

/** 每个请求头调一次 /user，都回 401 才算撤销；网络错误也算没确认（令牌内容只在内存里，不输出） */
async function checkWriteTokens(store: ReleaseStore, home: string): Promise<WriteTokenState> {
  const headers = await writeTokenHeaders(store, home);
  if (headers.length === 0) {
    return 'none';
  }
  for (const text of headers) {
    const [line = ''] = text.split('\n', 1);
    const colon = line.indexOf(':');
    try {
      const response = await fetch(`${PRODUCTION_GATEWAY_CONFIG.apiBase}/user`, {
        headers: { [line.slice(0, colon).trim()]: line.slice(colon + 1).trim() },
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      });
      if (response.status !== UNAUTHORIZED) {
        return 'live';
      }
    } catch {
      return 'live';
    }
  }
  return 'revoked';
}

async function main(args: readonly string[]): Promise<number> {
  const [invoker, ...flags] = args;
  const isDryRun = flags.includes('--dry-run');
  const isPurge = flags.includes('--purge');
  if (invoker === undefined || flags.some((flag) => flag !== '--dry-run' && flag !== '--purge')) {
    process.stderr.write('usage: uninstall <your short user name> [--dry-run] [--purge]\n');
    return 1;
  }
  const isRoot = process.getuid?.() === 0;
  if (!isRoot && !isDryRun) {
    process.stderr.write(
      '[gitgator] uninstall must run as root (sudo); --dry-run can run as you\n',
    );
    return 1;
  }
  if (!isRoot && invoker !== userInfo().username) {
    process.stderr.write('[gitgator] uninstall --dry-run as yourself takes your own short name\n');
    return 1;
  }
  const runner = new NodeProcessRunner();
  const accounts = new DsclAccountDirectory(runner);
  const home = await invokerHome(accounts, invoker);
  if (home === undefined) {
    process.stderr.write(`[gitgator] no such local account: ${JSON.stringify(invoker)}\n`);
    return 1;
  }
  const asUser = isRoot
    ? asUserPrefix(invoker, home, PRODUCTION_LAYOUT.entry)
    : ['/usr/bin/env', '-i', `HOME=${home}`, 'PATH=/usr/bin:/bin'];
  const store = new NodeReleaseStore(isRoot);
  const gatewayHome = PRODUCTION_GATEWAY_CONFIG.home;
  const gitconfig = path.join(home, '.gitconfig');
  const shell = new UserShell(runner, asUser);
  const rows = await new Uninstall({
    paths: {
      layout: PRODUCTION_LAYOUT,
      helperLink: HELPER_LINK,
      sudoersFile: SUDOERS_FILE,
      logDirectory: LOG_DIRECTORY,
      gatewayHome,
      userHome: home,
      gitconfig,
      routeLogDirectory: path.join(home, '.local', 'state', 'gitgator'),
      userConfigDirectory: path.join(home, '.config', 'gitgator'),
    },
    isDryRun,
    isPurge,
    inspector: new NodePathInspector(),
    links: new NodeLinkReader(),
    store,
    fileSystem: new NodeFileSystem(),
    shell,
    gitConfigFor: (file): ProcessUserGitConfig =>
      new ProcessUserGitConfig({
        git: GIT,
        file,
        runner,
        prefix: asUser,
        env: { PATH: '/usr/bin:/bin' },
      }),
    readRouteItems: readRouteUninstallItems({
      gitconfig,
      credentialHelper: path.join(PRODUCTION_LAYOUT.entry, 'git-credential-gitgator'),
      shell,
      isDryRun,
    }),
    accounts,
    removal: new DsclAccountRemoval(runner),
    checkWriteTokens: (): Promise<WriteTokenState> => checkWriteTokens(store, gatewayHome),
  }).run();
  process.stdout.write(`${JSON.stringify({ isDryRun, rows })}\n`);
  return hasFailure(rows) ? 1 : 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`[gitgator] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
