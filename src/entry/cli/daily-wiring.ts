// DailyPorts 的生产实现：全部以你的账号在本进程跑（接线取自原 entry/admin/{update,doctor,probe,read-token}.ts）。
// 网关自检与可见性经 sudo -n 以网关账号跑（sudoers 的 NOPASSWD 行）；deny 探测、只读令牌检查会真连 GitHub。
// probe 与 read-token 的写只经 UserWrites：真跑接生产 adapter，install --dry-run 传记录器，两边走同一份接线。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { FetchGithubContents } from '../../adapter/fetch-github-contents.ts';
import { FetchPackageRegistry } from '../../adapter/fetch-package-registry.ts';
import { KeychainReadTokenStore } from '../../adapter/keychain-read-token-store.ts';
import { KeychainReadTokenWriter } from '../../adapter/keychain-read-token-writer.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodeLinkReader } from '../../adapter/node-link-reader.ts';
import { NodeLocalFiles } from '../../adapter/node-local-files.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { ProcessCanaryPush } from '../../adapter/process-canary-push.ts';
import { ProcessUserGitConfig } from '../../adapter/process-user-git-config.ts';
import { StreamCheckLog } from '../../adapter/stream-check-log.ts';
import { CanaryClient } from '../../app/canary-push.ts';
import { UserShell } from '../../app/canary-user.ts';
import { Doctor, type CheckResult, type ReadGateResult } from '../../app/doctor.ts';
import { Probe } from '../../app/probe.ts';
import { runReadGate, type ReadGateDependencies } from '../../app/read-gate.ts';
import { ReadTokenSetup, readRouteValues } from '../../app/read-token.ts';
import { GitReleaseSource } from '../../app/git-release-source.ts';
import { InstalledReleaseSource } from '../../app/installed-release-source.ts';
import { PackageReleaseSource } from '../../app/package-release-source.ts';
import type { ReleaseSource } from '../../app/release-source.ts';
import { ReleaseUpdate } from '../../app/release-update.ts';
import { loadUserConfig } from '../../app/user-config-file.ts';
import { parseAdminLine } from '../../domain/admin-protocol.ts';
import { withSourceLine, type UserConfig } from '../../domain/config.ts';
import { GATEWAY_ACCOUNT } from '../../domain/gateway-account.ts';
import { GITHUB_HOST } from '../../domain/github.ts';
import { formatIdentity } from '../../domain/identity.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';
import { isNodeArchitecture, isPinnedArchive, nodeArchive } from '../../domain/node-runtime.ts';
import { isReadRouteOn } from '../../domain/read-route.ts';
import { NPM_REGISTRY, POLICY_DIRECTORY, RELEASE_STATE_FILE } from '../../domain/release.ts';
import { selectAdminCatalog } from '../../i18n/admin-catalog.ts';
import type { PushAttempt } from '../../port/canary-push.ts';
import type { GithubContents } from '../../port/github-contents.ts';
import type { LocalFiles } from '../../port/local-files.ts';
import type { ProcessRunner, RunResult } from '../../port/process-runner.ts';

import type { CliContext } from './context.ts';
import { readOrEmpty, type DailyPorts, type StageSpec } from './daily-ports.ts';
import { ownAdminEntry, sourceCheckout } from './source-checkout.ts';
import { formatCheckRecord } from './render-check-rows.ts';

/** probe 与 read-token 带写能力的端口；runner 也跑它们的只读命令（记录器放行只读、记下其余） */
export interface UserWrites {
  readonly runner: ProcessRunner;
  readonly files: LocalFiles;
  readonly contents: (token: string) => GithubContents;
}
const UNINSTALL_ENTRY = ownAdminEntry('uninstall');
const GIT = '/usr/bin/git';
const GH_PATHS = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'] as const;
const SERVE = path.join(PRODUCTION_LAYOUT.entry, 'gitgator-serve');
const CREDENTIAL_HELPER = path.join(PRODUCTION_LAYOUT.entry, 'git-credential-gitgator');
const SYSTEM_PATH = '/usr/bin:/bin';
const DOWNLOAD_TIMEOUT_MS = 300_000;
const CHECK_TIMEOUT_MS = 120_000;
const SHORT_TIMEOUT_MS = 10_000;
/** 你的配置文件：只给你自己读写 */
const CONFIG_FILE_MODE = 0o600;
const NOT_FOUND = 404;

