// 用 git 实际会用的 ssh 命令加 -G（只解析配置、不连接）取目的主机。放行校验与真连接共用同一份 argv，不经 shell。
import { ProcessStartError, type ProcessRunner, type RunResult } from '../port/process-runner.ts';
import type { SshDestinationResolver, SshResolution, SshTarget } from '../port/ssh-destination.ts';

/** text：GIT_SSH_COMMAND > core.sshCommand > ssh 中第一个有值的；source：它来自哪一项 */
export interface SshCommand {
  readonly text: string;
  readonly source: string;
}

const SHELL_SYNTAX = /['"\\$`;&|<>(){}\n]/;
const SSH_PROGRAM = 'ssh';
const RESOLVE_TIMEOUT_MS = 10_000;
const HOSTNAME_PREFIX = 'hostname ';

export class CommandSshResolver implements SshDestinationResolver {
  private readonly command: SshCommand;
  private readonly runner: ProcessRunner;

  constructor(command: SshCommand, runner: ProcessRunner) {
    this.command = command;
    this.runner = runner;
  }

  async resolve(target: SshTarget): Promise<SshResolution> {
    const argv = parseSshArgv(this.command.text);
    if (argv === 'unsafeCommand' || argv === 'notSsh') {
      return { ok: false, failure: argv, source: this.command.source };
    }
    const [program, ...options] = argv;
    const portOptions = target.port === undefined ? [] : ['-p', target.port];
    const unresolved: SshResolution = {
      ok: false,
      failure: 'unresolved',
      source: this.command.source,
    };
    let result: RunResult;
    try {
      result = await this.runner.run(
        program,
        [...options, '-G', ...portOptions, '--', target.userhost],
        {
          timeoutMs: RESOLVE_TIMEOUT_MS,
        },
      );
    } catch (error) {
      // 程序起不来（路径不存在、无执行权限）与解析失败同样按拒推判，不让异常越过分流判决
      if (error instanceof ProcessStartError) {
        return unresolved;
      }
      throw error;
    }
    const hostname = result.exitCode === 0 ? readHostname(result.stdout) : undefined;
    return hostname === undefined ? unresolved : { ok: true, hostname: hostname.toLowerCase() };
  }
}

/** 只收空白分隔、不带引号与 shell 元字符的命令；第一个元素必须是 ssh */
export function parseSshArgv(
  text: string,
): readonly [string, ...string[]] | 'unsafeCommand' | 'notSsh' {
  if (SHELL_SYNTAX.test(text)) {
    return 'unsafeCommand';
  }
  const [program, ...rest] = text.split(/\s+/).filter((word) => word !== '');
  return program?.split('/').at(-1) === SSH_PROGRAM ? [program, ...rest] : 'notSsh';
}

function readHostname(output: string): string | undefined {
  const line = output.split('\n').find((candidate) => candidate.startsWith(HOSTNAME_PREFIX));
  const hostname = line?.slice(HOSTNAME_PREFIX.length).trim();
  return hostname === '' ? undefined : hostname;
}
