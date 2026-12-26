// gitgator doctor [--fix]：全量检测（用例在本进程跑）→ CheckRow[] → 渲染；有失败退出 1。
// --fix 按固定顺序（install7 → install5 → readToken）逐项确认后执行：前两项经 sudo 跑 root 入口，readToken 在本进程；修完重跑一遍。
import { isTokenRequired, WRITE_TOKEN_PAGE } from '../../app/install-flow.ts';
import type { CheckRow } from '../../domain/check-row.ts';
import type { UserConfig } from '../../domain/config.ts';
import { orderFixes, type DoctorFix, type DoctorReport } from '../../domain/doctor-check.ts';
import type { AdminCatalog } from '../../i18n/admin-catalog.ts';

import type { CliCommand, CliContext } from './context.ts';
import {
  adminCatalog,
  askSecret,
  renderLine,
  usageError,
  withConfig,
  type DailyPorts,
} from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';
import { renderReadToken, runReadTokenSetup } from './read-token.ts';
import { renderCheckRows } from './render-check-rows.ts';

export function doctorRows(catalog: AdminCatalog, report: DoctorReport): readonly CheckRow[] {
  const rows: CheckRow[] = report.findings.map((finding) => ({
    id: finding.id,
    status: finding.severity,
    text: catalog.doctorFinding(finding),
  }));
  return rows.length > 0
    ? rows
    : [
        {
          id: 'all',
          status: 'ok',
          text: catalog.cliMessage({ key: 'doctorClean', remoteCount: report.remoteCount }),
        },
      ];
}

async function applyFix(
  context: CliContext,
  ports: DailyPorts,
  config: UserConfig,
  fix: DoctorFix,
  isPasswordCached: boolean,
): Promise<number> {
  switch (fix) {
    case 'install7': {
      return renderLine(
        context,
        'install7',
        await context.rootRunner.run({
          entry: 'install-step-seven.ts',
          args: [context.user],
          isFreshPassword: !isPasswordCached,
        }),
      );
    }
    case 'install5': {
      // 已登记就不要令牌（给了也不会用）：先空 stdin 跑，root 说要才问
      const request = { entry: 'install-step-five.ts', args: [context.user] };
      let result = await context.rootRunner.run({
        ...request,
        stdin: '',
        isFreshPassword: !isPasswordCached,
      });
      if (isTokenRequired(result.line)) {
        const message = adminCatalog(context).cliMessage({ key: 'askWriteToken' });
        const token = await askSecret(context, WRITE_TOKEN_PAGE, message);
        if (token !== undefined) {
          result = await context.rootRunner.run({
            ...request,
            stdin: `${token}\n`,
            isFreshPassword: false,
          });
        }
      }
      return renderLine(context, 'install5', result);
    }
    case 'readToken': {
      return renderReadToken(context, await runReadTokenSetup(context, ports, config));
    }
  }
}

async function fixAll(
  context: CliContext,
  ports: DailyPorts,
  config: UserConfig,
  report: DoctorReport,
): Promise<void> {
  let isPasswordCached = false;
  try {
    for (const fix of orderFixes(report.fixes)) {
      if (!(await context.prompter.confirm(adminCatalog(context).doctorFix(fix), false))) {
        continue;
      }
      const isRoot = fix !== 'readToken';
      if ((await applyFix(context, ports, config, fix, isPasswordCached)) !== 0) {
        return;
      }
      isPasswordCached ||= isRoot;
    }
  } finally {
    await context.rootRunner.forget();
  }
}

export async function runDoctor(
  context: CliContext,
  ports: DailyPorts,
  args: readonly string[],
): Promise<number> {
  const isFix = args[0] === '--fix';
  if (args.length > 1 || (!isFix && args.length === 1)) {
    return usageError(context, 'doctor [--fix]');
  }
  return withConfig(context, ports, async (config) => {
    const catalog = adminCatalog(context);
    const report = await ports.doctor(config);
    const status = renderCheckRows(context.write, doctorRows(catalog, report));
    if (!isFix || report.fixes.length === 0) {
      return status;
    }
    await fixAll(context, ports, config, report);
    return renderCheckRows(context.write, doctorRows(catalog, await ports.doctor(config)));
  });
}

export const doctorCommand: CliCommand = (context, args) =>
  runDoctor(context, productionPorts(context), args);
