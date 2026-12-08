// gitgator update [<rev>]：从源码仓导出 <rev>（默认 HEAD），或从 npm 包导出包本身那一版 → 展示版本、提交与说明 → 确认 → sudo 跑 activate。
import type { CliCommand, CliContext } from './context.ts';
import { stageAndActivate, usageError, type DailyPorts } from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';

export async function runUpdate(
  context: CliContext,
  ports: DailyPorts,
  args: readonly string[],
): Promise<number> {
  return args.length > 1
    ? usageError(context, 'update [<rev>]')
    : stageAndActivate(context, ports, { kind: 'update', revision: args[0] });
}

export const updateCommand: CliCommand = (context, args) =>
  runUpdate(context, productionPorts(context), args);
