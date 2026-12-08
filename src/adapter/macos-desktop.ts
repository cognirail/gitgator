// macOS 桌面动作（以你的账号）：open 开网页，pbcopy 清剪贴板，$VISUAL / $EDITOR 改文件。
// 编辑器按 git 的做法经 sh 拉起（EDITOR 可以带参数，如 "code -w"）；都没设就 open -t 用系统文本编辑器，
// 它关文档不退出进程，所以改完由人按回车确认（waitForEnter 由组装层接 Prompter）。
import path from 'node:path';

import type { Desktop } from '../port/desktop.ts';
import type { ProcessRunner } from '../port/process-runner.ts';
import { runWithInheritedStdio } from './inherited-process.ts';

const OPEN = '/usr/bin/open';
const PBCOPY = '/usr/bin/pbcopy';
const SHELL = '/bin/sh';
const TIMEOUT_MS = 30_000;

export class MacosDesktop implements Desktop {
  private readonly runner: ProcessRunner;
  private readonly env: Readonly<Record<string, string>>;
  private readonly waitForEnter: () => Promise<void>;

  constructor(
    runner: ProcessRunner,
    env: Readonly<Record<string, string>>,
    waitForEnter: () => Promise<void>,
  ) {
    this.runner = runner;
    this.env = env;
    this.waitForEnter = waitForEnter;
  }

  async openUrl(url: string): Promise<boolean> {
    const result = await this.runner.run(OPEN, [url], { env: this.env, timeoutMs: TIMEOUT_MS });
    return result.exitCode === 0;
  }

  async clearClipboard(): Promise<void> {
    await this.runner.run(PBCOPY, [], { env: this.env, stdin: '', timeoutMs: TIMEOUT_MS });
  }

  async editFile(file: string): Promise<boolean> {
    const editor = this.env.VISUAL ?? this.env.EDITOR;
    if (editor !== undefined && editor.trim() !== '') {
      const exitCode = await runWithInheritedStdio(SHELL, ['-c', `${editor} "$@"`, editor, file], {
        cwd: path.dirname(file),
        env: this.env,
      });
      return exitCode === 0;
    }
    const result = await this.runner.run(OPEN, ['-t', file], {
      env: this.env,
      timeoutMs: TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      return false;
    }
    await this.waitForEnter();
    return true;
  }
}
