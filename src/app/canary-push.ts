// 以你的账号经网关推 canary：临时目录里 init 一个仓，提交一个文件，推到 gg-probe-<时间>-<随机> 分支再删掉。
// 直接推 gitgator::https://github.com/<canary>.git（不依赖全局 pushInsteadOf），asUser 的 PATH 前置固定入口让 git 找到 helper。
// 闸门用例：推形似 AWS key 的文件必须被网关扫描拦下；推 workflow 文件必须成功（证明写令牌带 workflow scope）。
import { randomBytes } from 'node:crypto';

import type { GateIssue } from '../domain/admin-issue.ts';
import type { GithubRepository } from '../domain/github.ts';
import type { Identity } from '../domain/identity.ts';

import type { UserShell } from './canary-user.ts';

/** 网关扫描命中行（scan-verdict 渲染，与语言无关）：<路径> (<短 oid>):<行>  <规则 id>  <命中> */
const AWS_RULE = 'secret:aws';
const GATE_SECRET_FILE = 'key.txt';
const GATE_WORKFLOW_FILE = '.github/workflows/probe.yml';
const WRITE_FILE_SCRIPT = 'mkdir -p "$(dirname "$1")" && cat > "$1"';

export interface ProbeResult {
  readonly isPushed: boolean;
  readonly output: string;
  /** 推上去后删分支失败：只提示，不算失败（同旧版） */
  readonly isBranchLeft: boolean;
}

/** 推送输出里有网关扫描器的命中行（key.txt (<blob>):1  secret:aws  …）：第 5 步与第 7 步的闸门共用这一个判据 */
export function isScanHit(output: string): boolean {
  return output
    .split('\n')
    .some((line) => line.includes(`${GATE_SECRET_FILE} (`) && line.includes(`):1  ${AWS_RULE}  `));
}

/** 运行时拼出的形似 AWS access key 的内容：源码里不出现字面量 */
export function gateSecretContent(): string {
  return `${['AK', 'IA'].join('')}${'Q'.repeat(16)}\n`;
}

export class CanaryClient {
  private readonly shell: UserShell;
  private readonly git: string;
  private readonly workParent: string;
  private readonly now: () => Date;

  /** workParent：临时仓建在这下面（mktemp -d，700） */
  constructor(shell: UserShell, git: string, workParent: string, now: () => Date) {
    this.shell = shell;
    this.git = git;
    this.workParent = workParent;
    this.now = now;
  }

  private async runGit(
    directory: string,
    args: readonly string[],
  ): Promise<{ readonly ok: boolean; readonly output: string }> {
    const result = await this.shell.run(this.git, ['-C', directory, ...args]);
    return { ok: result.exitCode === 0, output: `${result.stdout}${result.stderr}` };
  }

  private async mustGit(directory: string, args: readonly string[]): Promise<void> {
    const result = await this.runGit(directory, args);
    if (!result.ok) {
      throw new Error(`git ${args[0] ?? ''} failed in canary workspace: ${result.output.trim()}`);
    }
  }

  /** 建临时仓：作者与提交者都是配置里的身份（网关核身份） */
  private async open(identity: Identity): Promise<string> {
    const made = await this.shell.run('/usr/bin/mktemp', [
      '-d',
      `${this.workParent}/gg-canary.XXXXXX`,
    ]);
    const directory = made.stdout.trim();
    if (directory === '' || made.exitCode !== 0) {
      throw new Error(`cannot create canary workspace: ${made.stderr.trim()}`);
    }
    await this.mustGit(directory, ['-c', 'init.defaultBranch=main', 'init', '--quiet']);
    await this.mustGit(directory, ['config', 'user.name', identity.name]);
    await this.mustGit(directory, ['config', 'user.email', identity.email]);
    return directory;
  }

  private async writeFile(directory: string, file: string, content: string): Promise<void> {
    const result = await this.shell.run(
      '/bin/sh',
      ['-c', WRITE_FILE_SCRIPT, 'sh', `${directory}/${file}`],
      { stdin: content },
    );
    if (result.exitCode !== 0) {
      throw new Error(`cannot write ${file} in canary workspace: ${result.stderr.trim()}`);
    }
  }

  private branchName(): string {
    const seconds = String(Math.floor(this.now().getTime() / 1000));
    return `gg-probe-${seconds}-${randomBytes(3).toString('hex')}`;
  }

  /** 提交一个文件推到新分支；推上了就删分支 */
  private async probe(
    directory: string,
    canary: GithubRepository,
    file: string,
    content: string,
  ): Promise<ProbeResult> {
    await this.writeFile(directory, file, content);
    await this.mustGit(directory, ['add', '-A']);
    await this.mustGit(directory, ['commit', '--quiet', '-m', `gitgator probe ${file}`]);
    const remote = `gitgator::https://github.com/${canary.owner}/${canary.name}.git`;
    const branch = `refs/heads/${this.branchName()}`;
    // --no-verify 同旧版：客户端 pre-push 不该替网关作答，拒绝必须来自网关
    const pushed = await this.runGit(directory, ['push', '--no-verify', remote, `HEAD:${branch}`]);
    if (!pushed.ok) {
      return { isPushed: false, output: pushed.output, isBranchLeft: false };
    }
    // 空 canary 的首个分支成了默认分支，GitHub 不让删：只提示（同旧版）
    const deleted = await this.runGit(directory, ['push', '--no-verify', remote, `:${branch}`]);
    return { isPushed: true, output: pushed.output, isBranchLeft: !deleted.ok };
  }

  private async inWorkspace<T>(
    identity: Identity,
    work: (directory: string) => Promise<T>,
  ): Promise<T> {
    const directory = await this.open(identity);
    try {
      return await work(directory);
    } finally {
      await this.shell.run('/bin/rm', ['-rf', '--', directory]);
    }
  }

  /** 经网关推一个普通文件 */
  push(canary: GithubRepository, identity: Identity): Promise<ProbeResult> {
    return this.inWorkspace(identity, (directory) =>
      this.probe(directory, canary, 'probe.txt', `gitgator probe ${this.now().toISOString()}\n`),
    );
  }

  /**
   * 闸门负例：推形似 AWS key 的文件必须被网关扫描器拦下；返回 undefined = 通过。
   * 负例与正例各用一个独立临时仓（被拒的提交还留在本地历史里）
   */
  async gateSecret(canary: GithubRepository, identity: Identity): Promise<GateIssue | undefined> {
    const name = `${canary.owner}/${canary.name}`;
    const secret = await this.inWorkspace(identity, (directory) =>
      this.probe(directory, canary, GATE_SECRET_FILE, gateSecretContent()),
    );
    if (secret.isPushed) {
      return { code: 'gateSecretPassed', canary: name };
    }
    return isScanHit(secret.output)
      ? undefined
      : { code: 'gateSecretNotScanned', canary: name, output: secret.output.slice(0, 500) };
  }

  /** 闸门正例：推 workflow 文件必须成功（写令牌带 workflow scope）；返回 undefined = 通过 */
  async gateWorkflow(canary: GithubRepository, identity: Identity): Promise<GateIssue | undefined> {
    const workflow = await this.inWorkspace(identity, (directory) =>
      this.probe(directory, canary, GATE_WORKFLOW_FILE, 'on: workflow_dispatch\n'),
    );
    return workflow.isPushed
      ? undefined
      : {
          code: 'gateWorkflowFailed',
          canary: `${canary.owner}/${canary.name}`,
          output: workflow.output.slice(0, 500),
        };
  }
}
