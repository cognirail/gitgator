import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { CliIssue } from '../domain/admin-issue.ts';
import { OverlayFiles } from '../testing/overlay-files.ts';
import type { LocalFiles } from '../port/local-files.ts';
import { FakeDesktop } from '../testing/fake-desktop.ts';
import { MemoryFileSystem } from '../testing/memory-file-system.ts';
import { ScriptedPrompter, type ScriptedAnswer } from '../testing/scripted-prompter.ts';

import {
  checkInitDone,
  defaultIdentity,
  InitConfig,
  recommendOwners,
  type InitConfigOutcome,
  type InitConfigPaths,
} from './init-config.ts';
import type { PushTarget } from './push-targets.ts';

const PATHS: InitConfigPaths = {
  directory: '/h/.config/gitgator',
  config: '/h/.config/gitgator/config',
  keywords: '/h/.config/gitgator/keywords',
  allow: '/h/.config/gitgator/allow',
  exampleKeywords: '/src/examples/keywords',
  exampleAllow: '/src/examples/allow',
};
const SOURCE = '/src';
const EXAMPLE_KEYWORDS = 'word: example-secret\n';
const OWN_KEYWORDS = 'word: halo-secret\n';
const TARGETS: readonly PushTarget[] = [
  { host: 'github.com', path: 'Org/a.git', repository: '/h/a' },
  { host: 'github.com', path: 'Halo/b.git', repository: '/h/b' },
  { host: 'github.com', path: 'Stranger/c.git', repository: '/h/c' },
  { host: 'git.corp.example', path: 't/a.git', repository: '/h/a' },
  { host: 'git.other.example', path: 't/d.git', repository: '/h/d' },
];

function filesOn(memory: MemoryFileSystem): LocalFiles {
  return {
    exists: (path): Promise<boolean> => Promise.resolve(memory.hasFile(path)),
    writeText: (): Promise<void> => Promise.reject(new Error('base write')),
    copyOnce: (): Promise<boolean> => Promise.reject(new Error('base copy')),
  };
}

interface Run {
  readonly outcome: InitConfigOutcome;
  readonly store: OverlayFiles;
  readonly writes: readonly string[];
}

async function runInit(
  initial: Readonly<Record<string, string>>,
  answers: readonly ScriptedAnswer[],
  edit: (store: OverlayFiles) => Promise<void> = (): Promise<void> => Promise.resolve(),
): Promise<Run> {
  const memory = new MemoryFileSystem({
    [PATHS.exampleKeywords]: EXAMPLE_KEYWORDS,
    [PATHS.exampleAllow]: '# allow\n',
    ...initial,
  });
  const writes: string[] = [];
  const store = new OverlayFiles(filesOn(memory), memory, (line) => {
    writes.push(line);
  });
  const prompter = new ScriptedPrompter(answers);
  const outcome = await new InitConfig({
    prompter,
    desktop: new FakeDesktop(async () => {
      await edit(store);
      return true;
    }),
    files: store,
    fileSystem: store,
    paths: PATHS,
    pushTargets: (): Promise<{ targets: readonly PushTarget[]; errors: readonly string[] }> =>
      Promise.resolve({ targets: TARGETS, errors: [] }),
    isPublicMember: (org): Promise<boolean> => Promise.resolve(org === 'Org'),
    userId: (): Promise<number | undefined> => Promise.resolve(42),
    source: SOURCE,
    say: (message): string => JSON.stringify(message),
  }).run();
  prompter.assertDone();
  return { outcome, store, writes };
}

void test('一键首次：问语言、login、owners（推荐公开所在组织）、身份，改关键字表，选放行主机，写出能过运行时判据的 config', async () => {
  const { outcome, store } = await runInit(
    {},
    [
      { kind: 'select', value: 'en' },
      { kind: 'text', value: 'bad login!' },
      { kind: 'text', value: 'Halo' },
      { kind: 'text', value: undefined },
      { kind: 'text', value: undefined },
      { kind: 'multiselect', value: ['git.corp.example'] },
      { kind: 'text', value: 'github.com' },
      { kind: 'text', value: '*.Mirror.example' },
      { kind: 'confirm', value: true },
    ],
    (store) => store.writeText(PATHS.keywords, OWN_KEYWORDS, 0o600),
  );
  assert.equal(outcome.kind, 'done');
  const { config } = outcome;
  assert.deepEqual(config.owners, ['Halo', 'Org']);
  assert.equal(config.language, 'en');
  assert.deepEqual(config.passHosts, ['git.corp.example', '*.mirror.example']);
  assert.equal(await store.readText(PATHS.keywords), OWN_KEYWORDS);
  assert.equal(await store.exists(PATHS.allow), true);
  assert.match(await store.readText(PATHS.config), /identity = Halo <42\+Halo@users/);
});

