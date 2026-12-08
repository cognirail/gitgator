// gitgator uninstall [--dry-run] [--purge]：先以你的账号跑同一个入口的 --dry-run 列清单（计划由执行路径派生），
// --dry-run 到此为止；否则开令牌设置页提示撤销写令牌 → 确认 → sudo 实跑 → 渲染每一项。
import type { AdminLine } from '../../domain/admin-protocol.ts';
import type { UninstallAction } from '../../domain/uninstall-plan.ts';

import type { CliCommand, CliContext } from './context.ts';
import {
  adminCatalog,
  usageError,
  WRITE_TOKEN_REVOKE_PAGE,
  type DailyPorts,
} from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';

const DRY_RUN = '--dry-run';
const PURGE = '--purge';
const ACTIONS: ReadonlySet<unknown> = new Set<UninstallAction>([
  'delete',
  'restore',
  'keep',
  'skip',
  'fail',
]);

function isRow(value: unknown): value is { readonly action: UninstallAction } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const row = value as Record<string, unknown>;
  return (
    ACTIONS.has(row.action) && typeof row.target === 'string' && typeof row.reason === 'string'
  );
}

/** kind report 逐项写出并按有无 fail 给退出码；其余 kind 当拒因 */
function renderReport(context: CliContext, line: AdminLine): number {
  const text = adminCatalog(context).adminLine('uninstall', line);
  if (line.kind !== 'report' || !Array.isArray(line.rows) || !line.rows.every(isRow)) {
    context.prompter.note('error', text);
    return 1;
  }
  if (text !== '') {
    context.write(`${text}\n`);
  }
  return line.rows.some((row) => row.action === 'fail') ? 1 : 0;
}

export async function runUninstall(
  context: CliContext,
  ports: DailyPorts,
  args: readonly string[],
): Promise<number> {
  if (args.some((flag) => flag !== DRY_RUN && flag !== PURGE)) {
    return usageError(context, `uninstall [${DRY_RUN}] [${PURGE}]`);
  }
  const isPurge = args.includes(PURGE);
  const planStatus = renderReport(context, await ports.uninstallPlan(isPurge));
  if (planStatus !== 0 || args.includes(DRY_RUN)) {
    return planStatus;
  }
  if (!(await context.desktop.openUrl(WRITE_TOKEN_REVOKE_PAGE))) {
    context.prompter.note('info', WRITE_TOKEN_REVOKE_PAGE);
  }
  const catalog = adminCatalog(context);
  context.prompter.note('step', catalog.cliMessage({ key: 'revokeWriteTokenFirst' }));
  if (!(await context.prompter.confirm(catalog.cliMessage({ key: 'confirmUninstall' }), false))) {
    context.prompter.note('info', catalog.cliMessage({ key: 'notUninstalled' }));
    return 1;
  }
  try {
    const result = await context.rootRunner.run({
      entry: 'uninstall.ts',
      args: [context.user, ...(isPurge ? [PURGE] : [])],
      isFreshPassword: true,
    });
    return renderReport(context, result.line);
  } finally {
    await context.rootRunner.forget();
  }
}

export const uninstallCommand: CliCommand = (context, args) =>
  runUninstall(context, productionPorts(context), args);
