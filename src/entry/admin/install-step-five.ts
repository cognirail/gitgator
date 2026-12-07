// install 第 5 步 <你的账号短名>（root）：在第 4 步之后，由你在自己的终端以
// sudo -k /usr/bin/env -i <node> <本文件> <短名> 启动，写令牌从 stdin 读一行（不回显由调用方负责；已登记可给空行）。
// 拒绝时 stderr 写拒因（JSON，不含令牌；批 4 渲染成文案），退出 1。
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { DsclAccountDirectory } from '../../adapter/dscl-account-directory.ts';
import { FetchGithubAccount } from '../../adapter/fetch-github-account.ts';
import { FetchGithubApi } from '../../adapter/fetch-github-api.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { asUserPrefix, invokerHome } from '../../app/canary-user.ts';
import { InstallStepFive } from '../../app/install-step-five.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';

const USER_CONFIG = '.config/gitgator/config';
const WORK_PARENT = '/private/tmp';

function readTokenLine(): string | undefined {
  const [line = ''] = readFileSync(0, 'utf8').split('\n', 1);
  const token = line.trim();
  return token === '' ? undefined : token;
}

async function main(args: readonly string[]): Promise<number> {
  const [invoker] = args;
  if (invoker === undefined || args.length !== 1) {
    process.stderr.write('usage: install-step-five <your short user name>  (token on stdin)\n');
    return 1;
  }
  if (process.getuid?.() !== 0) {
    process.stderr.write('[gitgator] install step 5 must run as root (sudo)\n');
    return 1;
  }
  const runner = new NodeProcessRunner();
  const home = await invokerHome(new DsclAccountDirectory(runner), invoker);
  if (home === undefined) {
    process.stderr.write(`[gitgator] no such local account: ${JSON.stringify(invoker)}\n`);
    return 1;
  }
  const config = PRODUCTION_GATEWAY_CONFIG;
  const fileSystem = new NodeFileSystem();
  const outcome = await new InstallStepFive({
    paths: {
      state: PRODUCTION_LAYOUT.state,
      home: config.home,
      userConfig: path.join(home, USER_CONFIG),
      workParent: WORK_PARENT,
      userGit: config.git,
    },
    store: new NodeReleaseStore(true),
    inspector: new NodePathInspector(),
    runner,
    asUser: asUserPrefix(invoker, home, PRODUCTION_LAYOUT.entry),
    accountFor: (token): FetchGithubAccount => new FetchGithubAccount(config.apiBase, token, fetch),
    lookupWith: (header): FetchGithubApi =>
      new FetchGithubApi(config.apiBase, header, fileSystem, fetch),
    now: (): Date => new Date(),
  }).run(readTokenLine());
  if (outcome.kind === 'refused') {
    process.stderr.write(`[gitgator] install step 5 refused: ${JSON.stringify(outcome.issue)}\n`);
    return 1;
  }
  process.stdout.write(`${JSON.stringify(outcome)}\n`);
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`[gitgator] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
