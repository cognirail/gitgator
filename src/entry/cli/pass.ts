// gitgator pass [add <host>]：放行（不经网关）的非 GitHub 主机，存在 config 的 pass_hosts 行。
// 不带参数列出每个主机是否已生效；add 校验并改写那一行后用已装提交重建并 activate --rules-only。
import path from 'node:path';

import { addPassHost, passHostStatus } from '../../app/policy-edit.ts';

import type { CliCommand, CliContext } from './context.ts';
import {
  applyRuleEdit,
  readOrEmpty,
  usageError,
  withConfig,
  writeStatus,
  type DailyPorts,
} from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';

const CONFIG_FILE = 'config';
const POLICY_FILE = 'pass_hosts';
const USAGE = 'pass [add <host|*.domain>]';

export async function runPass(
  context: CliContext,
  ports: DailyPorts,
  args: readonly string[],
): Promise<number> {
  const installed = path.join(ports.paths.installedPolicy, POLICY_FILE);
  if (args.length === 0) {
    return withConfig(context, ports, async (config) =>
      writeStatus(
        context,
        passHostStatus(config.passHosts ?? [], await readOrEmpty(ports.fileSystem, installed)),
      ),
    );
  }
  const [verb, host] = args;
  if (verb !== 'add' || host === undefined || args.length !== 2) {
    return usageError(context, USAGE);
  }
  const file = path.join(ports.paths.configDirectory, CONFIG_FILE);
  const edit = addPassHost(await readOrEmpty(ports.fileSystem, file), host);
  return applyRuleEdit(context, ports, file, edit, async (entry) =>
    passHostStatus([entry], await readOrEmpty(ports.fileSystem, installed)).every(
      (row) => row.isActive,
    ),
  );
}

export const passCommand: CliCommand = (context, args) =>
  runPass(context, productionPorts(context), args);
