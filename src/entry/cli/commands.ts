// 命令表：分发、help、zsh 补全的唯一来源。日常命令（isDaily）是 help 默认列出的 6 个。
import { selectAdminCatalog } from '../../i18n/admin-catalog.ts';

import { allowCommand } from './allow.ts';
import type { CliContext, CommandSpec } from './context.ts';
import { doctorCommand } from './doctor.ts';
import { formatCommandHelp, formatHelp, runCompletion, runHelp } from './help.ts';
import { installCommand } from './install.ts';
import { keywordsCommand } from './keywords.ts';
import { logCommand } from './log.ts';
import { passCommand } from './pass.ts';
import { probeCommand } from './probe.ts';
import { readTokenCommand } from './read-token.ts';
import { rotateCommand } from './rotate.ts';
import { statusCommand } from './status.ts';
import { uninstallCommand } from './uninstall.ts';
import { updateCommand } from './update.ts';
import { visibilityCommand } from './visibility.ts';

const STATUS = 'status';

export const COMMANDS: readonly CommandSpec[] = [
  { name: STATUS, isDaily: true, usage: 'status', run: statusCommand },
  { name: 'doctor', isDaily: true, usage: 'doctor [--fix]', run: doctorCommand },
  { name: 'log', isDaily: true, usage: 'log [n]', run: logCommand },
  {
    name: 'allow',
    isDaily: true,
    usage: 'allow [add <github.com/owner/repo> <path-glob> <kw:word|secret:kind> [-m <note>]]',
    run: allowCommand,
  },
  { name: 'visibility', isDaily: true, usage: 'visibility [owner/repo]', run: visibilityCommand },
  { name: 'update', isDaily: true, usage: 'update [<rev>]', run: updateCommand },
  { name: 'install', isDaily: false, usage: 'install [4-7] [--dry-run]', run: installCommand },
  {
    name: 'keywords',
    isDaily: false,
    usage: 'keywords [add <word|word:whole-word>]',
    run: keywordsCommand,
  },
  { name: 'pass', isDaily: false, usage: 'pass [add <host|*.domain>]', run: passCommand },
  { name: 'rotate', isDaily: false, usage: 'rotate', run: rotateCommand },
  { name: 'read-token', isDaily: false, usage: 'read-token', run: readTokenCommand },
  { name: 'probe', isDaily: false, usage: 'probe allow|deny', run: probeCommand },
  {
    name: 'uninstall',
    isDaily: false,
    usage: 'uninstall [--dry-run] [--purge]',
    run: uninstallCommand,
  },
  {
    name: 'help',
    isDaily: false,
    usage: 'help [--all | <command>]',
    run: (context, args) => Promise.resolve(runHelp(context, COMMANDS, args)),
  },
  {
    name: 'completion',
    isDaily: false,
    usage: 'completion zsh',
    run: (context, args) => Promise.resolve(runCompletion(context, COMMANDS, args)),
  },
];

const HELP_FLAGS: ReadonlySet<string> = new Set(['--help', '-h']);

/** 无参数：状态一览 + 日常命令；<命令> --help：该命令用法；认不出的命令：报错并列日常命令 */
export async function dispatch(
  context: CliContext,
  commands: readonly CommandSpec[],
  argv: readonly string[],
): Promise<number> {
  const [first = STATUS, ...args] = argv;
  // 顶层 gitgator --help / -h 等同 gitgator help
  const name = HELP_FLAGS.has(first) ? 'help' : first;
  const command = commands.find((candidate) => candidate.name === name);
  if (command !== undefined && argv.length === 0) {
    const exitCode = await command.run(context, []);
    context.write(`\n${formatHelp(commands, false)}`);
    return exitCode;
  }
  if (command === undefined) {
    context.prompter.note(
      'error',
      selectAdminCatalog(context.language).cliMessage({ key: 'unknownCommand', name }),
    );
    context.write(formatHelp(commands, false));
    return 1;
  }
  if (args.some((argument) => HELP_FLAGS.has(argument))) {
    context.write(formatCommandHelp(command));
    return 0;
  }
  return command.run(context, args);
}
