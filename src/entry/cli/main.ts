// 交互 CLI 入口（launcher/gitgator 加载）：以你的账号运行，拒绝 root（root 步骤一律经 RootRunner 的 sudo 拉起）。
// 组装一次 CliContext，按命令表分发；端口抛出的 CLI 级错误映射成 CliFailure 渲染，其余异常原样报出并退出 1。
import os from 'node:os';

import { MacosDesktop } from '../../adapter/macos-desktop.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { SudoRootRunner } from '../../adapter/sudo-root-runner.ts';
import { openPrompter } from '../../adapter/tty-prompter.ts';
import { loadUserConfig } from '../../app/user-config-file.ts';
import type { CliFailure } from '../../domain/admin-issue.ts';
import { AdminProtocolError } from '../../domain/admin-protocol.ts';
import type { Language } from '../../domain/config.ts';
import { PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';
import { selectAdminCatalog } from '../../i18n/admin-catalog.ts';
import { selectCatalog } from '../../i18n/catalog.ts';
import { truncateToWidth } from '../../i18n/terminal-width.ts';
import { PromptUnavailableError } from '../../port/prompter.ts';
import {
  RootAuthenticationError,
  RootEntryBrokenError,
  RootEntryNotInstalledError,
} from '../../port/root-runner.ts';
import { COMMANDS, dispatch } from './commands.ts';
import type { CliContext } from './context.ts';
import { FeedbackRootRunner } from './feedback-root-runner.ts';
import { ownAdminEntry, userConfigFile } from './source-checkout.ts';

const SUDO = '/usr/bin/sudo';

function definedEnv(env: NodeJS.ProcessEnv): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
}

/** 配置里的 lang；还没配置（首装）按 LANG：zh 开头用中文，设了别的用英文，没设用中文（与网关默认一致） */
async function chooseLanguage(
  home: string,
  env: Readonly<Record<string, string>>,
): Promise<Language> {
  const loaded = await loadUserConfig(new NodeFileSystem(), userConfigFile(home));
  if (loaded.ok) {
    return loaded.config.language;
  }
  const locale = env.LC_ALL ?? env.LANG;
  return locale === undefined || locale.startsWith('zh') ? 'zh' : 'en';
}

async function assemble(): Promise<CliContext> {
  const env = definedEnv(process.env);
  const home = os.homedir();
  const language = await chooseLanguage(home, env);
  const runner = new NodeProcessRunner();
  const prompter = openPrompter(env, truncateToWidth);
  return {
    language,
    catalog: selectCatalog(language),
    prompter,
    desktop: new MacosDesktop(runner, env, async () => {
      await prompter.text(
        selectAdminCatalog(language).installMessage({ key: 'desktop.waitEnter' }),
      );
    }),
    rootRunner: new FeedbackRootRunner(
      new SudoRootRunner({
        installed: PRODUCTION_LAYOUT.entry,
        bootstrapEntry: ownAdminEntry('activate'),
        currentNode: process.execPath,
        inspector: new NodePathInspector(),
        sudo: SUDO,
      }),
      prompter,
      selectAdminCatalog(language),
    ),
    runner,
    user: os.userInfo().username,
    home,
    env,
    write: (text) => process.stdout.write(text),
  };
}

function cliFailure(error: unknown): CliFailure | undefined {
  if (error instanceof RootEntryBrokenError) {
    return { code: 'rootEntryBroken', entry: error.entry };
  }
  if (error instanceof RootAuthenticationError) {
    return { code: 'rootAuthFailed' };
  }
  if (error instanceof RootEntryNotInstalledError) {
    return { code: 'rootEntryNotInstalled', entry: error.entry };
  }
  if (error instanceof AdminProtocolError) {
    return { code: 'adminProtocol', detail: error.message };
  }
  return error instanceof PromptUnavailableError
    ? { code: 'promptUnavailable', prompt: error.message }
    : undefined;
}

async function main(argv: readonly string[]): Promise<number> {
  if (process.getuid?.() === 0) {
    const env = definedEnv(process.env);
    const language = await chooseLanguage(os.homedir(), env);
    const text = selectAdminCatalog(language).cliMessage({ key: 'runAsYourself' });
    process.stderr.write(`gitgator: ${text}\n`);
    return 1;
  }
  const context = await assemble();
  try {
    return await dispatch(context, COMMANDS, argv);
  } catch (error) {
    const failure = cliFailure(error);
    if (failure === undefined) {
      throw error;
    }
    context.prompter.note('error', selectAdminCatalog(context.language).cliFailure(failure));
    return 1;
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`gitgator: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
