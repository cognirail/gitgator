import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DryRunRecord } from '../domain/dry-run-record.ts';
import { FakeProcessRunner } from '../testing/fake-process-runner.ts';
import { MemoryAccountDirectory } from '../testing/memory-account-directory.ts';
import { MemoryGitConfig } from '../testing/fake-canary-ports.ts';

import { RecordingAccountDirectory } from './recording-account-directory.ts';
import {
  DRY_RUN_SCRATCH,
  isReadOnlyCommand,
  RecordingProcessRunner,
} from './recording-process-runner.ts';
import { RecordingUserGitConfig } from './recording-user-git-config.ts';

void test('isReadOnlyCommand：只放行不改状态的命令，env 前缀按被包的命令判', () => {
  const reads: [string, string[]][] = [
    ['/usr/bin/git', ['-C', '/r', 'remote', 'get-url', '--push', '--all', 'origin']],
    ['/usr/bin/git', ['config', '--file', '/h/.gitconfig', '--get-all', 'k']],
    ['/usr/bin/dscl', ['.', '-read', '/Users/gitgator']],
    ['/usr/bin/env', ['-i', 'HOME=/h', '/bin/cat', '--', '/h/c']],
  ];
  const writes: [string, string[]][] = [
    ['/usr/bin/git', ['-C', '/r', 'push', 'origin']],
    ['/usr/bin/git', ['config', '--file', '/h/.gitconfig', '--add', 'k', 'v']],
    ['/usr/bin/git', ['remote', 'set-url', 'origin', 'x']],
    ['/usr/bin/dscl', ['.', '-create', '/Users/gitgator']],
    ['/usr/bin/security', ['add-internet-password', '-s', 'github.com']],
    ['/usr/bin/env', ['HOME=/h', '/bin/sh', '-c', 'cat > f']],
    ['/bin/rm', ['-rf', '/h']],
  ];
  for (const [command, args] of reads) {
    assert.equal(isReadOnlyCommand(command, args), true, `${command} ${args.join(' ')}`);
  }
  for (const [command, args] of writes) {
    assert.equal(isReadOnlyCommand(command, args), false, `${command} ${args.join(' ')}`);
  }
});

void test('RecordingProcessRunner：写只记不跑、sudo 记看不到并失败、读照常跑；mktemp 只记并给占位目录，里面的 commit / push 也只记', async () => {
  const inner = new FakeProcessRunner([{ stdout: 'origin\n' }]);
  const records: DryRunRecord[] = [];
  const runner = new RecordingProcessRunner(inner, (record) => {
    records.push(record);
  });
  const options = { timeoutMs: 1000 };
  const read = await runner.run('git', ['remote'], options);
  const removed = await runner.run('/bin/rm', ['-rf', '/h'], options);
  const sudo = await runner.run('/usr/bin/sudo', ['-u', 'gitgator', 'x'], options);
  assert.deepEqual([read.stdout, removed.exitCode, sudo.exitCode], ['origin\n', 0, 1]);
  const made = await runner.run('/usr/bin/env', ['HOME=/h', '/usr/bin/mktemp', '-d'], options);
  const scratch = made.stdout.trim();
  assert.equal(scratch, DRY_RUN_SCRATCH);
  await runner.run('git', ['-C', scratch, 'commit', '-m', 'x'], options);
  await runner.run('git', ['-C', scratch, 'push', 'origin'], options);
  assert.deepEqual(
    inner.runs.map((run) => run.command),
    ['git'],
  );
  assert.deepEqual(records, [
    { kind: 'planned', words: ['/bin/rm', '-rf', '/h'] },
    { kind: 'unseen', words: ['/usr/bin/sudo', '-u', 'gitgator', 'x'] },
    { kind: 'planned', words: ['/usr/bin/env', 'HOME=/h', '/usr/bin/mktemp', '-d'] },
    { kind: 'planned', words: ['git', '-C', scratch, 'commit', '-m', 'x'] },
    { kind: 'planned', words: ['git', '-C', scratch, 'push', 'origin'] },
  ]);
});

void test('RecordingAccountDirectory / RecordingUserGitConfig：写只记，后续读到记下的值，底层不变', async () => {
  const lines: DryRunRecord[] = [];
  const record = (line: DryRunRecord): void => {
    lines.push(line);
  };
  const base = new MemoryAccountDirectory([501]);
  const accounts = new RecordingAccountDirectory(base, record);
  await accounts.create('gitgator');
  await accounts.set('gitgator', 'UniqueID', '499');
  assert.deepEqual(await accounts.read('gitgator', ['UniqueID']), {
    kind: 'present',
    text: 'UniqueID: 499\n',
  });
  const used = await accounts.usedUniqueIds();
  assert.deepEqual(
    [...used].toSorted((left, right) => left - right),
    [499, 501],
  );
  assert.equal(base.accounts.size, 0);
  const memory = new MemoryGitConfig();
  const config = new RecordingUserGitConfig(memory, record);
  await config.add('url.a.insteadOf', 'x');
  await config.add('url.a.insteadOf', 'y');
  await config.drop('url.a.insteadOf', '^x$');
  assert.deepEqual(await config.getAll('url.a.insteadOf'), ['y']);
  assert.equal(memory.values.size, 0);
  assert.equal(lines.length, 5);
});
