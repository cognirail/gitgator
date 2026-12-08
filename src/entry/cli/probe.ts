// gitgator probe allow|deny：不经网关直写每个 owner 的 canary（用例在本进程跑），逐通道输出结果。
import type { ProbeOutcomeReport } from '../../app/probe.ts';

import type { CliCommand, CliContext } from './context.ts';
import { adminCatalog, usageError, withConfig, type DailyPorts } from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';

export function renderProbe(context: CliContext, report: ProbeOutcomeReport): number {
  const catalog = adminCatalog(context);
  if (report.kind === 'refused') {
    context.prompter.note('error', catalog.probeIssue(report.issue));
    return 1;
  }
  for (const result of report.results) {
    context.write(`${catalog.probeResult(result)}\n`);
  }
  return 0;
}

export async function runProbe(
  context: CliContext,
  ports: DailyPorts,
  args: readonly string[],
): Promise<number> {
  const [want] = args;
  if (args.length !== 1 || (want !== 'allow' && want !== 'deny')) {
    return usageError(context, 'probe allow|deny');
  }
  return withConfig(context, ports, async (config) =>
    renderProbe(context, await ports.probe(config, want)),
  );
}

export const probeCommand: CliCommand = (context, args) =>
  runProbe(context, productionPorts(context), args);
