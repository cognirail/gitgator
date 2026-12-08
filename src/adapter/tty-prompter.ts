// 终端交互，手写不依赖 npm（安装后的版本目录没有 node_modules）：读写 /dev/tty，stdin / stdout 被管道占用时也能问。
// 逐键读用 raw mode；按键解析、行编辑、选择器状态与渲染都是纯函数（见单测），类里只管读写与重画。
// 打不开 /dev/tty（CI、无控制终端）→ PlainPrompter：confirm 回默认值，其余抛 PromptUnavailableError，提示行写 stderr。
// Ctrl-C / Esc 视为取消：password / text / select 返回 undefined，confirm 返回 false（取消即不同意）。
import { closeSync, openSync } from 'node:fs';
import tty from 'node:tty';

import {
  type Choice,
  type NoteLevel,
  type Prompter,
  PromptUnavailableError,
  type Spinner,
} from '../port/prompter.ts';

/** 按显示宽度截到 columns 列以内（由组装层传 i18n 的 truncateToWidth；adapter 不能依赖 i18n） */
export type Fit = (line: string, columns: number) => string;

const ESC = String.fromCodePoint(0x1b);
const CSI = `${ESC}[`;
const HIDE_CURSOR = `${CSI}?25l`;
const SHOW_CURSOR = `${CSI}?25h`;
const CLEAR_LINE = `\r${CSI}2K`;
const CLEAR_DOWN = `${CSI}J`;
const FINAL_BYTE_LOW = 0x40;
const FINAL_BYTE_HIGH = 0x7e;
const SS3_LENGTH = 3;
const SPACE = ' ';
export const SPINNER_FRAMES = ['⠖', '⠲', '⠴', '⠦'] as const;
const SPINNER_INTERVAL_MS = 80;
const DEFAULT_COLUMNS = 80;
const DEFAULT_ROWS = 24;
/** 选择器上下各留的行：问题行、位置行、余量 */
const SELECTOR_CHROME_ROWS = 4;
const MIN_PAGE_SIZE = 3;

type KeyName =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'home'
  | 'end'
  | 'pageUp'
  | 'pageDown'
  | 'enter'
  | 'backspace'
  | 'tab'
  | 'escape'
  | 'cancel';

export type Key = { readonly name: KeyName } | { readonly name: 'text'; readonly text: string };

const SEQUENCES: ReadonlyMap<string, KeyName> = new Map([
  [`${CSI}A`, 'up'],
  [`${ESC}OA`, 'up'],
  [`${CSI}B`, 'down'],
  [`${ESC}OB`, 'down'],
  [`${CSI}C`, 'right'],
  [`${ESC}OC`, 'right'],
  [`${CSI}D`, 'left'],
  [`${ESC}OD`, 'left'],
  [`${CSI}H`, 'home'],
  [`${ESC}OH`, 'home'],
  [`${CSI}1~`, 'home'],
  [`${CSI}F`, 'end'],
  [`${ESC}OF`, 'end'],
  [`${CSI}4~`, 'end'],
  [`${CSI}5~`, 'pageUp'],
  [`${CSI}6~`, 'pageDown'],
]);

const CONTROLS: ReadonlyMap<string, KeyName> = new Map([
  ['\r', 'enter'],
  ['\n', 'enter'],
  [String.fromCodePoint(0x7f), 'backspace'],
  ['\b', 'backspace'],
  ['\t', 'tab'],
  [String.fromCodePoint(0x03), 'cancel'],
  [String.fromCodePoint(0x04), 'cancel'],
]);

function escapeLength(chunk: string, start: number): number {
  const next = chunk[start + 1];
  if (next === 'O') {
    return Math.min(SS3_LENGTH, chunk.length - start);
  }
  if (next !== '[') {
    return 1;
  }
  let end = start + 2;
  while (end < chunk.length) {
    const code = chunk.codePointAt(end) ?? 0;
    if (code >= FINAL_BYTE_LOW && code <= FINAL_BYTE_HIGH) {
      return end + 1 - start;
    }
    end += 1;
  }
  return chunk.length - start;
}

