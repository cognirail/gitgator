// help 与补全都从命令表（commands.ts）生成，不另写一份命令清单：
// help 默认只列日常命令，help --all 列全部；help <命令> 与 <命令> --help 给该命令一行用法；completion zsh 输出补全脚本。
import type { CliContext, CommandSpec } from './context.ts';
import { usageError } from './daily-ports.ts';

const ALL = '--all';

export function formatHelp(commands: readonly CommandSpec[], isAll: boolean): string {
  const shown = isAll ? commands : commands.filter((command) => command.isDaily);
  const lines = shown.map((command) => `  gitgator ${command.usage}\n`).join('');
  return isAll ? lines : `${lines}\n  gitgator help ${ALL}\n`;
}

export function formatCommandHelp(command: CommandSpec): string {
  return `usage: gitgator ${command.usage}\n`;
}

function quoted(text: string): string {
  const escaped = text.replaceAll("'", String.raw`'\''`);
  return `'${escaped}'`;
}

/** 第一个参数补命令名，说明取用法行 */
export function zshCompletion(commands: readonly CommandSpec[]): string {
  const entries = commands
    .map((command) => {
      const entry = quoted(`${command.name}:${command.usage}`);
      return `    ${entry}\n`;
    })
    .join('');
  return [
    '#compdef gitgator',
    '_gitgator() {',
    '  local -a commands',
    '  commands=(',
    `${entries}  )`,
    '  if (( CURRENT == 2 )); then',
    "    _describe -t commands 'gitgator command' commands",
    '  fi',
    '}',
    '_gitgator "$@"',
    '',
  ].join('\n');
}

export function runHelp(
  context: CliContext,
  commands: readonly CommandSpec[],
  args: readonly string[],
): number {
  const [first, ...rest] = args;
  if (rest.length > 0) {
    return usageError(context, `help [${ALL} | <command>]`);
  }
  if (first === undefined || first === ALL) {
    context.write(formatHelp(commands, first === ALL));
    return 0;
  }
  const command = commands.find((candidate) => candidate.name === first);
  if (command === undefined) {
    return usageError(context, `help [${ALL} | <command>]`);
  }
  context.write(formatCommandHelp(command));
  return 0;
}

export function runCompletion(
  context: CliContext,
  commands: readonly CommandSpec[],
  args: readonly string[],
): number {
  if (args.length !== 1 || args[0] !== 'zsh') {
    return usageError(context, 'completion zsh');
  }
  context.write(zshCompletion(commands));
  return 0;
}
