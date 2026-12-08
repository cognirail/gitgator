// 按脚本作答的 Prompter：每次提问从 answers 队首取一个答案，类型不对或用完就抛（测试据此发现多问 / 少问）。
// 所有问题与输出按顺序记进 transcript，测试断言「问了什么、打了什么」。
import type { Choice, NoteLevel, Prompter, Spinner } from '../port/prompter.ts';

export type ScriptedAnswer =
  | { readonly kind: 'password'; readonly value: string | undefined }
  | { readonly kind: 'text'; readonly value: string | undefined }
  | { readonly kind: 'confirm'; readonly value: boolean }
  | { readonly kind: 'select'; readonly value: unknown }
  | { readonly kind: 'multiselect'; readonly value: readonly unknown[] | undefined };

export class ScriptedPrompter implements Prompter {
  private readonly answers: ScriptedAnswer[];
  readonly isInteractive: boolean;
  readonly transcript: string[] = [];

  constructor(answers: readonly ScriptedAnswer[], isInteractive = true) {
    this.answers = [...answers];
    this.isInteractive = isInteractive;
  }

  private take<K extends ScriptedAnswer['kind']>(
    kind: K,
    message: string,
  ): Extract<ScriptedAnswer, { kind: K }> {
    this.transcript.push(`? ${message}`);
    const answer = this.answers.shift();
    if (answer?.kind !== kind) {
      throw new Error(
        `unexpected prompt (${kind}): ${message}; next answer: ${answer?.kind ?? 'none'}`,
      );
    }
    return answer as Extract<ScriptedAnswer, { kind: K }>;
  }

  password(message: string): Promise<string | undefined> {
    return Promise.resolve(this.take('password', message).value);
  }

  text(message: string): Promise<string | undefined> {
    return Promise.resolve(this.take('text', message).value);
  }

  confirm(message: string): Promise<boolean> {
    return Promise.resolve(this.take('confirm', message).value);
  }

  select<T>(message: string, choices: readonly Choice<T>[]): Promise<T | undefined> {
    const { value } = this.take('select', message);
    return Promise.resolve(choices.find((choice) => choice.value === value)?.value);
  }

  multiselect<T>(
    message: string,
    choices: readonly Choice<T>[],
  ): Promise<readonly T[] | undefined> {
    const { value } = this.take('multiselect', message);
    return Promise.resolve(
      value === undefined
        ? undefined
        : choices.filter((choice) => value.includes(choice.value)).map((choice) => choice.value),
    );
  }

  spin(text: string): Spinner {
    this.transcript.push(`… ${text}`);
    return {
      update: (next: string): void => {
        this.transcript.push(`… ${next}`);
      },
      stop: (isSuccess: boolean, result: string): void => {
        this.transcript.push(`${isSuccess ? '✓' : '✗'} ${result}`);
      },
      print: (text: string): void => {
        this.transcript.push(`| ${text.trimEnd()}`);
      },
    };
  }

  note(level: NoteLevel, text: string): void {
    this.transcript.push(`[${level}] ${text}`);
  }

  /** 测试末尾调用：脚本里还有没用掉的答案就说明少问了 */
  assertDone(): void {
    if (this.answers.length > 0) {
      throw new Error(`${String(this.answers.length)} scripted answers left unused`);
    }
  }
}
