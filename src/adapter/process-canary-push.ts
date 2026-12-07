// CanaryPush 的 git 实现（以你的账号跑）。建仓与提交在隔离环境里做（独立 HOME、不读全局与系统配置，你的 hooks 不会跑）；
// 令牌直推整份替换环境，直推沿用调用方给的环境（ssh agent、osxkeychain）。
import { tmpdir } from 'node:os';

import type { Identity } from '../domain/identity.ts';
import type { CanaryPush, PushAttempt } from '../port/canary-push.ts';
import type { ProcessRunner } from '../port/process-runner.ts';

const TIMEOUT_MS = 120_000;
const ISOLATED_PATH = '/usr/bin:/bin';
const MKTEMP = '/usr/bin/mktemp';
const WORKSPACE_NAME = 'gitgator-push.';
/** 临时目录路径会字面嵌进 askpass 脚本：只收不需要转义的字符 */
const SAFE_PATH = /^[\w./-]+$/;
const PROBE_FILE = 'gitgator-probe';
/** 内容从 stdin 来（令牌不进 argv），umask 077 后按 $2 设权限 */
const WRITE_PRIVATE = 'umask 077 && cat > "$1" && chmod "$2" "$1"';

export interface CanaryPushOptions {
  readonly git: string;
  readonly runner: ProcessRunner;
  readonly identity: Identity;
  /** 直推的环境（你的环境：HOME、PATH、SSH_AUTH_SOCK 等），经 RunOptions.env 整份传入，不进 argv */
  readonly env: Readonly<Record<string, string>>;
  /** 带结尾斜杠：https://github.com/ */
  readonly httpsBase: string;
  /** 带结尾斜杠：ssh://git@github.com/ */
  readonly sshBase: string;
  /** 临时仓的父目录；默认 os.tmpdir()（macOS 上是只有你能写的 $TMPDIR） */
  readonly workParent?: string;
  readonly now: () => Date;
}

interface Workspace {
  readonly root: string;
  readonly repository: string;
}

interface Ran extends PushAttempt {
  readonly stdout: string;
}

export class ProcessCanaryPush implements CanaryPush {
  private readonly options: CanaryPushOptions;

  constructor(options: CanaryPushOptions) {
    this.options = options;
  }

  private epoch(): string {
    return String(Math.floor(this.options.now().getTime() / 1000));
  }

  private async run(
    command: string,
    args: readonly string[],
    env: Readonly<Record<string, string>>,
    stdin = '',
  ): Promise<Ran> {
    const result = await this.options.runner.run(command, args, {
      cwd: '/',
      env,
      stdin,
      timeoutMs: TIMEOUT_MS,
    });
    return {
      isPushed: result.exitCode === 0,
      output: `${result.stdout}${result.stderr}`,
      stdout: result.stdout,
    };
  }

  private isolatedEnv(root: string): Record<string, string> {
    return {
      HOME: root,
      PATH: ISOLATED_PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
    };
  }

  /** 建仓步骤：失败就抛 */
  private async step(
    root: string,
    command: string,
    args: readonly string[],
    stdin?: string,
  ): Promise<void> {
    const result = await this.run(command, args, this.isolatedEnv(root), stdin);
    if (!result.isPushed) {
      throw new Error(`probe workspace: ${command} failed: ${result.output.trim()}`);
    }
  }

  private writePrivate(root: string, file: string, text: string, mode: string): Promise<void> {
    return this.step(root, '/bin/sh', ['-c', WRITE_PRIVATE, 'sh', file, mode], text);
  }

  /** 临时目录里一个只有一个提交的仓；用完整个目录删掉 */
  private async inWorkspace<T>(work: (workspace: Workspace) => Promise<T>): Promise<T> {
    const prefix = `${this.options.workParent ?? tmpdir()}/${WORKSPACE_NAME}`;
    const made = await this.run(MKTEMP, ['-d', `${prefix}XXXXXX`], { PATH: ISOLATED_PATH });
    const root = made.stdout.trim();
    if (!made.isPushed || !root.startsWith(prefix) || !SAFE_PATH.test(root)) {
      throw new Error('cannot create the probe workspace');
    }
    try {
      const repository = `${root}/repo`;
      const { git, identity } = this.options;
      await this.step(root, git, ['-c', 'init.defaultBranch=main', 'init', '-q', repository]);
      await this.writePrivate(root, `${repository}/${PROBE_FILE}`, `${this.epoch()}\n`, '600');
      await this.step(root, git, ['-C', repository, 'add', '--', PROBE_FILE]);
      const author = ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`];
      await this.step(root, git, [
        '-C',
        repository,
        ...author,
        'commit',
        '-q',
        '-m',
        'gitgator probe',
      ]);
      return await work({ root, repository });
    } finally {
      await this.run('/bin/rm', ['-rf', '--', root], { PATH: ISOLATED_PATH });
    }
  }

  /** remote 显式给 pushurl：pushInsteadOf 不作用于 pushurl，直推不会被改写到网关 */
  private async pushBranch(
    repository: string,
    url: string,
    branch: string,
    env: Readonly<Record<string, string>>,
    extra: readonly string[] = [],
  ): Promise<PushAttempt> {
    const remote = ['-C', repository, '-c', `remote.p.url=${url}`, '-c', `remote.p.pushurl=${url}`];
    const push = [...remote, ...extra, 'push', 'p'];
    const { isPushed, output } = await this.run(
      this.options.git,
      [...push, `HEAD:refs/heads/${branch}`],
      env,
    );
    if (isPushed) {
      await this.run(this.options.git, [...push, `:refs/heads/${branch}`], env);
    }
    return { isPushed, output };
  }

  withToken(slug: string, token: string): Promise<PushAttempt> {
    return this.inWorkspace(async ({ root, repository }) => {
      const tokenFile = `${root}/token`;
      const askpass = `${root}/askpass`;
      await this.writePrivate(root, tokenFile, token, '600');
      await this.writePrivate(
        root,
        askpass,
        `#!/bin/sh\ncase "$1" in\n  Username*) echo x-access-token ;;\n  *) exec /bin/cat '${tokenFile}' ;;\nesac\n`,
        '700',
      );
      return this.pushBranch(
        repository,
        `${this.options.httpsBase}${slug}.git`,
        `gg-read-gate-${this.epoch()}`,
        { ...this.isolatedEnv(root), GIT_ASKPASS: askpass },
        ['-c', 'credential.helper='],
      );
    });
  }

  direct(slug: string, transport: 'ssh' | 'https'): Promise<PushAttempt> {
    return this.inWorkspace(({ repository }) => {
      const env = { ...this.options.env, GIT_TERMINAL_PROMPT: '0' };
      const branch = `gg-probe-${this.epoch()}-${transport}`;
      return transport === 'ssh'
        ? this.pushBranch(repository, `${this.options.sshBase}${slug}.git`, branch, env)
        : this.pushBranch(repository, `${this.options.httpsBase}${slug}.git`, branch, env, [
            '-c',
            'credential.helper=osxkeychain',
          ]);
    });
  }
}