void test('断点续：config 有、缺 lang 补问追加；关键字已改过不再开编辑器；pass_hosts 已问过不再问', async () => {
  const { outcome, writes } = await runInit(
    {
      [PATHS.config]:
        'login = Halo\nowners = Halo\nidentity = Halo <h@example.com>\nsource = /src\npass_hosts =',
      [PATHS.keywords]: OWN_KEYWORDS,
      [PATHS.allow]: '',
    },
    [{ kind: 'select', value: 'zh' }],
  );
  assert.equal(outcome.kind, 'done');
  assert.deepEqual(outcome.config.passHosts, []);
  assert.deepEqual(writes, [`write ${PATHS.config} (600)`]);
});

void test('source：没有就追加，和解析出的 checkout 不同就改成它，同值不写', async () => {
  const done = {
    [PATHS.keywords]: OWN_KEYWORDS,
    [PATHS.allow]: '',
  };
  const base =
    'lang = zh\nlogin = Halo\nowners = Halo\nidentity = Halo <h@example.com>\npass_hosts =\n';
  const appended = await runInit({ ...done, [PATHS.config]: base }, []);
  assert.equal(appended.outcome.kind === 'done' && appended.outcome.config.source, SOURCE);
  const moved = await runInit({ ...done, [PATHS.config]: `${base}source = /old\n` }, []);
  assert.equal(await moved.store.readText(PATHS.config), `${base}source = /src\n`);
  const same = await runInit({ ...done, [PATHS.config]: `${base}source = /src\n` }, []);
  assert.deepEqual(same.writes, []);
});

void test('关键字表没改还是示例：问继续还是再改，选继续就过', async () => {
  const { outcome } = await runInit(
    {
      [PATHS.config]: 'lang = zh\nlogin = Halo\nowners = Halo\nidentity = Halo <h@example.com>\n',
    },
    [
      { kind: 'select', value: 'continue' },
      { kind: 'multiselect', value: [] },
      { kind: 'text', value: undefined },
      { kind: 'confirm', value: true },
    ],
  );
  assert.equal(outcome.kind === 'done' && outcome.config.passHosts?.length, 0);
});

void test('recommendOwners / defaultIdentity：只推荐公开成员；查不到 id 退化为不带 id', async () => {
  assert.deepEqual(
    await recommendOwners('halo', TARGETS, (org) => Promise.resolve(org !== 'Stranger')),
    ['Org'],
  );
  assert.equal(defaultIdentity('Halo', undefined), 'Halo <Halo@users.noreply.github.com>');
});

void test('checkInitDone：dry-run 缺 config / 关键字仍是示例 / 没问过 pass_hosts 就说明停在哪', async () => {
  const done = 'lang = zh\nlogin = Halo\nowners = Halo\nidentity = Halo <h@example.com>\n';
  const check = (files: Record<string, string>): Promise<CliIssue | undefined> =>
    checkInitDone(
      new MemoryFileSystem({ [PATHS.exampleKeywords]: EXAMPLE_KEYWORDS, ...files }),
      PATHS,
    );
  assert.deepEqual(await check({}), {
    code: 'dryRunNeedsInit',
    missing: 'config',
    file: PATHS.config,
  });
  assert.deepEqual(await check({ [PATHS.config]: done, [PATHS.keywords]: EXAMPLE_KEYWORDS }), {
    code: 'dryRunNeedsInit',
    missing: 'keywords',
    file: PATHS.keywords,
  });
  assert.deepEqual(await check({ [PATHS.config]: done, [PATHS.keywords]: OWN_KEYWORDS }), {
    code: 'dryRunNeedsInit',
    missing: 'passHosts',
    file: PATHS.config,
  });
  assert.equal(
    await check({ [PATHS.config]: `${done}pass_hosts =\n`, [PATHS.keywords]: OWN_KEYWORDS }),
    undefined,
  );
});