/** 一次 data 事件可能含多个键（粘贴、快速连按）：可打印字符合并成一段 text，认不出的转义序列与控制字符丢掉 */
export function parseKeys(chunk: string): Key[] {
  const keys: Key[] = [];
  let text = '';
  const flush = (): void => {
    if (text !== '') {
      keys.push({ name: 'text', text });
      text = '';
    }
  };
  let index = 0;
  while (index < chunk.length) {
    const char = chunk[index] ?? '';
    if (char === ESC) {
      flush();
      const length = escapeLength(chunk, index);
      const name = length === 1 ? 'escape' : SEQUENCES.get(chunk.slice(index, index + length));
      if (name !== undefined) {
        keys.push({ name });
      }
      index += length;
      continue;
    }
    const control = CONTROLS.get(char);
    if (control !== undefined) {
      flush();
      keys.push({ name: control });
    } else if (char >= SPACE) {
      text += char;
    }
    index += 1;
  }
  flush();
  return keys;
}

export type Outcome = 'submit' | 'cancel';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** 回车提交；Esc / Ctrl-C 取消（行编辑与选择器共用） */
const OUTCOMES: Partial<Record<Key['name'], Outcome>> = {
  enter: 'submit',
  escape: 'cancel',
  cancel: 'cancel',
};

/** 单行输入：退格删最后一个字素，回车提交，Esc / Ctrl-C 取消，方向键忽略 */
export function editLine(
  buffer: string,
  key: Key,
): { readonly buffer: string; readonly outcome?: Outcome } {
  if (key.name === 'text') {
    return { buffer: buffer + key.text };
  }
  if (key.name === 'backspace') {
    const parts = [...segmenter.segment(buffer)];
    return { buffer: parts.slice(0, -1).reduce((kept, part) => kept + part.segment, '') };
  }
  const outcome = OUTCOMES[key.name];
  return outcome === undefined ? { buffer } : { buffer, outcome };
}

export function confirmSuffix(isDefaultYes: boolean): string {
  return isDefaultYes ? '[Y/n]' : '[y/N]';
}

/** 空回车取默认；y / yes / n / no（不分大小写）；其他返回 undefined，调用方重问 */
export function parseConfirm(answer: string, isDefaultYes: boolean): boolean | undefined {
  const word = answer.trim().toLowerCase();
  if (word === '') {
    return isDefaultYes;
  }
  if (word === 'y' || word === 'yes') {
    return true;
  }
  return word === 'n' || word === 'no' ? false : undefined;
}

export interface SelectorState {
  readonly cursor: number;
  /** 当前页第一项的下标 */
  readonly offset: number;
  readonly picked: ReadonlySet<number>;
}

export interface SelectorShape {
  readonly count: number;
  readonly pageSize: number;
  readonly isMulti: boolean;
}

function scrolled(state: SelectorState, cursor: number, pageSize: number): SelectorState {
  let offset = state.offset;
  if (cursor < offset) {
    offset = cursor;
  } else if (cursor >= offset + pageSize) {
    offset = cursor - pageSize + 1;
  }
  return { ...state, cursor, offset };
}

type Move = (cursor: number, shape: SelectorShape) => number;

const MOVES: Partial<Record<Key['name'], Move>> = {
  up: (cursor, shape) => (cursor - 1 + shape.count) % shape.count,
  down: (cursor, shape) => (cursor + 1) % shape.count,
  pageUp: (cursor, shape) => Math.max(0, cursor - shape.pageSize),
  pageDown: (cursor, shape) => Math.min(shape.count - 1, cursor + shape.pageSize),
  home: () => 0,
  end: (_, shape) => shape.count - 1,
};

/** ↑↓ 循环移动，PgUp / PgDn 翻页，Home / End 到头尾，多选时空格切换勾选 */
export function stepSelector(
  state: SelectorState,
  key: Key,
  shape: SelectorShape,
): { readonly state: SelectorState; readonly outcome?: Outcome } {
  const move = MOVES[key.name];
  if (move !== undefined) {
    return { state: scrolled(state, move(state.cursor, shape), shape.pageSize) };
  }
  if (key.name === 'text') {
    if (!shape.isMulti || key.text !== SPACE) {
      return { state };
    }
    const picked = new Set(state.picked);
    if (!picked.delete(state.cursor)) {
      picked.add(state.cursor);
    }
    return { state: { ...state, picked } };
  }
  const outcome = OUTCOMES[key.name];
  return outcome === undefined ? { state } : { state, outcome };
}

