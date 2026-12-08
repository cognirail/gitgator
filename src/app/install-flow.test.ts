import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { AdminSource } from '../domain/admin-issue.ts';
import type { AdminLine } from '../domain/admin-protocol.ts';
import type { RootRun } from '../port/root-runner.ts';
import { FakeDesktop } from '../testing/fake-desktop.ts';
import { FakeRootRunner, type RootReply } from '../testing/fake-root-runner.ts';
import { fakeClassicToken } from '../testing/fake-tokens.ts';
import { ScriptedPrompter, type ScriptedAnswer } from '../testing/scripted-prompter.ts';

import {
  InstallFlow,
  pagesToRevoke,
  WRITE_TOKEN_PAGE,
  type InstallFlowOutcome,
  type InstallStep,
} from './install-flow.ts';
import type { ProbeOutcomeReport, ProbeWant } from './probe.ts';
import type { ReadTokenOutcome } from './read-token.ts';

const DONE: RootReply = () => ({ exitCode: 0, line: { kind: 'done' } });
const TOKEN = fakeClassicToken();
const DENY_FAILED: ProbeOutcomeReport = {
  kind: 'refused',
  issue: {
    code: 'probeFailed',
    results: [
      { owner: 'Halo', channel: 'ssh', outcome: 'ok' },
      { owner: 'Halo', channel: 'https', outcome: 'no' },
      { owner: 'Halo', channel: 'api', outcome: 'info' },
    ],
  },
};

interface Setup {
  readonly done?: readonly InstallStep[];
  /** 默认一键续跑；false = 显式点名 */
  readonly isResume?: boolean;
  readonly marked?: readonly ProbeWant[];
  readonly replies?: ReadonlyMap<string, RootReply>;
  readonly probes?: Partial<Record<ProbeWant, ProbeOutcomeReport[]>>;
  readonly readToken?: ReadTokenOutcome;
  readonly answers: readonly ScriptedAnswer[];
}

interface Run {
  readonly outcome: InstallFlowOutcome;
  readonly root: FakeRootRunner;
  readonly desktop: FakeDesktop;
  readonly prompter: ScriptedPrompter;
}

const ALL_DONE = new Map<string, RootReply>([
  ['install-step-four.ts', DONE],
  ['install-step-five.ts', DONE],
  ['install-step-six.ts', DONE],
  ['install-step-seven.ts', DONE],
]);

async function runFlow(steps: readonly InstallStep[], setup: Setup): Promise<Run> {
  const root = new FakeRootRunner(setup.replies ?? ALL_DONE);
  const desktop = new FakeDesktop();
  const prompter = new ScriptedPrompter(setup.answers);
  const probes = { allow: [...(setup.probes?.allow ?? [])], deny: [...(setup.probes?.deny ?? [])] };
  const outcome = await new InstallFlow({
    prompter,
    desktop,
    rootRunner: root,
    user: 'halo',
    isStageDone: (step): Promise<boolean> => Promise.resolve(setup.done?.includes(step) === true),
    isProbeMarked: (want): Promise<boolean> =>
      Promise.resolve(setup.marked?.includes(want) === true),
    probe: (want): Promise<ProbeOutcomeReport> => {
      const next = probes[want].shift();
      return next === undefined
        ? Promise.reject(new Error(`unexpected probe ${want}`))
        : Promise.resolve(next);
    },
    readToken: (): Promise<ReadTokenOutcome> =>
      Promise.resolve(setup.readToken ?? { kind: 'done', kept: [], issued: ['Halo'] }),
    plan: (step): Promise<readonly string[]> => Promise.resolve([`plan ${String(step)}`]),
    describe: (source: AdminSource, line: AdminLine): string => `${source} ${JSON.stringify(line)}`,
    say: (message): string => JSON.stringify(message),
  }).run(steps, { isResume: setup.isResume ?? true });
  prompter.assertDone();
  return { outcome, root, desktop, prompter };
}

function entries(root: FakeRootRunner): string[] {
  return root.requests.map((request) => `${request.entry} ${request.args.join(' ')}`);
}

void test('一键：4–7 按序跑，第一次 sudo 要新密码、之后沿用，结束 sudo -k', async () => {
  const { outcome, root, desktop } = await runFlow([4, 5, 6, 7], {
    marked: ['deny'],
    probes: { allow: [{ kind: 'passed', results: [] }], deny: [DENY_FAILED] },
    // 计划确认 4、5、6，撤销后确认，计划确认 7
    answers: [
      { kind: 'confirm', value: true },
      { kind: 'confirm', value: true },
      { kind: 'confirm', value: true },
      { kind: 'confirm', value: true },
      { kind: 'confirm', value: true },
    ],
  });
  assert.deepEqual(outcome, { kind: 'done' });
  assert.deepEqual(entries(root), [
    'install-step-four.ts halo',
    'install-step-five.ts halo',
    'install-step-six.ts halo prepare',
    'install-step-six.ts halo finish',
    'install-step-seven.ts halo',
  ]);
  assert.deepEqual(
    root.requests.map((request) => request.isFreshPassword),
    [true, false, false, false, false],
  );
  assert.equal(root.forgotten, 1);
  // probe deny 里只有 ssh 还写得进：只开 ssh key 页
  assert.deepEqual(desktop.opened, ['https://github.com/settings/keys']);
});

