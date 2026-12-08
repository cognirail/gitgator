// gitgator update [<rev>]：从本源码仓导出 <rev>（默认 HEAD）→ 展示与已装版本的差异和哈希 → 确认 → sudo 跑 activate。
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
    : stageAndActivate(context, ports, args[0] ?? 'HEAD', false);
}

export const updateCommand: CliCommand = (context, args) =>
  runUpdate(context, productionPorts(context), args);