export interface Paint {
  readonly accent: (text: string) => string;
  readonly dim: (text: string) => string;
  readonly success: (text: string) => string;
  readonly warn: (text: string) => string;
  readonly error: (text: string) => string;
}

function sgr(open: number): (text: string) => string {
  return (text) => `${CSI}${String(open)}m${text}${CSI}0m`;
}

const COLOR_PAINT: Paint = {
  accent: sgr(36),
  dim: sgr(2),
  success: sgr(32),
  warn: sgr(33),
  error: sgr(31),
};
const PLAIN_PAINT: Paint = {
  accent: String,
  dim: String,
  success: String,
  warn: String,
  error: String,
};

/** NO_COLOR 非空（no-color.org）、TERM=dumb、输出不是终端：不上色 */
export function choosePaint(
  env: Readonly<Record<string, string | undefined>>,
  isTty: boolean,
): Paint {
  const isColor =
    isTty && (env.NO_COLOR === undefined || env.NO_COLOR === '') && env.TERM !== 'dumb';
  return isColor ? COLOR_PAINT : PLAIN_PAINT;
}

const NOTE_MARKS: Readonly<Record<NoteLevel, (paint: Paint) => string>> = {
  success: (paint) => `${paint.success('✓')} `,
  error: (paint) => `${paint.error('✗')} `,
  warn: (paint) => `${paint.warn('⚠')} `,
  step: (paint) => `${paint.accent('➤')} `,
  info: () => '  ',
};

export function formatNote(level: NoteLevel, text: string, paint: Paint): string {
  return `${NOTE_MARKS[level](paint)}${text}`;
}

export interface SelectorView {
  readonly isMulti: boolean;
  readonly pageSize: number;
  readonly columns: number;
  readonly paint: Paint;
  readonly fit: Fit;
}

/** 问题行 + 当前页各项（先按宽度截断再上色，保证不折行，重画时上移的行数才对）+ 超过一页时的位置行 */
export function renderSelector(
  message: string,
  choices: readonly Pick<Choice<unknown>, 'label' | 'hint'>[],
  state: SelectorState,
  view: SelectorView,
): string[] {
  const width = Math.max(1, view.columns - 1);
  const lines = [`${view.paint.accent('?')} ${view.fit(message, width - 2)}`];
  const end = Math.min(choices.length, state.offset + view.pageSize);
  for (let index = state.offset; index < end; index++) {
    const choice = choices[index];
    if (choice === undefined) {
      break;
    }
    const pointer = index === state.cursor ? '❯' : ' ';
    const box = state.picked.has(index) ? '◉' : '◯';
    const mark = view.isMulti ? `${box} ` : '';
    const hint = choice.hint === undefined ? '' : ` — ${choice.hint}`;
    const line = view.fit(`${pointer} ${mark}${choice.label}${hint}`, width);
    lines.push(index === state.cursor ? view.paint.accent(line) : line);
  }
  if (choices.length > view.pageSize) {
    lines.push(view.paint.dim(`  (${String(state.cursor + 1)}/${String(choices.length)})`));
  }
  return lines;
}

/** 没有终端：只能回默认值或拒绝；提示行照样写 stderr（不上色） */
export class PlainPrompter implements Prompter {
  private readonly write: (text: string) => void;
  readonly isInteractive = false;

  constructor(write: (text: string) => void) {
    this.write = write;
  }

  password(message: string): Promise<string | undefined> {
    return Promise.reject(new PromptUnavailableError(message));
  }

  text(message: string): Promise<string | undefined> {
    return Promise.reject(new PromptUnavailableError(message));
  }

  confirm(_message: string, isDefaultYes: boolean): Promise<boolean> {
    return Promise.resolve(isDefaultYes);
  }

  select<T>(message: string): Promise<T | undefined> {
    return Promise.reject(new PromptUnavailableError(message));
  }

  multiselect<T>(message: string): Promise<readonly T[] | undefined> {
    return Promise.reject(new PromptUnavailableError(message));
  }

