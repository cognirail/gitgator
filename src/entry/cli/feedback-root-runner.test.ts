import assert from 'node:assert/strict';
import { test } from 'node:test';

import { selectAdminCatalog } from '../../i18n/admin-catalog.ts';
import type { RootRunner } from '../../port/root-runner.ts';
import { FakeRootRunner, type RootReply } from '../../testing/fake-root-runner.ts';
import { ScriptedPrompter } from '../../testing/scripted-prompter.ts';
import { FeedbackRootRunner } from './feedback-root-runner.ts';

const catalog = selectAdminCatalog('zh');
type RootResult = ReturnType<RootReply>;

function world(exitCode: number): { runner: FeedbackRootRunner; prompter: ScriptedPrompter } {
  const prompter = new ScriptedPrompter([]);
  const inner = new FakeRootRunner(
    new Map([['install-step-five.ts', (): RootResult => ({ exitCode, line: { kind: 'done' } })]]),
  );
  return { runner: new FeedbackRootRunner(inner, prompter, catalog), prompter };
}

void test('要新密码：先提示，验过后转圈，结束按退出码打 ✓', async () => {
  const { runner, prompter } = world(0);
  await runner.run({ entry: 'install-step-five.ts', args: [], isFreshPassword: true });
  const action = 'install-step-five';
  assert.deepEqual(prompter.transcript, [
    `[info] ${catalog.cliMessage({ key: 'rootTip', action })}`,
    `… ${catalog.cliMessage({ key: 'rootRunning', action })}`,
    `✓ ${catalog.cliMessage({ key: 'rootDone', action })}`,
  ]);
});

void test('复用凭据：不提示密码，只转圈；退出码非 0 打 ✗', async () => {
  const { runner, prompter } = world(1);
  await runner.run({ entry: 'install-step-five.ts', args: [], isFreshPassword: false });
  assert.equal(prompter.transcript.length, 2);
  assert.match(prompter.transcript[1] ?? '', /^✗ /u);
});

void test('root 侧逐项验证记录按界面语言渲染成一行，写在转圈上方', async () => {
  const prompter = new ScriptedPrompter([]);
  const inner: RootRunner = {
    run: (request) => {
      request.onAuthenticated?.();
      request.onCheck?.({ key: 'gateClone', canary: 'halo/canary', status: 'ok', elapsedMs: 0 });
      request.onCheck?.({ key: 'gatePush', canary: 'halo/canary', status: 'fail', elapsedMs: 0 });
      return Promise.resolve({ exitCode: 1, line: { kind: 'refused' } });
    },
    forget: () => Promise.resolve(),
  };
  await new FeedbackRootRunner(inner, prompter, catalog).run({
    entry: 'install-step-seven.ts',
    args: [],
    isFreshPassword: false,
  });
  const gateClone = catalog.checkRecord({
    key: 'gateClone',
    canary: 'halo/canary',
    status: 'ok',
    elapsedMs: 0,
  });
  const gatePush = catalog.checkRecord({
    key: 'gatePush',
    canary: 'halo/canary',
    status: 'fail',
    elapsedMs: 0,
  });
  assert.deepEqual(prompter.transcript.slice(1, 3), [`| ✓ ${gateClone}`, `| ✗ ${gatePush}`]);
});