void test('断点续：已完成的步跳过，不问也不 sudo', async () => {
  const { outcome, root } = await runFlow([4, 5, 6, 7], {
    done: [4, 5, 6],
    marked: ['deny'],
    answers: [{ kind: 'confirm', value: true }],
  });
  assert.deepEqual(outcome, { kind: 'done' });
  assert.deepEqual(entries(root), ['install-step-seven.ts halo']);
  assert.equal(root.requests[0]?.isFreshPassword, true);
});

void test('显式点名（gitgator install 4）：已有 stage4 标记也照跑', async () => {
  const { outcome, root } = await runFlow([4], {
    done: [4],
    isResume: false,
    answers: [{ kind: 'confirm', value: true }],
  });
  assert.deepEqual(outcome, { kind: 'done' });
  assert.deepEqual(entries(root), ['install-step-four.ts halo']);
});

void test('第 5 步：已登记就不要令牌；要令牌时开申请页、隐藏输入、清剪贴板，令牌只走 stdin', async () => {
  let calls = 0;
  const replies = new Map<string, RootReply>([
    [
      'install-step-five.ts',
      (request: RootRun): ReturnType<RootReply> => {
        calls += 1;
        return request.stdin === ''
          ? { exitCode: 1, line: { kind: 'refused', issue: { code: 'tokenRequired' } } }
          : { exitCode: 0, line: { kind: 'done' } };
      },
    ],
  ]);
  const { outcome, root, desktop } = await runFlow([5], {
    replies,
    answers: [
      { kind: 'confirm', value: true },
      { kind: 'password', value: TOKEN },
    ],
  });
  assert.deepEqual(outcome, { kind: 'done' });
  assert.equal(calls, 2);
  assert.deepEqual(desktop.opened, [WRITE_TOKEN_PAGE]);
  assert.equal(desktop.clipboardCleared, 1);
  assert.equal(root.requests[1]?.stdin, `${TOKEN}\n`);
  assert.equal(
    root.requests.some((request) => request.args.join(' ').includes(TOKEN)),
    false,
  );
});

void test('root 拒绝：停在那一步，后面的不跑，仍 sudo -k', async () => {
  const replies = new Map<string, RootReply>([
    [
      'install-step-four.ts',
      (): ReturnType<RootReply> => ({
        exitCode: 1,
        line: { kind: 'refused', issue: { code: 'foreignAccount' } },
      }),
    ],
  ]);
  const { outcome, root } = await runFlow([4, 5], {
    replies,
    answers: [{ kind: 'confirm', value: true }],
  });
  assert.equal(outcome.kind === 'stopped' && outcome.step, 4);
  // 下一步按来源定：第 4 步的拒因带 install4
  assert.match(outcome.kind === 'stopped' ? outcome.text : '', /^install4 .*foreignAccount/);
  assert.equal(root.requests.length, 1);
  assert.equal(root.forgotten, 1);
});

void test('确认时说不：不 sudo；没 sudo 过就不 sudo -k', async () => {
  const { outcome, root } = await runFlow([4], { answers: [{ kind: 'confirm', value: false }] });
  assert.deepEqual(outcome, {
    kind: 'stopped',
    step: 4,
    text: JSON.stringify({ key: 'flow.cancelled', step: 4 }),
  });
  assert.equal(root.requests.length, 0);
  assert.equal(root.forgotten, 0);
});

void test('第 7 步：probe deny 不过就提示重试，放弃则停', async () => {
  const { outcome, root } = await runFlow([7], {
    probes: { deny: [DENY_FAILED] },
    answers: [{ kind: 'confirm', value: false }],
  });
  assert.equal(outcome.kind === 'stopped' && outcome.step, 7);
  assert.equal(root.requests.length, 0);
});

void test('pagesToRevoke：https / api 还写得进时开 classic、fine-grained、OAuth 三页，去重', () => {
  const report: ProbeOutcomeReport = {
    kind: 'refused',
    issue: {
      code: 'probeFailed',
      results: [
        { owner: 'Halo', channel: 'https', outcome: 'other' },
        { owner: 'Org', channel: 'api', outcome: 'ok' },
      ],
    },
  };
  assert.deepEqual(pagesToRevoke(report), [
    'https://github.com/settings/tokens',
    'https://github.com/settings/personal-access-tokens',
    'https://github.com/settings/applications',
  ]);
  assert.deepEqual(pagesToRevoke({ kind: 'passed', results: [] }), []);
});
