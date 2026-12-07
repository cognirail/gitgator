// install 第 7 步 <你的账号短名>（root）：在第 6 步之后，由你在自己的终端以
// sudo -k /usr/bin/env -i <node> <本文件> <短名> 启动。闸门会真的克隆并推送你的 login 名下的 canary 仓。
// 拒绝时 stderr 写拒因（JSON；批 4 渲染成文案），退出 1；完成时 stdout 写结果（JSON）。
import path from 'node:path';

import { DsclAccountDirectory } from '../../adapter/dscl-account-directory.ts';
import { NodeLinkReader } from '../../adapter/node-link-reader.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { ProcessUserGitConfig } from '../../adapter/process-user-git-config.ts';
import { asUserPrefix, invokerHome, UserShell } from '../../app/canary-user.ts';
import { InstallStepSeven } from '../../app/install-step-seven.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';

const HELPER_LINK = '/usr/local/bin/git-remote-gitgator';

async function main(args: readonly string[]): Promise<number> {
  const [invoker] = args;
  if (invoker === undefined || args.length !== 1) {
    process.stderr.write('usage: install-step-seven <your short user name>\n');
    return 1;
  }
  if (process.getuid?.() !== 0) {
    process.stderr.write('[gitgator] install step 7 must run as root (sudo)\n');
    return 1;
  }
  const runner = new NodeProcessRunner();
  const home = await invokerHome(new DsclAccountDirectory(runner), invoker);
  if (home === undefined) {
    process.stderr.write(`[gitgator] no such local account: ${JSON.stringify(invoker)}\n`);
    return 1;
  }
  const config = PRODUCTION_GATEWAY_CONFIG;
  const asUser = asUserPrefix(invoker, home, PRODUCTION_LAYOUT.entry);
  const gitconfig = path.join(home, '.gitconfig');
  const outcome = await new InstallStepSeven({
    paths: {
      entry: PRODUCTION_LAYOUT.entry,
      helperLink: HELPER_LINK,
      state: PRODUCTION_LAYOUT.state,
      userHome: home,
      gitconfig,
      userConfig: path.join(home, '.config', 'gitgator', 'config'),
      upstreamBase: config.upstreamBase,
      git: config.git,
    },
    inspector: new NodePathInspector(),
    links: new NodeLinkReader(),
    store: new NodeReleaseStore(true),
    shell: new UserShell(runner, asUser),
    gitConfig: new ProcessUserGitConfig({
      git: config.git,
      file: gitconfig,
      runner,
      prefix: asUser,
      env: { PATH: '/usr/bin:/bin' },
    }),
    now: (): Date => new Date(),
  }).run();
  if (outcome.kind === 'refused') {
    process.stderr.write(`[gitgator] install step 7 refused: ${JSON.stringify(outcome.issue)}\n`);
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