function now(): Date {
  return new Date();
}

function localDate(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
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

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`download ${url} failed: HTTP ${String(response.status)}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * node 官方包先看 ~/Library/Caches/gitgator 里有没有钉值相符的副本，有就不下载；没有或不符才下载，
 * 相符再存进缓存。信任只来自源码里的 sha256 钉值，缓存被改了只会退回下载。
 */
function cachedDownload(
  home: string,
  isPinned: (content: Uint8Array) => boolean,
): (url: string) => Promise<Uint8Array> {
  return async (url) => {
    const cached = path.join(
      home,
      'Library',
      'Caches',
      'gitgator',
      path.basename(new URL(url).pathname),
    );
    try {
      const content = new Uint8Array(await readFile(cached));
      if (isPinned(content)) {
        return content;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error(`read node archive cache ${cached}`, { cause: error });
      }
    }
    const content = await download(url);
    if (isPinned(content)) {
      await mkdir(path.dirname(cached), { recursive: true, mode: 0o700 });
      await writeFile(cached, content, { mode: 0o600 });
    }
    return content;
  };
}

/** gh auth token（两个常见位置），没有就 GH_TOKEN，再没有 GITHUB_TOKEN（同旧版；空值不算） */
async function ghToken(
  runner: ProcessRunner,
  env: Readonly<Record<string, string>>,
): Promise<string | undefined> {
  const inspector = new NodePathInspector();
  for (const gh of GH_PATHS) {
    if (await inspector.isExecutable(gh)) {
      const result = await runner.run(gh, ['auth', 'token'], {
        env,
        stdin: '',
        timeoutMs: SHORT_TIMEOUT_MS,
      });
      const token = result.stdout.trim();
      if (token !== '' && result.exitCode === 0) {
        return token;
      }
    }
  }
  return [env.GH_TOKEN, env.GITHUB_TOKEN].find((token) => token !== undefined && token !== '');
}

function contentsFor(token: string): FetchGithubContents {
  return new FetchGithubContents({
    apiBase: PRODUCTION_GATEWAY_CONFIG.apiBase,
    token,
    fetchFunction: fetch,
    now,
  });
}

export function productionWrites(context: CliContext): UserWrites {
  return { runner: context.runner, files: new NodeLocalFiles(), contents: contentsFor };
}

function directPush(
  context: CliContext,
  writes: UserWrites,
  config: UserConfig,
): ProcessCanaryPush {
  return new ProcessCanaryPush({
    git: GIT,
    runner: writes.runner,
    identity: config.identity,
    env: context.env,
    httpsBase: `https://${GITHUB_HOST}/`,
    sshBase: `ssh://git@${GITHUB_HOST}/`,
    workParent: tmpdir(),
    now,
  });
}

function gateFor(
  context: CliContext,
  writes: UserWrites,
  config: UserConfig,
): ReadGateDependencies {
  return {
    tokens: new KeychainReadTokenStore(PRODUCTION_GATEWAY_CONFIG.security, writes.runner),
    contents: writes.contents,
    push: directPush(context, writes, config),
    now,
  };
}

function gitConfigFor(context: CliContext, runner: ProcessRunner): ProcessUserGitConfig {
  return new ProcessUserGitConfig({
    git: GIT,
    file: path.join(context.home, '.gitconfig'),
    runner,
    prefix: [],
    env: context.env,
  });
}

function asGateway(context: CliContext, args: readonly string[]): Promise<RunResult> {
  return context.runner.run('/usr/bin/sudo', ['-n', '-u', GATEWAY_ACCOUNT.name, SERVE, ...args], {
    cwd: '/',
    env: { PATH: SYSTEM_PATH },
    stdin: '',
    timeoutMs: CHECK_TIMEOUT_MS,
  });
}

