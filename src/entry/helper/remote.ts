// git-remote-gitgator <remote> <原地址> —— 所有推送的分流口（以你的账号运行；全局 gitconfig 的 pushInsteadOf 把推送地址改写成 gitgator::<原地址>）。
// git-remote-gitgator --route <原地址>：只输出「<gateway|pass|refuse>\t<说明>」，不推送（列分流与自检用，和真推送同一判据）。
// 这里是分流与防手滑，不是安全边界：硬边界是你的账号没有 GitHub 写凭据。
// 协议流必须原样留给子进程：stdin 逐字节同步读到命令行末尾，不开 process.stdin 流（流会预读，把后面的 pack 数据吞掉）。
import { Buffer } from 'node:buffer';
import { readSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { parseSshArgv, CommandSshResolver } from '../../adapter/command-ssh-resolver.ts';
import { runWithInheritedStdio } from '../../adapter/inherited-process.ts';
import { JsonlPushLog } from '../../adapter/jsonl-push-log.ts';
import { ProcessLocalGit } from '../../adapter/process-local-git.ts';
import { RemoteHelper, type HelperDecision } from '../../app/remote-helper.ts';
import { parseRemoteUrl, redactRemoteUrl } from '../../domain/remote-url.ts';
import type { Route } from '../../domain/routing.ts';
import type { Catalog } from '../../i18n/catalog.ts';
import { loadInstallation, type Installation } from '../gateway/installation.ts';

const STDIN = 0;
const STDOUT = 1;
const STDERR = 2;
const NEWLINE = 0x0a;
const SERVE = 'gitgator-serve';
const ROUTE_LOG = path.join('.local', 'state', 'gitgator', 'route.jsonl');

function readLine(): string | undefined {
  const byte = Buffer.alloc(1);
  const bytes: number[] = [];
  for (;;) {
    if (readSync(STDIN, byte, 0, 1, null) === 0) {
      return bytes.length === 0 ? undefined : Buffer.from(bytes).toString('utf8');
    }
    if (byte[0] === NEWLINE) {
      return Buffer.from(bytes).toString('utf8');
    }
    bytes.push(byte[0] ?? 0);
  }
}

function describe(route: Route, catalog: Catalog): string {
  switch (route.kind) {
    case 'gateway': {
      return `github.com/${route.repository.owner}/${route.repository.name}`;
    }
    case 'pass': {
      return catalog.helperMessage({
        code: 'passed',
        host: route.remote.host,
        pattern: route.pattern,
      });
    }
    case 'refuse': {
      return catalog.refuseReason(route.reason);
    }
  }
}

function inheritedEnv(): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

/** 你的账号可改的日志，只用来看功能是否正常：分流结果、host、仓路径、拒因（已去 userinfo），不记 URL 原文 */
async function logRoute(
  installation: Installation,
  url: string,
  kind: string,
  reason: string | undefined,
): Promise<void> {
  const remote = parseRemoteUrl(url);
  const repositoryPath = (remote?.path ?? '').replace(/^\//, '').replace(/\.git$/, '');
  const file = path.join(os.homedir(), ROUTE_LOG);
  try {
    await installation.fileSystem.makeDirectory(path.dirname(file));
  } catch {
    // 日志不是判决的一部分：目录建不了就不记
    return;
  }
  const log = new JsonlPushLog(
    file,
    () => new Date(),
    (): void => {
      // 写不了不打扰推送：这份日志只用来看功能是否正常
    },
  );
  await log.append({
    route: kind,
    host: remote?.host ?? '',
    repo: repositoryPath,
    ...(reason === undefined ? {} : { reason }),
  });
}

function newHelper(installation: Installation): RemoteHelper {
  return new RemoteHelper({
    policy: installation.policy,
    localGit: new ProcessLocalGit(installation.config.git, process.cwd(), installation.runner),
    environmentSshCommand: process.env.GIT_SSH_COMMAND,
    defaultSshSource: installation.catalog.helperMessage({ code: 'defaultSshSource' }),
    sshResolverFor: (command) => new CommandSshResolver(command, installation.runner),
    parseSshArgv: (text): readonly string[] | undefined => {
      const argv = parseSshArgv(text);
      return typeof argv === 'string' ? undefined : argv;
    },
  });
}

/** connect 协议：git 发 capabilities，再发 connect <服务>；回空行表示接通，之后 stdin / stdout 就是 pack 流 */
async function bridge(
  installation: Installation,
  helper: RemoteHelper,
  decision: Extract<HelperDecision, { kind: 'route' }>,
  route: Extract<Route, { kind: 'gateway' | 'pass' }>,
): Promise<number> {
  const { catalog } = installation;
  for (let line = readLine(); line !== undefined && line !== ''; line = readLine()) {
    if (line === 'capabilities') {
      writeSync(STDOUT, 'connect\n\n');
      continue;
    }
    if (!line.startsWith('connect ')) {
      continue;
    }
    const connection = helper.connect(route, decision.ssh, line.slice('connect '.length), {
      // sudoers 写的是固定入口下的路径；版本目录的真实路径每次升级都变，拼它 sudo 会拒
      serve: path.join(installation.config.library, SERVE),
      isViaSudo: installation.config.isServeViaSudo,
    });
    if (connection.kind === 'refuse') {
      writeSync(STDERR, catalog.refusalText(catalog.helperMessage(connection.message)));
      return 1;
    }
    writeSync(STDOUT, '\n');
    return runWithInheritedStdio(connection.command, connection.args, {
      cwd: route.kind === 'gateway' ? '/' : process.cwd(),
      env: inheritedEnv(),
    });
  }
  return 0;
}

async function main(args: readonly string[]): Promise<number> {
  const installation = await loadInstallation();
  if (installation === undefined) {
    return 1;
  }
  const { catalog } = installation;
  const helper = newHelper(installation);
  const isRouteOnly = args[0] === '--route';
  const url = args[1] ?? '';
  const decision = await helper.decide(url);
  if (decision.kind === 'notice') {
    const text = catalog.gatewayNotice(decision.notice);
    if (isRouteOnly) {
      writeSync(STDOUT, `refuse\t${text}\n`);
      return 0;
    }
    writeSync(STDERR, catalog.refusal(decision.notice));
    return 1;
  }
  const { route } = decision;
  const info = describe(route, catalog);
  if (isRouteOnly) {
    writeSync(STDOUT, `${route.kind}\t${info}\n`);
    return 0;
  }
  await logRoute(installation, url, route.kind, route.kind === 'refuse' ? info : undefined);
  if (route.kind === 'refuse') {
    writeSync(STDERR, catalog.refusalText(info));
    return 1;
  }
  if (
    route.kind === 'pass' &&
    (route.remote.scheme === 'https' || route.remote.scheme === 'http')
  ) {
    const execPath = await new ProcessLocalGit(
      installation.config.git,
      process.cwd(),
      installation.runner,
    ).execPath();
    return runWithInheritedStdio(path.join(execPath, 'git-remote-https'), [args[0] ?? '', url], {
      cwd: process.cwd(),
      env: inheritedEnv(),
    });
  }
  return bridge(installation, helper, decision, route);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  writeSync(STDERR, `\n[gitgator] ${redactRemoteUrl(message)}\n\n`);
  process.exitCode = 1;
}
