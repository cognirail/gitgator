// 终端交互（以你的账号、读写 /dev/tty）。判决不在这里：调用方给选项与默认值，这里只问与画。
// 非 TTY：confirm 返回 isDefaultYes，password / text / select 抛 PromptUnavailableError（调用方据此拒绝或改走参数）。

export interface Choice<T> {
  readonly value: T;
  readonly label: string;
  readonly hint?: string;
}

export interface Spinner {
  /** 换行文字（如 [4/7] 建网关账号 …） */
  update(text: string): void;
  /** 清掉动画行，打一行 ✓ / ✗ 结论 */
  stop(isSuccess: boolean, text: string): void;
  /** 转圈期间别处来的输出（如 root 侧 stderr）：先清掉动画行再原样写出，动画接着画在下面 */
  print(text: string): void;
}

export type NoteLevel = 'info' | 'success' | 'warn' | 'error' | 'step';

export interface Prompter {
  readonly isInteractive: boolean;
  /** 隐藏回显；空输入返回 undefined */
  password(message: string): Promise<string | undefined>;
  text(message: string, options?: { readonly initial?: string }): Promise<string | undefined>;
  /** [y/N] / [Y/n] 由 isDefaultYes 决定 */
  confirm(message: string, isDefaultYes: boolean): Promise<boolean>;
  select<T>(message: string, choices: readonly Choice<T>[]): Promise<T | undefined>;
  multiselect<T>(
    message: string,
    choices: readonly Choice<T>[],
    initial: readonly T[],
  ): Promise<readonly T[] | undefined>;
  spin(text: string): Spinner;
  /** 一行带前缀（✓ ✗ ⚠ ➤）；NO_COLOR 或非 TTY 时不上色 */
  note(level: NoteLevel, text: string): void;
}

export class PromptUnavailableError extends Error {
  constructor(message: string) {
    super(`no terminal for prompt: ${message}`);
    this.name = 'PromptUnavailableError';
  }
}