async function gatewayCheck(context: CliContext): Promise<CheckResult> {
  const result = await asGateway(context, ['check']);
  return result.exitCode === 0 ? { ok: true } : { ok: false, detail: outputTail(result) };
}

function probe(context: CliContext, writes: UserWrites): DailyPorts['probe'] {
  return (config, want, options) => {
    const push = directPush(context, writes, config);
    // 经网关推：PATH 前置固定入口让 git 找到 git-remote-gitgator；其余环境沿用你的
    const shell = new UserShell(writes.runner, [
      '/usr/bin/env',
      `PATH=${PRODUCTION_LAYOUT.entry}:${context.env.PATH ?? SYSTEM_PATH}`,
    ]);
    const client = new CanaryClient(shell, GIT, tmpdir(), now);
    return new Probe({
      config,
      home: context.home,
      files: writes.files,
      push,
      ghToken: () => ghToken(writes.runner, context.env),
      contents: writes.contents,
      gate: gateFor(context, writes, config),
      pushViaGateway: async (canary): Promise<PushAttempt> => {
        const result = await client.push(canary, config.identity);
        return { isPushed: result.isPushed, output: result.output };
      },
      now,
    }).run(want, options);
  };
}

function readToken(context: CliContext, writes: UserWrites): DailyPorts['readToken'] {
  return (config, askToken) =>
    new ReadTokenSetup({
      config,
      home: context.home,
      state: PRODUCTION_LAYOUT.state,
      credentialHelper: CREDENTIAL_HELPER,
      gitConfig: gitConfigFor(context, writes.runner),
      files: writes.files,
      keychain: new KeychainReadTokenWriter(PRODUCTION_GATEWAY_CONFIG.security, writes.runner),
      gate: gateFor(context, writes, config),
      askToken,
    }).run();
}

function doctor(context: CliContext, ports: () => DailyPorts): DailyPorts['doctor'] {
  return (config) => {
    const gitConfig = gitConfigFor(context, context.runner);
    const gate = gateFor(context, productionWrites(context), config);
    return new Doctor({
      paths: {
        entry: PRODUCTION_LAYOUT.entry,
        links: PRODUCTION_LAYOUT.links,
        state: PRODUCTION_LAYOUT.state,
        scanRoot: expandHome(config.scanRoot, context.home),
        routeLog: ports().paths.routeLog,
        pushLog: PRODUCTION_GATEWAY_CONFIG.log,
        git: GIT,
      },
      owners: config.owners,
      identity: formatIdentity(config.identity),
      inspector: new NodePathInspector(),
      links: new NodeLinkReader(),
      gitConfig,
      fileSystem: new NodeFileSystem(),
      runner: context.runner,
      env: context.env,
      gatewayCheck: () => gatewayCheck(context),
      readRouteOk: async () => isReadRouteOn(await readRouteValues(gitConfig), CREDENTIAL_HELPER),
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
      // 逐项结果实时写到终端：doctor 要碰 GitHub，几项加起来要好几秒
      checkLog: new StreamCheckLog(context.write, (record) =>
        formatCheckRecord(selectAdminCatalog(context.language), record),
      ),
      // 同旧版 "$0" probe deny：同一个 probe 用例；read gate 上面刚逐个 owner 核过，不再重复
      probeDeny: async (): Promise<CheckResult> => {
        const report = await ports().probe(config, 'deny', { isReadGateDone: true });
        return report.kind === 'passed'
          ? { ok: true }
          : { ok: false, detail: JSON.stringify(report.issue) };
      },
      now,
    }).run();
  };
}

