// CLI 各子命令共用的组装件与签名：main 组装一次 CliContext，按命令表分发到 (context, args) => 退出码。
import type { Language } from '../../domain/config.ts';
import type { Catalog } from '../../i18n/catalog.ts';
import type { Desktop } from '../../port/desktop.ts';
import type { ProcessRunner } from '../../port/process-runner.ts';
import type { Prompter } from '../../port/prompter.ts';
import type { RootRunner } from '../../port/root-runner.ts';

export interface CliContext {
  readonly language: Language;
  readonly catalog: Catalog;
  readonly prompter: Prompter;
  readonly desktop: Desktop;
  readonly rootRunner: RootRunner;
  readonly runner: ProcessRunner;
  /** 你的账号短名与家目录（CLI 拒绝以 root 运行） */
  readonly user: string;
  readonly home: string;
  /** 子进程继承的环境（已去掉 undefined） */
  readonly env: Readonly<Record<string, string>>;
  /** 结果写到这里（stdout）；进度与提示经 prompter */
  readonly write: (text: string) => void;
}

export type CliCommand = (context: CliContext, args: readonly string[]) => Promise<number>;

export interface CommandSpec {
  readonly name: string;
  /** help 默认只列日常命令（status·doctor·log·allow·visibility·update），其余在 help --all */
  readonly isDaily: boolean;
  /** 一行用法，如 'allow add <owner/repo> <path-glob> <rule-glob> [-m <note>]' */
  readonly usage: string;
  readonly run: CliCommand;
}