  spin(text: string): Spinner {
    this.note('step', text);
    return {
      update: (next): void => {
        this.note('step', next);
      },
      stop: (isSuccess, done): void => {
        this.note(isSuccess ? 'success' : 'error', done);
      },
      print: (text): void => {
        this.write(text.endsWith('\n') ? text : `${text}\n`);
      },
    };
  }

  note(level: NoteLevel, text: string): void {
    this.write(`${formatNote(level, text, PLAIN_PAINT)}\n`);
  }
}

export class TtyPrompter implements Prompter {
  private readonly input: tty.ReadStream;
  private readonly output: tty.WriteStream;
  private readonly paint: Paint;
  private readonly fit: Fit;
  readonly isInteractive = true;

  constructor(input: tty.ReadStream, output: tty.WriteStream, paint: Paint, fit: Fit) {
    this.input = input;
    this.output = output;
    this.paint = paint;
    this.fit = fit;
    this.input.setEncoding('utf8');
    this.input.unref();
    // 进程中途退出（异常、信号）也要把终端还原：光标可见、退出 raw mode
    process.once('exit', () => {
      this.output.write(SHOW_CURSOR);
      this.input.setRawMode(false);
    });
  }

  private get columns(): number {
    return this.output.columns > 0 ? this.output.columns : DEFAULT_COLUMNS;
  }

  /** raw mode 逐键交给 isFinishedBy，返回 true 即停；同一 data 里后面的键丢掉 */
  private readKeys(isFinishedBy: (key: Key) => boolean): Promise<void> {
    return new Promise((resolve) => {
      const onData = (chunk: string): void => {
        for (const key of parseKeys(chunk)) {
          if (isFinishedBy(key)) {
            this.input.off('data', onData);
            this.input.setRawMode(false);
            this.input.pause();
            this.input.unref();
            resolve();
            return;
          }
        }
      };
      this.input.ref();
      this.input.setRawMode(true);
      this.input.on('data', onData);
      this.input.resume();
    });
  }

  private async readLine(
    prompt: string,
    isEchoed: boolean,
    initial = '',
  ): Promise<string | undefined> {
    let buffer = initial;
    let outcome: Outcome | undefined;
    // shortcut: 输入超过一行宽时重画会错位；令牌与短文本用不到，要长文本编辑再按行数重画
    const draw = (): void => {
      this.output.write(`${CLEAR_LINE}${prompt}${isEchoed ? buffer : ''}`);
    };
    draw();
    await this.readKeys((key) => {
      const next = editLine(buffer, key);
      buffer = next.buffer;
      outcome = next.outcome;
      draw();
      return outcome !== undefined;
    });
    this.output.write('\n');
    return outcome === 'submit' ? buffer : undefined;
  }

  private question(message: string): string {
    return `${this.paint.accent('?')} ${message} `;
  }

  private async choose(
    message: string,
    choices: readonly Choice<unknown>[],
    isMulti: boolean,
    picked: ReadonlySet<number>,
  ): Promise<SelectorState | undefined> {
    const rows = this.output.rows > 0 ? this.output.rows : DEFAULT_ROWS;
    const pageSize = Math.min(choices.length, Math.max(MIN_PAGE_SIZE, rows - SELECTOR_CHROME_ROWS));
    const shape: SelectorShape = { count: choices.length, pageSize, isMulti };
    let state: SelectorState = { cursor: 0, offset: 0, picked };
    let drawn = 0;
    const draw = (lines: readonly string[]): void => {
      const up = drawn > 0 ? `${CSI}${String(drawn)}A` : '';
      this.output.write(`${up}\r${CLEAR_DOWN}${lines.join('\n')}\n`);
      drawn = lines.length;
    };
    const view = { isMulti, pageSize, columns: this.columns, paint: this.paint, fit: this.fit };
    let outcome: Outcome | undefined;
    this.output.write(HIDE_CURSOR);
    draw(renderSelector(message, choices, state, view));
    await this.readKeys((key) => {
      const next = stepSelector(state, key, shape);
      state = next.state;
      outcome = next.outcome;
      if (outcome === undefined) {
        draw(renderSelector(message, choices, state, view));
      }
      return outcome !== undefined;
    });
    const chosen =
      outcome === 'submit'
        ? choices
            .filter((_, index) => (isMulti ? state.picked.has(index) : index === state.cursor))
            .map((choice) => choice.label)
            .join(', ')
        : '';
    const summary = this.fit(`${message} · ${chosen}`, this.columns - 3);
    draw([`${this.paint.accent('?')} ${summary}`]);
    this.output.write(SHOW_CURSOR);
    return outcome === 'submit' ? state : undefined;
  }

