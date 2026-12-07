// probe allow|deny（你的账号，不能是 root）：不经网关直写每个 owner 的 canary，按 allow / deny 判。
// 拒绝时 stderr 写拒因（JSON；批 4 渲染成文案），退出 1。
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';

import { FetchGithubContents } from '../../adapter/fetch-github-contents.ts';
import { KeychainReadTokenStore } from '../../adapter/keychain-read-token-store.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodeLocalFiles } from '../../adapter/node-local-files.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { ProcessCanaryPush } from '../../adapter/process-canary-push.ts';
import { CanaryClient } from '../../app/canary-push.ts';
import { UserShell } from '../../app/canary-user.ts';
import { Probe, type ProbeWant } from '../../app/probe.ts';
import { loadUserConfig } from '../../app/user-config-file.ts';
import type { GithubRepository } from '../../domain/github.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';
import type { PushAttempt } from '../../port/canary-push.ts';
import type { ProcessRunner } from '../../port/process-runner.ts';

const GIT = '/usr/bin/git';

function now(): Date {
  return new Date();
}
const GH_PATHS = ['/opt/homebrew/bin/gh', '/usr/local/bin/gh'] as const;
const GH_TIMEOUT_MS = 10_000;

function currentEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

/** gh auth token（两个常见位置），没有就 GH_TOKEN，再没有 GITHUB_TOKEN（同旧版） */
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
        timeoutMs: GH_TIMEOUT_MS,
      });
      const token = result.stdout.trim();
      if (token !== '' && result.exitCode === 0) {
        return token;
      }
    }
  }
  // 旧版语义：空值不算，继续往后找
  return [env.GH_TOKEN, env.GITHUB_TOKEN].find((token) => token !== undefined && token !== '');
}

async function main(args: readonly string[]): Promise<number> {
  const [want] = args;
  if (args.length !== 1 || (want !== 'allow' && want !== 'deny')) {
    process.stderr.write('usage: probe allow|deny\n');
    return 1;
  }
  if (process.getuid?.() === 0) {
    process.stderr.write('[gitgator] probe runs as you, not root\n');
    return 1;
  }
  const home = userInfo().homedir;
  const loaded = await loadUserConfig(
    new NodeFileSystem(),
    path.join(home, '.config', 'gitgator', 'config'),
  );
  if (!loaded.ok) {
    process.stderr.write(`[gitgator] probe refused: ${JSON.stringify(loaded)}\n`);
    return 1;
  }
  const { config } = loaded;
  const runner = new NodeProcessRunner();
  const env = currentEnv();
  const contents = (token: string): FetchGithubContents =>
    new FetchGithubContents({
      apiBase: PRODUCTION_GATEWAY_CONFIG.apiBase,
      token,
      fetchFunction: fetch,
      now,
    });
  const push = new ProcessCanaryPush({
    git: GIT,
    runner,
    identity: config.identity,
    env,
    httpsBase: 'https://github.com/',
    sshBase: 'ssh://git@github.com/',
    now,
  });
  // 经网关推：PATH 前置固定入口让 git 找到 git-remote-gitgator；其余环境沿用你的
  const shell = new UserShell(runner, [
    '/usr/bin/env',
    `PATH=${PRODUCTION_LAYOUT.entry}:${env.PATH ?? '/usr/bin:/bin'}`,
  ]);
  const client = new CanaryClient(shell, GIT, tmpdir(), now);
  const report = await new Probe({
    config,
    home,
    files: new NodeLocalFiles(),
    push,
    ghToken: (): Promise<string | undefined> => ghToken(runner, env),
    contents,
    gate: {
      tokens: new KeychainReadTokenStore(PRODUCTION_GATEWAY_CONFIG.security, runner),
      contents,
      push,
      now,
    },
    pushViaGateway: async (canary: GithubRepository): Promise<PushAttempt> => {
      const result = await client.push(canary, config.identity);
      return { isPushed: result.isPushed, output: result.output };
    },
    now,
  }).run(want satisfies ProbeWant);
  if (report.kind === 'refused') {
    process.stderr.write(`[gitgator] probe ${want} refused: ${JSON.stringify(report.issue)}\n`);
    return 1;
  }
  process.stdout.write(`${JSON.stringify(report.results)}\n`);
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`[gitgator] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
