// gh-read 入口（launcher/gh-read 加载）：以你的账号运行。令牌只进 gh 子进程的环境（GH_TOKEN），不进 argv、不打印；
// stdin / stdout / stderr 直通，gh 的退出码原样返回；被拒时退出 2。
import os from 'node:os';

import { runWithInheritedStdio } from '../../adapter/inherited-process.ts';
import { KeychainReadTokenStore } from '../../adapter/keychain-read-token-store.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { planGhRead } from '../../app/gh-read.ts';
import { loadUserConfig } from '../../app/user-config-file.ts';
import type { Language } from '../../domain/config.ts';
import type { GhReadIssue } from '../../domain/gh-read.ts';
import { PRODUCTION_GATEWAY_CONFIG } from '../../domain/install-layout.ts';
import { selectAdminCatalog } from '../../i18n/admin-catalog.ts';
import { ProcessStartError } from '../../port/process-runner.ts';
import { userConfigFile } from './source-checkout.ts';

const GIT = '/usr/bin/git';
const GH = 'gh';
const TIMEOUT_MS = 10_000;
const REFUSED_EXIT = 2;

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

async function languageOf(load: ReturnType<typeof loadUserConfig>): Promise<Language> {
  try {
    const loaded = await load;
    return loaded.ok ? loaded.config.language : 'zh';
  } catch {
    // 读配置的错误由 owners 那一路报出，这里只决定文案语言
    return 'zh';
  }
}

async function main(): Promise<number> {
  const env = definedEnv(process.env);
  const runner = new NodeProcessRunner();
  const configFile = userConfigFile(os.homedir());
  const load = loadUserConfig(new NodeFileSystem(), configFile);
  // 文案语言按 config 的 lang，读不出配置用中文；读配置出错本身经 owners 那一路报出（ghr.configUnreadable 或原样抛）
  // 立即挂上：load 被拒时也算已处理，不成为 unhandled rejection
  const language = languageOf(load);
  const refuse = async (issue: GhReadIssue): Promise<number> => {
    process.stderr.write(`gh-read: ${selectAdminCatalog(await language).ghReadIssue(issue)}\n`);
    return REFUSED_EXIT;
  };
  const plan = await planGhRead(
    {
      originUrl: async () => {
        const result = await runner.run(GIT, ['remote', 'get-url', 'origin'], {
          cwd: process.cwd(),
          env,
          timeoutMs: TIMEOUT_MS,
        });
        return result.exitCode === 0 ? result.stdout.trim() : undefined;
      },
      owners: async () => {
        const loaded = await load;
        return loaded.ok ? loaded.config.owners : undefined;
      },
      configFile,
      tokens: new KeychainReadTokenStore(PRODUCTION_GATEWAY_CONFIG.security, runner),
    },
    process.argv.slice(2),
  );
  if (plan.kind === 'refused') {
    return refuse(plan.issue);
  }
  try {
    return await runWithInheritedStdio(GH, plan.ghArgs, {
      cwd: process.cwd(),
      env: { ...env, GH_TOKEN: plan.token },
    });
  } catch (error) {
    if (error instanceof ProcessStartError) {
      return refuse({ code: 'ghr.ghMissing' });
    }
    throw error;
  }
}

process.exitCode = await main();
