// doctor [--fix]（你的账号，不能是 root）：全量检测，stdout 写报告（JSON；批 4 渲染成文案），有失败退出 1。
// --fix 只在报告里给出按固定顺序排好的修复项（install7 → install5 → readToken）；逐项确认与执行由批 4 的 CLI 做。
// 网关自检经 sudo -n 以网关账号跑（靠 sudoers 的 NOPASSWD 行）；deny 探测与只读令牌检查会真连 GitHub。
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';

import { FetchGithubContents } from '../../adapter/fetch-github-contents.ts';
import { KeychainReadTokenStore } from '../../adapter/keychain-read-token-store.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodeLinkReader } from '../../adapter/node-link-reader.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { ProcessCanaryPush } from '../../adapter/process-canary-push.ts';
import { ProcessUserGitConfig } from '../../adapter/process-user-git-config.ts';
import { Doctor, type CheckResult, type ReadGateResult } from '../../app/doctor.ts';
import { runReadGate } from '../../app/read-gate.ts';
import { readRouteValues } from '../../app/read-token.ts';
import { loadUserConfig } from '../../app/user-config-file.ts';
import { isHealthy } from '../../domain/doctor-check.ts';
import { GATEWAY_ACCOUNT } from '../../domain/gateway-account.ts';
import { formatIdentity } from '../../domain/identity.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';
import { isReadRouteOn } from '../../domain/read-route.ts';
import type { ProcessRunner, RunResult } from '../../port/process-runner.ts';

const GIT = '/usr/bin/git';
const HELPER_LINK = '/usr/local/bin/git-remote-gitgator';
const CHECK_TIMEOUT_MS = 120_000;
const NOT_FOUND = 404;

function now(): Date {
  return new Date();
}

function currentEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

function outputTail(result: RunResult): string {
  return `${result.stdout}${result.stderr}`.trim().split('\n').slice(-3).join('\n');
}

function expandHome(value: string | undefined, home: string): string {
  if (value === undefined || value === '~') {
    return home;
  }
  return value.startsWith('~/') ? path.join(home, value.slice(2)) : value;
}

async function gatewayCheck(runner: ProcessRunner): Promise<CheckResult> {
  const serve = path.join(PRODUCTION_LAYOUT.entry, 'gitgator-serve');
  const result = await runner.run(
    '/usr/bin/sudo',
    ['-n', '-u', GATEWAY_ACCOUNT.name, serve, 'check'],
    {
      cwd: '/',
      env: { PATH: '/usr/bin:/bin' },
      stdin: '',
      timeoutMs: CHECK_TIMEOUT_MS,
    },
  );
  return result.exitCode === 0 ? { ok: true } : { ok: false, detail: outputTail(result) };
}

/** 同旧版 "$0" probe deny：跑同一个 probe 入口 */
async function probeDeny(
  runner: ProcessRunner,
  env: Readonly<Record<string, string>>,
): Promise<CheckResult> {
  const probe = path.join(import.meta.dirname, 'probe.ts');
  const result = await runner.run(process.execPath, [probe, 'deny'], {
    env,
    stdin: '',
    timeoutMs: CHECK_TIMEOUT_MS,
  });
  return result.exitCode === 0 ? { ok: true } : { ok: false, detail: outputTail(result) };
}

async function main(args: readonly string[]): Promise<number> {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--fix')) {
    process.stderr.write('usage: doctor [--fix]\n');
    return 1;
  }
  if (process.getuid?.() === 0) {
    process.stderr.write('[gitgator] doctor runs as you, not root\n');
    return 1;
  }
  const home = userInfo().homedir;
  const fileSystem = new NodeFileSystem();
  const loaded = await loadUserConfig(fileSystem, path.join(home, '.config', 'gitgator', 'config'));
  if (!loaded.ok) {
    process.stderr.write(`[gitgator] doctor refused: ${JSON.stringify(loaded)}\n`);
    return 1;
  }
  const { config } = loaded;
  const runner = new NodeProcessRunner();
  const env = currentEnv();
  const gitConfig = new ProcessUserGitConfig({
    git: GIT,
    file: path.join(home, '.gitconfig'),
    runner,
    prefix: [],
    env,
  });
  const gate = {
    tokens: new KeychainReadTokenStore(PRODUCTION_GATEWAY_CONFIG.security, runner),
    contents: (token: string): FetchGithubContents =>
      new FetchGithubContents({
        apiBase: PRODUCTION_GATEWAY_CONFIG.apiBase,
        token,
        fetchFunction: fetch,
        now,
      }),
    push: new ProcessCanaryPush({
      git: GIT,
      runner,
      identity: config.identity,
      env,
      httpsBase: 'https://github.com/',
      sshBase: 'ssh://git@github.com/',
      workParent: tmpdir(),
      now,
    }),
    now,
  };
  const report = await new Doctor({
    paths: {
      entry: PRODUCTION_LAYOUT.entry,
      helperLink: HELPER_LINK,
      state: PRODUCTION_LAYOUT.state,
      scanRoot: expandHome(config.scanRoot, home),
      routeLog: path.join(home, '.local', 'state', 'gitgator', 'route.jsonl'),
      pushLog: PRODUCTION_GATEWAY_CONFIG.log,
      git: GIT,
    },
    owners: config.owners,
    identity: formatIdentity(config.identity),
    inspector: new NodePathInspector(),
    links: new NodeLinkReader(),
    gitConfig,
    fileSystem,
    runner,
    env,
    gatewayCheck: (): Promise<CheckResult> => gatewayCheck(runner),
    readRouteOk: async (): Promise<boolean> =>
      isReadRouteOn(
        await readRouteValues(gitConfig),
        path.join(PRODUCTION_LAYOUT.entry, 'git-credential-gitgator'),
      ),
    readGate: async (owner): Promise<ReadGateResult> => {
      const verdict = await runReadGate(gate, config, owner);
      if (verdict.ok) {
        return verdict.expiry.state === 'ok'
          ? {
              ok: true,
              expiryDays: verdict.expiry.days,
              expiryDate: verdict.expiry.date.toISOString().slice(0, 10),
            }
          : { ok: true };
      }
      const isNotFound = verdict.reason === 'readFailed' && verdict.status === NOT_FOUND;
      return { ok: false, isNotFound, detail: JSON.stringify(verdict) };
    },
    probeDeny: (): Promise<CheckResult> => probeDeny(runner, env),
    now,
  }).run();
  process.stdout.write(`${JSON.stringify({ ...report, isFixRequested: args[0] === '--fix' })}\n`);
  return isHealthy(report) ? 0 : 1;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`[gitgator] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
