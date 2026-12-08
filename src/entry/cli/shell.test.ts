// CLI 外壳：命令表分发、help / --help / completion、status 行与 CheckRow 渲染。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { selectAdminCatalog } from '../../i18n/admin-catalog.ts';
import { selectCatalog } from '../../i18n/catalog.ts';
import { FakeDesktop } from '../../testing/fake-desktop.ts';
import { FakeProcessRunner } from '../../testing/fake-process-runner.ts';
import { FakeRootRunner } from '../../testing/fake-root-runner.ts';
import { MemoryFileSystem } from '../../testing/memory-file-system.ts';
import { MemoryPathInspector } from '../../testing/memory-path-inspector.ts';
import { ScriptedPrompter } from '../../testing/scripted-prompter.ts';
import { COMMANDS, dispatch } from './commands.ts';
import type { CliContext, CommandSpec } from './context.ts';
import { formatHelp, zshCompletion } from './help.ts';
import { formatCheckRows, renderCheckRows } from './render-check-rows.ts';
import { collectStatus, statusRows } from './status.ts';

function fakeContext(): { readonly context: CliContext; readonly output: string[] } {
  const output: string[] = [];
  const context: CliContext = {
    language: 'en',
    catalog: selectCatalog('en'),
    prompter: new ScriptedPrompter([]),
    desktop: new FakeDesktop(),
    rootRunner: new FakeRootRunner(new Map()),
    runner: new FakeProcessRunner([]),
    user: 'alice',
    home: '/home/alice',
    env: {},
    write: (text) => {
      output.push(text);
    },
  };
  return { context, output };
}

function spec(name: string, isDaily: boolean, calls: string[][]): CommandSpec {
  return {
    name,
    isDaily,
    usage: `${name} [x]`,
    run: (_context, args): Promise<number> => {
      calls.push([name, ...args]);
      return Promise.resolve(name === 'status' ? 1 : 0);
    },
  };
}

void test('分发：无参数跑 status 再列日常命令；--help 只打用法不执行；认不出的命令退出 1', async () => {
  const calls: string[][] = [];
  const commands = [spec('status', true, calls), spec('rotate', false, calls)];
  const bare = fakeContext();
  assert.equal(await dispatch(bare.context, commands, []), 1);
  assert.deepEqual(calls, [['status']]);
  assert.equal(bare.output.join(''), '\n  gitgator status [x]\n\n  gitgator help --all\n');

  const help = fakeContext();
  assert.equal(await dispatch(help.context, commands, ['rotate', '--help']), 0);
  assert.deepEqual(help.output, ['usage: gitgator rotate [x]\n']);
  assert.equal(calls.length, 1);

  assert.equal(await dispatch(fakeContext().context, commands, ['rotate', 'a']), 0);
  assert.deepEqual(calls.at(-1), ['rotate', 'a']);
  assert.equal(await dispatch(fakeContext().context, commands, ['nope']), 1);
});

void test('命令表：名字唯一，日常命令恰好是 6 个，help 与补全都从表里生成', async () => {
  const names = COMMANDS.map((command) => command.name);
  assert.equal(new Set(names).size, names.length);
  assert.deepEqual(
    COMMANDS.filter((command) => command.isDaily).map((command) => command.name),
    ['status', 'doctor', 'log', 'allow', 'visibility', 'update'],
  );
  assert.ok(formatHelp(COMMANDS, true).includes('gitgator uninstall [--dry-run] [--purge]'));
  assert.ok(!formatHelp(COMMANDS, false).includes('uninstall'));
  const completion = zshCompletion(COMMANDS);
  assert.ok(completion.startsWith('#compdef gitgator\n'));
  for (const name of names) {
    assert.ok(completion.includes(`'${name}:`), name);
  }
  const { context, output } = fakeContext();
  assert.equal(await dispatch(context, COMMANDS, ['completion', 'zsh']), 0);
  assert.equal(output.join(''), completion);
  for (const flag of ['--help', '-h']) {
    const top = fakeContext();
    assert.equal(await dispatch(top.context, COMMANDS, [flag]), 0, flag);
    assert.equal(top.output.join(''), formatHelp(COMMANDS, false), flag);
  }
});

void test('status：做完的步 ✓，第一个没做的步 ✗ 带续装命令；版本目录与提交', () => {
  const commit = 'a'.repeat(40);
  const catalog = selectAdminCatalog('en');
  assert.deepEqual(
    statusRows({ doneSteps: [4, 5], release: `${'b'.repeat(64)}-x1`, commit }, catalog).map(
      (row) => [row.status, row.text, row.next],
    ),
    [
      ['ok', 'Install step 4 done', undefined],
      ['ok', 'Install step 5 done', undefined],
      ['fail', 'Install step 6 not done yet', 'gitgator install 6'],
      ['ok', `Installed version ${'b'.repeat(12)}, commit ${commit}`, undefined],
    ],
  );
  const rows = statusRows(
    { doneSteps: [4, 5, 6, 7], release: 'legacy', commit: undefined },
    catalog,
  );
  assert.equal(rows.at(-1)?.status, 'warn');
  assert.match(rows.at(-1)?.text ?? '', /legacy \(bash\) version is installed/);
  assert.equal(rows.at(-1)?.next, 'gitgator update');
  const unrecorded = statusRows(
    { doneSteps: [4, 5, 6, 7], release: `${'c'.repeat(16)}-x`, commit: undefined },
    catalog,
  );
  assert.equal(unrecorded.at(-1)?.status, 'warn');
  assert.match(unrecorded.at(-1)?.text ?? '', /commit not recorded/);
  assert.equal(
    statusRows({ doneSteps: [], release: undefined, commit: undefined }, catalog).length,
    2,
  );
});

void test('CheckRow 渲染：符号 + 说明，下一条命令另起一行；有 fail 退出 1', () => {
  const rows = [
    { id: 'a', status: 'ok', text: 'fine' },
    { id: 'b', status: 'warn', text: 'soon', next: 'gitgator read-token' },
  ] as const;
  assert.equal(formatCheckRows(rows), '✓ fine\n⚠ soon\n    gitgator read-token\n');
  const written: string[] = [];
  const write = (text: string): void => {
    written.push(text);
  };
  assert.equal(renderCheckRows(write, rows), 0);
  assert.equal(renderCheckRows(write, [{ id: 'c', status: 'fail', text: 'bad' }]), 1);
  assert.equal(written.at(-1), '✗ bad\n');
});

void test('collectStatus 读阶段标记、固定入口指向的版本目录、<state>/release', async () => {
  const layout = { entry: '/lib/gitgator', releases: '/lib/releases', state: '/state', links: [] };
  const commit = 'c'.repeat(40);
  const inspector = new MemoryPathInspector({
    '/state/stage4': {},
    '/state/stage5': {},
    '/lib/gitgator': { kind: 'symlink', target: '/lib/releases/abc-1' },
    '/lib/releases/abc-1': { kind: 'directory' },
  });
  const files = new MemoryFileSystem({ '/state/release': `${commit}\n` });
  assert.deepEqual(await collectStatus(layout, inspector, files), {
    doneSteps: [4, 5],
    release: 'abc-1',
    commit,
  });
  const legacy = new MemoryPathInspector({ '/lib/gitgator': { kind: 'directory' } });
  const migrated = await collectStatus(layout, legacy, files);
  assert.equal(migrated.release, 'legacy');
  assert.deepEqual(
    await collectStatus(layout, new MemoryPathInspector({}), new MemoryFileSystem({})),
    {
      doneSteps: [],
      release: undefined,
      commit: undefined,
    },
  );
});
