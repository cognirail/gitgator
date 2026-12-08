// gitgator allow [add <github.com/owner/repo> <path-glob> <kw:词|secret:类型> [-m <说明>]]
// 不带参数：列出 ~/.config/gitgator/allow 每条是否已在已装 policy 里生效。add：校验 → 写入 → 用已装提交重建并 activate --rules-only。
import path from 'node:path';

import { addAllow, allowStatus } from '../../app/policy-edit.ts';

import type { CliCommand, CliContext } from './context.ts';
import {
  applyRuleEdit,
  readOrEmpty,
  usageError,
  writeStatus,
  type DailyPorts,
} from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';

const FILE = 'allow';
const USAGE = 'allow [add <github.com/owner/repo> <path-glob> <kw:word|secret:kind> [-m <note>]]';

export async function runAllow(
  context: CliContext,
  ports: DailyPorts,
  args: readonly string[],
): Promise<number> {
  const file = path.join(ports.paths.configDirectory, FILE);
  const installed = path.join(ports.paths.installedPolicy, FILE);
  const userText = await readOrEmpty(ports.fileSystem, file);
  if (args.length === 0) {
    return writeStatus(
      context,
      allowStatus(userText, await readOrEmpty(ports.fileSystem, installed)),
    );
  }
  const [verb, repository, glob, rule, flag, note, ...rest] = args;
  const hasNote = flag === '-m' && note !== undefined;
  if (
    verb !== 'add' ||
    repository === undefined ||
    glob === undefined ||
    rule === undefined ||
    (flag !== undefined && !hasNote) ||
    rest.length > 0
  ) {
    return usageError(context, USAGE);
  }
  const edit = addAllow(userText, { repository, path: glob, rule, note, date: ports.today() });
  return applyRuleEdit(context, ports, file, edit, async (entry) =>
    allowStatus(entry, await readOrEmpty(ports.fileSystem, installed)).every((row) => row.isActive),
  );
}

export const allowCommand: CliCommand = (context, args) =>
  runAllow(context, productionPorts(context), args);