  async password(message: string): Promise<string | undefined> {
    const value = await this.readLine(this.question(message), false);
    return value === '' ? undefined : value;
  }

  async text(
    message: string,
    options?: { readonly initial?: string },
  ): Promise<string | undefined> {
    const value = await this.readLine(this.question(message), true, options?.initial);
    return value === '' ? undefined : value;
  }

  async confirm(message: string, isDefaultYes: boolean): Promise<boolean> {
    const prompt = this.question(`${message} ${this.paint.dim(confirmSuffix(isDefaultYes))}`);
    for (;;) {
      const answer = await this.readLine(prompt, true);
      if (answer === undefined) {
        return false;
      }
      const verdict = parseConfirm(answer, isDefaultYes);
      if (verdict !== undefined) {
        return verdict;
      }
    }
  }

  async select<T>(message: string, choices: readonly Choice<T>[]): Promise<T | undefined> {
    if (choices.length === 0) {
      return undefined;
    }
    const state = await this.choose(message, choices, false, new Set());
    return state === undefined ? undefined : choices[state.cursor]?.value;
  }

  async multiselect<T>(
    message: string,
    choices: readonly Choice<T>[],
    initial: readonly T[],
  ): Promise<readonly T[] | undefined> {
    if (choices.length === 0) {
      return [];
    }
    const picked = new Set<number>();
    for (const [index, choice] of choices.entries()) {
      if (initial.includes(choice.value)) {
        picked.add(index);
      }
    }
    const state = await this.choose(message, choices, true, picked);
    return state === undefined
      ? undefined
      : choices.filter((_, index) => state.picked.has(index)).map((choice) => choice.value);
  }

  spin(text: string): Spinner {
    let current = text;
    let frame = 0;
    const draw = (): void => {
      const glyph = SPINNER_FRAMES[frame % SPINNER_FRAMES.length] ?? '';
      const line = this.fit(current, this.columns - 3);
      this.output.write(`${CLEAR_LINE}${this.paint.accent(glyph)} ${line}`);
      frame += 1;
    };
    this.output.write(HIDE_CURSOR);
    draw();
    const timer = setInterval(draw, SPINNER_INTERVAL_MS);
    timer.unref();
    return {
      update: (next): void => {
        current = next;
        draw();
      },
      stop: (isSuccess, done): void => {
        clearInterval(timer);
        this.output.write(`${CLEAR_LINE}${SHOW_CURSOR}`);
        this.note(isSuccess ? 'success' : 'error', done);
      },
      print: (text): void => {
        const line = text.endsWith('\n') ? text : `${text}\n`;
        this.output.write(`${CLEAR_LINE}${line}`);
        draw();
      },
    };
  }

  note(level: NoteLevel, text: string): void {
    this.output.write(`${formatNote(level, text, this.paint)}\n`);
  }
}

/** 打开 /dev/tty（读、写各一个描述符）；打不开或不是终端就退回 PlainPrompter */
export function openPrompter(
  env: Readonly<Record<string, string | undefined>>,
  fit: Fit,
): Prompter {
  let readFd: number;
  let writeFd: number;
  try {
    readFd = openSync('/dev/tty', 'r');
    writeFd = openSync('/dev/tty', 'w');
  } catch {
    // 没有控制终端（ENXIO / ENOENT 等）：属于预期的运行环境，按非交互处理，不是错误
    return new PlainPrompter((text) => process.stderr.write(text));
  }
  if (!tty.isatty(readFd) || !tty.isatty(writeFd)) {
    closeSync(readFd);
    closeSync(writeFd);
    return new PlainPrompter((text) => process.stderr.write(text));
  }
  const output = new tty.WriteStream(writeFd);
  return new TtyPrompter(new tty.ReadStream(readFd), output, choosePaint(env, true), fit);
}
