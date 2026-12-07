// read-token（你的账号，不能是 root）：打开读路由，给每个 owner 备好只读令牌。
// 申请新令牌时把申请页地址写到 stderr，从 stdin 读一行令牌（隐藏回显、开浏览器归批 4 的 CLI）。
// 拒绝时 stderr 写拒因（JSON；批 4 渲染成文案），退出 1。
import { userInfo } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';

import { FetchGithubContents } from '../../adapter/fetch-github-contents.ts';
import { KeychainReadTokenStore } from '../../adapter/keychain-read-token-store.ts';
import { KeychainReadTokenWriter } from '../../adapter/keychain-read-token-writer.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodeLocalFiles } from '../../adapter/node-local-files.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { ProcessCanaryPush } from '../../adapter/process-canary-push.ts';
import { ProcessUserGitConfig } from '../../adapter/process-user-git-config.ts';
import { ReadTokenSetup } from '../../app/read-token.ts';
import { loadUserConfig } from '../../app/user-config-file.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';

const GIT = '/usr/bin/git';

function now(): Date {
  return new Date();
}

/** 当前进程的环境（只留字符串值），交给直推 git 与 gitconfig 读写 */
function currentEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

async function readLine(prompt: string): Promise<string | undefined> {
  const lines = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
  try {
    process.stderr.write(prompt);
    const answer = await lines.question('');
    return answer.trim() === '' ? undefined : answer.trim();
  } finally {
    lines.close();
  }
}

async function main(): Promise<number> {
  if (process.getuid?.() === 0) {
    process.stderr.write('[gitgator] read-token runs as you, not root\n');
    return 1;
  }
  const home = userInfo().homedir;
  const configFile = path.join(home, '.config', 'gitgator', 'config');
  const loaded = await loadUserConfig(new NodeFileSystem(), configFile);
  if (!loaded.ok) {
    process.stderr.write(`[gitgator] read-token refused: ${JSON.stringify(loaded)}\n`);
    return 1;
  }
  const { config } = loaded;
  const runner = new NodeProcessRunner();
  const env = currentEnv();
  const security = PRODUCTION_GATEWAY_CONFIG.security;
  const tokens = new KeychainReadTokenStore(security, runner);
  const outcome = await new ReadTokenSetup({
    config,
    home,
    state: PRODUCTION_LAYOUT.state,
    credentialHelper: path.join(PRODUCTION_LAYOUT.entry, 'git-credential-gitgator'),
    gitConfig: new ProcessUserGitConfig({
      git: GIT,
      file: path.join(home, '.gitconfig'),
      runner,
      prefix: [],
      env,
    }),
    files: new NodeLocalFiles(),
    keychain: new KeychainReadTokenWriter(security, runner),
    gate: {
      tokens,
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
        now,
      }),
      now,
    },
    askToken: (owner: string, url: string): Promise<string | undefined> =>
      readLine(`[gitgator] read-only token for ${owner}: ${url}\npaste the token: `),
  }).run();
  if (outcome.kind === 'refused') {
    process.stderr.write(`[gitgator] read-token refused: ${JSON.stringify(outcome.issue)}\n`);
    return 1;
  }
  process.stdout.write(`${JSON.stringify({ kept: outcome.kept, issued: outcome.issued })}\n`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(`[gitgator] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
