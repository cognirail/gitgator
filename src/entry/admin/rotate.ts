// rotate <你的账号短名>（root）：换网关写令牌。由你在自己的终端以 sudo -k /usr/bin/env -i <node> <本文件> <短名> 启动，
// 新令牌从 stdin 读一行（不回显由调用方负责）。stdout 写一行 JSON（admin 协议，不含令牌），拒绝时退出 1。
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { DsclAccountDirectory } from '../../adapter/dscl-account-directory.ts';
import { FetchGithubAccount } from '../../adapter/fetch-github-account.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { FetchGithubApi } from '../../adapter/fetch-github-api.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { asUserPrefix, invokerHome } from '../../app/canary-user.ts';
import { RotateWriteToken } from '../../app/rotate-write-token.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';

import {
  fromOutcome,
  needsRoot,
  noSuchAccount,
  runAdmin,
  usage,
  type AdminResult,
} from './admin-main.ts';

const USER_CONFIG = '.config/gitgator/config';

async function main(args: readonly string[]): Promise<AdminResult> {
  const [invoker] = args;
  if (invoker === undefined || args.length !== 1) {
    return usage('rotate <your short user name>  (new token on stdin)');
  }
  const notRoot = needsRoot();
  if (notRoot !== undefined) {
    return notRoot;
  }
  const runner = new NodeProcessRunner();
  const home = await invokerHome(new DsclAccountDirectory(runner), invoker);
  if (home === undefined) {
    return noSuchAccount(invoker);
  }
  const [line = ''] = readFileSync(0, 'utf8').split('\n', 1);
  const config = PRODUCTION_GATEWAY_CONFIG;
  const outcome = await new RotateWriteToken({
    paths: {
      state: PRODUCTION_LAYOUT.state,
      home: config.home,
      userConfig: path.join(home, USER_CONFIG),
      git: config.git,
      upstreamBase: config.upstreamBase,
    },
    store: new NodeReleaseStore(true),
    inspector: new NodePathInspector(),
    runner,
    asUser: asUserPrefix(invoker, home, PRODUCTION_LAYOUT.entry),
    accountFor: (token): FetchGithubAccount => new FetchGithubAccount(config.apiBase, token, fetch),
    lookupWith: (header): FetchGithubApi =>
      new FetchGithubApi(config.apiBase, header, new NodeFileSystem(), fetch),
    now: (): Date => new Date(),
  }).run(line.trim());
  return fromOutcome(outcome);
}

await runAdmin(main);
