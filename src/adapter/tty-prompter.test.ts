import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type Prompter, PromptUnavailableError } from '../port/prompter.ts';
import {
  choosePaint,
  confirmSuffix,
  editLine,
  formatNote,
  type Key,
  parseConfirm,
  parseKeys,
  PlainPrompter,
  renderSelector,
  type SelectorState,
  stepSelector,
} from './tty-prompter.ts';

const ESC = String.fromCodePoint(0x1b);
const CTRL_C = String.fromCodePoint(0x03);
const DELETE = String.fromCodePoint(0x7f);
const plain = choosePaint({}, false);
const cut = (line: string, columns: number): string =>
  line.length <= columns ? line : `${line.slice(0, columns - 1)}…`;

void test('按键：方向键两种编码、回车、退格、Ctrl-C；粘贴的文字合成一段；认不出的序列丢掉', () => {
  assert.deepEqual(parseKeys(`${ESC}[A${ESC}OB\r`), [
    { name: 'up' },
    { name: 'down' },
    { name: 'enter' },
  ]);
  assert.deepEqual(parseKeys(`ab c${DELETE}${CTRL_C}`), [
    { name: 'text', text: 'ab c' },
    { name: 'backspace' },
    { name: 'cancel' },
  ]);
  assert.deepEqual(parseKeys(`x${ESC}[1;5Py${ESC}`), [
    { name: 'text', text: 'x' },
    { name: 'text', text: 'y' },
    { name: 'escape' },
  ]);
  assert.deepEqual(parseKeys(`${ESC}[5~${ESC}[6~`), [{ name: 'pageUp' }, { name: 'pageDown' }]);
});

void test('行编辑：退格删一个字素，回车提交，Esc 取消', () => {
  assert.deepEqual(editLine('网关', { name: 'backspace' }), { buffer: '网' });
  assert.deepEqual(editLine('é', { name: 'backspace' }), { buffer: '' });
  assert.deepEqual(editLine('a', { name: 'text', text: 'bc' }), { buffer: 'abc' });
  assert.deepEqual(editLine('a', { name: 'enter' }), { buffer: 'a', outcome: 'submit' });
  assert.deepEqual(editLine('a', { name: 'escape' }), { buffer: 'a', outcome: 'cancel' });
  assert.deepEqual(editLine('a', { name: 'left' }), { buffer: 'a' });
});

void test('确认：空回车取默认，y/yes/n/no 不分大小写，其余要重问', () => {
  assert.equal(confirmSuffix(false), '[y/N]');
  assert.equal(confirmSuffix(true), '[Y/n]');
  assert.equal(parseConfirm('', false), false);
  assert.equal(parseConfirm(' ', true), true);
  assert.equal(parseConfirm('YES', false), true);
  assert.equal(parseConfirm('n', true), false);
  assert.equal(parseConfirm('maybe', true), undefined);
});

void test('选择器：循环移动并翻页，多选空格切换，单选空格无效', () => {
  const shape = { count: 5, pageSize: 2, isMulti: true };
  const start: SelectorState = { cursor: 0, offset: 0, picked: new Set() };
  const press = (state: SelectorState, ...keys: Key[]): SelectorState =>
    keys.reduce((current, key) => stepSelector(current, key, shape).state, state);
  assert.deepEqual(press(start, { name: 'up' }), { cursor: 4, offset: 3, picked: new Set() });
  assert.deepEqual(press(start, { name: 'down' }, { name: 'down' }), {
    cursor: 2,
    offset: 1,
    picked: new Set(),
  });
  assert.deepEqual(press(start, { name: 'end' }, { name: 'pageUp' }), {
    cursor: 2,
    offset: 2,
    picked: new Set(),
  });
  const toggled = press(
    start,
    { name: 'text', text: ' ' },
    { name: 'down' },
    { name: 'text', text: ' ' },
  );
  assert.deepEqual([...toggled.picked], [0, 1]);
  assert.deepEqual([...press(toggled, { name: 'text', text: ' ' }).picked], [0]);
  const single = stepSelector(start, { name: 'text', text: ' ' }, { ...shape, isMulti: false });
  assert.equal(single.state.picked.size, 0);
  assert.equal(stepSelector(start, { name: 'enter' }, shape).outcome, 'submit');
  assert.equal(stepSelector(start, { name: 'cancel' }, shape).outcome, 'cancel');
});

void test('选择器渲染：只画当前页，指针与勾选标记，按宽度截断，超过一页给位置', () => {
  const choices = [{ label: 'alpha' }, { label: 'beta', hint: 'second' }, { label: 'gamma' }];
  const lines = renderSelector(
    'pick',
    choices,
    { cursor: 1, offset: 1, picked: new Set([2]) },
    { isMulti: true, pageSize: 2, columns: 15, paint: plain, fit: cut },
  );
  assert.deepEqual(lines, ['? pick', '❯ ◯ beta — se…', '  ◉ gamma', '  (2/3)']);
});

void test('提示行前缀；NO_COLOR 非空或非终端不上色', () => {
  assert.equal(formatNote('success', 'done', plain), '✓ done');
  assert.equal(formatNote('error', 'x', plain), '✗ x');
  assert.equal(formatNote('warn', 'x', plain), '⚠ x');
  assert.equal(formatNote('step', 'x', plain), '➤ x');
  assert.equal(formatNote('info', 'x', plain), '  x');
  assert.equal(choosePaint({ NO_COLOR: '1' }, true).success('a'), 'a');
  assert.notEqual(choosePaint({ NO_COLOR: '' }, true).success('a'), 'a');
  assert.equal(choosePaint({ TERM: 'dumb' }, true).success('a'), 'a');
});

void test('没有终端：confirm 回默认值，要输入的问题拒绝，进度照样逐行写', async () => {
  const written: string[] = [];
  const prompter: Prompter = new PlainPrompter((text) => {
    written.push(text);
  });
  assert.equal(prompter.isInteractive, false);
  assert.equal(await prompter.confirm('go?', true), true);
  await assert.rejects(prompter.password('token'), PromptUnavailableError);
  await assert.rejects(prompter.select('pick', []), PromptUnavailableError);
  const spinner = prompter.spin('step 1');
  spinner.update('step 2');
  spinner.stop(true, 'done');
  assert.deepEqual(written, ['➤ step 1\n', '➤ step 2\n', '✓ done\n']);
});
