// install 第 6 步 <你的账号短名>（root）：由你在自己的终端以 sudo -k /usr/bin/env -i <node> <本文件> <短名> 启动。
// 前置检查与退出 gh 登录 → 打开撤销页、等你撤完回车 → 经网关推 canary 验收、写完成标记。
// 你的文件与 git 都经 sudo -u <你> 读写，root 不打开它们。拒绝时 stderr 写拒因（JSON；批 4 渲染成文案），退出 1。
import path from 'node:path';
import { createInterface } from 'node:readline/promises';

import { DsclAccountDirectory } from '../../adapter/dscl-account-directory.ts';
import { NodeLocalFiles } from '../../adapter/node-local-files.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { ProcessUserGitConfig } from '../../adapter/process-user-git-config.ts';
import { CanaryClient } from '../../app/canary-push.ts';
import { readUserConfig, UserShell } from '../../app/canary-user.ts';
import { InstallStepSix, REVOKE_PAGES } from '../../app/install-step-six.ts';
import { parseDsclValues } from '../../domain/gateway-account.ts';
import type { GithubRepository } from '../../domain/github.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';
import { isSudoersUsername } from '../../domain/sudoers.ts';
import type { PushAttempt } from '../../port/canary-push.ts';

const GIT = '/usr/bin/git';
const OPEN = '/usr/bin/open';

function now(): Date {
  return new Date();
}

async function waitForEnter(prompt: string): Promise<void> {
  const lines = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  try {
    await lines.question(prompt);
  } finally {
    lines.close();
  }
}

async function main(args: readonly string[]): Promise<number> {
  const [invoker] = args;
  if (invoker === undefined || args.length !== 1) {
    process.stderr.write('usage: install-step-six <your short user name>\n');
    return 1;
  }
  if (process.getuid?.() !== 0) {
    process.stderr.write('[gitgator] install step 6 must run as root (sudo)\n');
    return 1;
  }
  const runner = new NodeProcessRunner();
  const lookup = isSudoersUsername(invoker)
    ? await new DsclAccountDirectory(runner).read(invoker, ['NFSHomeDirectory'])
    : { kind: 'absent' as const };
  const home =
    lookup.kind === 'present' ? parseDsclValues(lookup.text).get('NFSHomeDirectory') : undefined;
  if (home === undefined || !path.isAbsolute(home)) {
    process.stderr.write(`[gitgator] no such local account: ${JSON.stringify(invoker)}\n`);
    return 1;
  }
  const userPath = `${PRODUCTION_LAYOUT.entry}:/usr/bin:/bin`;
  const asUser = [
    '/usr/bin/sudo',
    '-u',
    invoker,
    '/usr/bin/env',
    '-i',
    `HOME=${home}`,
    `PATH=${userPath}`,
  ];
  const shell = new UserShell(runner, asUser);
  const configFile = path.join(home, '.config', 'gitgator', 'config');
  const read = await readUserConfig(shell, configFile);
  if (!read.ok || !read.parsed.ok) {
    process.stderr.write(
      `[gitgator] install step 6 refused: ${JSON.stringify({ code: 'configUnreadable', file: configFile })}\n`,
    );
    return 1;
  }
  const { config } = read.parsed;
  const client = new CanaryClient(shell, GIT, '/tmp', now);
  const step = new InstallStepSix({
    config,
    state: PRODUCTION_LAYOUT.state,
    home,
    credentialHelper: path.join(PRODUCTION_LAYOUT.entry, 'git-credential-gitgator'),
    security: PRODUCTION_GATEWAY_CONFIG.security,
    files: new NodeLocalFiles(),
    inspector: new NodePathInspector(),
    gitConfig: new ProcessUserGitConfig({
      git: GIT,
      file: path.join(home, '.gitconfig'),
      runner,
      prefix: asUser,
      env: { PATH: '/usr/bin:/bin' },
    }),
    shell,
    pushViaGateway: async (canary: GithubRepository): Promise<PushAttempt> => {
      const result = await client.push(canary, config.identity);
      return { isPushed: result.isPushed, output: result.output };
    },
    now,
  });
  const prepared = await step.prepare();
  if (prepared.kind === 'refused') {
    process.stderr.write(`[gitgator] install step 6 refused: ${JSON.stringify(prepared.issue)}\n`);
    return 1;
  }
  if (prepared.isInternetPasswordFound) {
    process.stdout.write('[gitgator] warning: Keychain has an internet password for github.com\n');
  }
  for (const page of REVOKE_PAGES) {
    process.stdout.write(`${page}\n`);
    await shell.run(OPEN, [page]);
  }
  await waitForEnter('[gitgator] revoke the old credentials on these pages, then press Enter: ');
  const finished = await step.finish();
  if (finished.kind === 'refused') {
    process.stderr.write(`[gitgator] install step 6 refused: ${JSON.stringify(finished.issue)}\n`);
    return 1;
  }
  process.stdout.write('[gitgator] install step 6 done\n');
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`[gitgator] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
