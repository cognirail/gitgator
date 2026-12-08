// gitgator read-token：打开读路由，给每个 owner 备只读令牌。需要新令牌时开精细令牌申请页、隐藏回显读入、清剪贴板，
// 用例在本进程跑（你的账号），令牌只经返回值交给用例写 Keychain。
import type { ReadTokenOutcome } from '../../app/read-token.ts';
import type { UserConfig } from '../../domain/config.ts';

import type { CliCommand, CliContext } from './context.ts';
import { adminCatalog, askSecret, usageError, withConfig, type DailyPorts } from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';

/** install 与 doctor --fix 也走这一份：用例 + 交互读令牌 */
export function runReadTokenSetup(
  context: CliContext,
  ports: DailyPorts,
  config: UserConfig,
): Promise<ReadTokenOutcome> {
  return ports.readToken(config, (owner, url) =>
    askSecret(context, url, adminCatalog(context).cliMessage({ key: 'askReadToken', owner })),
  );
}

export function renderReadToken(context: CliContext, outcome: ReadTokenOutcome): number {
  const catalog = adminCatalog(context);
  if (outcome.kind === 'refused') {
    context.prompter.note('error', catalog.readTokenIssue(outcome.issue));
    return 1;
  }
  context.prompter.note('success', catalog.adminDone({ source: 'readToken', ...outcome }));
  return 0;
}

export async function runReadToken(
  context: CliContext,
  ports: DailyPorts,
  args: readonly string[],
): Promise<number> {
  if (args.length > 0) {
    return usageError(context, 'read-token');
  }
  return withConfig(context, ports, async (config) =>
    renderReadToken(context, await runReadTokenSetup(context, ports, config)),
  );
}

export const readTokenCommand: CliCommand = (context, args) =>
  runReadToken(context, productionPorts(context), args);
