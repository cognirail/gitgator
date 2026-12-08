// gitgator log [n]：网关的 push.jsonl 与 helper 的 route.jsonl 合并，按时间倒序显示最近 n 条（默认 20，同旧版 cmd_log）。
import { formatLogLine, recentLogLines } from '../../app/push-log.ts';

import type { CliCommand, CliContext } from './context.ts';
import { adminCatalog, usageError, type DailyPorts } from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';

const DEFAULT_COUNT = 20;
const COUNT = /^\d+$/;

export async function runLog(
  context: CliContext,
  ports: DailyPorts,
  args: readonly string[],
): Promise<number> {
  const [count] = args;
  if (args.length > 1 || (count !== undefined && !COUNT.test(count))) {
    return usageError(context, 'log [n]');
  }
  const { pushLog, routeLog } = ports.paths;
  context.prompter.note(
    'info',
    adminCatalog(context).cliMessage({ key: 'logFiles', pushLog, routeLog }),
  );
  const lines = await recentLogLines(
    ports.fileSystem,
    [pushLog, routeLog],
    count === undefined ? DEFAULT_COUNT : Number(count),
  );
  for (const line of lines) {
    const text = formatLogLine(line);
    if (text !== undefined) {
      context.write(`${text}\n`);
    }
  }
  return 0;
}

export const logCommand: CliCommand = (context, args) =>
  runLog(context, productionPorts(context), args);
