// gitgator keywords [add <词|word:整词>]：不带参数列出每个关键字是否已生效；add 写入后用已装提交重建并 activate --rules-only。
import path from 'node:path';

import { addKeyword, keywordStatus } from '../../app/policy-edit.ts';

import type { CliCommand, CliContext } from './context.ts';
import {
  applyRuleEdit,
  readOrEmpty,
  usageError,
  writeStatus,
  type DailyPorts,
} from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';

const FILE = 'keywords';
const USAGE = 'keywords [add <word|word:whole-word>]';

export async function runKeywords(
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
      keywordStatus(userText, await readOrEmpty(ports.fileSystem, installed)),
    );
  }
  const [verb, keyword] = args;
  if (verb !== 'add' || keyword === undefined || args.length !== 2) {
    return usageError(context, USAGE);
  }
  return applyRuleEdit(context, ports, file, addKeyword(userText, keyword), async (entry) =>
    keywordStatus(entry, await readOrEmpty(ports.fileSystem, installed)).every(
      (row) => row.isActive,
    ),
  );
}

export const keywordsCommand: CliCommand = (context, args) =>
  runKeywords(context, productionPorts(context), args);