function releaseSource(context: CliContext, spec: StageSpec): ReleaseSource {
  const store = new NodeReleaseStore(false);
  switch (spec.kind) {
    case 'git': {
      return new GitReleaseSource(
        {
          git: PRODUCTION_GATEWAY_CONFIG.git,
          gitEnv: { PATH: SYSTEM_PATH, HOME: context.home, GIT_CONFIG_NOSYSTEM: '1' },
          runner: context.runner,
          store,
        },
        spec.repository,
        spec.revision,
      );
    }
    case 'package': {
      return new PackageReleaseSource(
        {
          fileSystem: new NodeFileSystem(),
          runner: context.runner,
          store,
          registry: new FetchPackageRegistry(NPM_REGISTRY, fetch),
        },
        spec.directory,
      );
    }
    case 'installed': {
      return new InstalledReleaseSource(
        { fileSystem: new NodeFileSystem(), store },
        PRODUCTION_LAYOUT.entry,
        spec.commit,
      );
    }
  }
}

function stage(context: CliContext): DailyPorts['stage'] {
  return async (spec) => {
    const architecture = process.arch;
    if (!isNodeArchitecture(architecture)) {
      throw new Error(`unsupported architecture ${architecture} (macOS arm64 / x64)`);
    }
    return new ReleaseUpdate({
      fileSystem: new NodeFileSystem(),
      store: new NodeReleaseStore(false),
      nodeArchive: nodeArchive(architecture),
      downloadNode: cachedDownload(context.home, (content) =>
        isPinnedArchive(architecture, content),
      ),
      isPinnedArchive: (content) => isPinnedArchive(architecture, content),
    }).run({
      source: releaseSource(context, spec),
      configDirectory: path.join(context.home, '.config', 'gitgator'),
      stagingParent: tmpdir(),
    });
  };
}

/** writes：probe 与 read-token 的写端口，默认生产；install --dry-run 传记录器 */
export function productionPorts(
  context: CliContext,
  writes: UserWrites = productionWrites(context),
): DailyPorts {
  const fileSystem = new NodeFileSystem();
  const configDirectory = path.join(context.home, '.config', 'gitgator');
  const ports: DailyPorts = {
    paths: {
      configDirectory,
      installedPolicy: path.join(PRODUCTION_LAYOUT.entry, POLICY_DIRECTORY),
      releaseState: path.join(PRODUCTION_LAYOUT.state, RELEASE_STATE_FILE),
      pushLog: PRODUCTION_GATEWAY_CONFIG.log,
      routeLog: path.join(context.home, '.local', 'state', 'gitgator', 'route.jsonl'),
    },
    fileSystem,
    localFiles: new NodeLocalFiles(),
    loadConfig: () => loadUserConfig(fileSystem, path.join(configDirectory, 'config')),
    sourceCheckout: () => sourceCheckout(context.home),
    rememberSource: async (checkout) => {
      const file = path.join(configDirectory, 'config');
      const next = withSourceLine(await readOrEmpty(fileSystem, file), checkout);
      if (next !== undefined) {
        await writes.files.writeText(file, next, CONFIG_FILE_MODE);
      }
    },
    stage: stage(context),
    removeStaging: (staging) => new NodeReleaseStore(false).removeTree(staging),
    probe: probe(context, writes),
    readToken: readToken(context, writes),
    doctor: doctor(context, () => ports),
    uninstallPlan: async (isPurge) => {
      const result = await context.runner.run(
        process.execPath,
        [UNINSTALL_ENTRY, context.user, '--dry-run', ...(isPurge ? ['--purge'] : [])],
        { env: context.env, stdin: '', timeoutMs: CHECK_TIMEOUT_MS },
      );
      return parseAdminLine(result.stdout);
    },
    visibility: (slug) => asGateway(context, ['visibility', `${GITHUB_HOST}/${slug}`]),
    originUrl: async () => {
      const result = await context.runner.run(GIT, ['config', '--get', 'remote.origin.url'], {
        cwd: process.cwd(),
        env: context.env,
        stdin: '',
        timeoutMs: SHORT_TIMEOUT_MS,
      });
      const url = result.stdout.trim();
      return url !== '' && result.exitCode === 0 ? url : undefined;
    },
    today: () => localDate(now()),
  };
  return ports;
}
