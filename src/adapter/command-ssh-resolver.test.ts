import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeProcessRunner } from '../testing/fake-process-runner.ts';

import { CommandSshResolver, parseSshArgv } from './command-ssh-resolver.ts';
import { NodeProcessRunner } from './node-process-runner.ts';

void test('parseSshArgv accepts plain ssh commands only', () => {
  assert.deepEqual(parseSshArgv('ssh'), ['ssh']);
  assert.deepEqual(parseSshArgv('  /usr/bin/ssh  -i  ~/.ssh/k '), [
    '/usr/bin/ssh',
    '-i',
    '~/.ssh/k',
  ]);
  for (const text of [
    'ssh -o "ProxyCommand x"',
    'ssh; rm -rf x',
    'ssh $(x)',
    'ssh `x`',
    'ssh\nx',
    String.raw`ssh \x`,
  ]) {
    assert.equal(parseSshArgv(text), 'unsafeCommand', text);
  }
  for (const text of ['', 'plink', '/usr/bin/sshpass ssh', 'ssh2']) {
    assert.equal(parseSshArgv(text), 'notSsh', text);
  }
});

void test('CommandSshResolver runs ssh -G with the same argv git would use', async () => {
  const runner = new FakeProcessRunner([{ stdout: 'user git\nhostname GitHub.com\nport 22\n' }]);
  const resolver = new CommandSshResolver({ text: 'ssh -i k', source: 'core.sshCommand' }, runner);
  const resolution = await resolver.resolve({ userhost: 'git@alias', port: '2222' });
  assert.deepEqual(resolution, { ok: true, hostname: 'github.com' });
  assert.deepEqual(
    runner.runs.map((run) => [run.command, run.args]),
    [['ssh', ['-i', 'k', '-G', '-p', '2222', '--', 'git@alias']]],
  );
});

void test('CommandSshResolver refuses unsafe commands without running anything', async () => {
  const runner = new FakeProcessRunner([]);
  const resolver = new CommandSshResolver(
    { text: 'ssh -o "x"', source: 'GIT_SSH_COMMAND' },
    runner,
  );
  assert.deepEqual(await resolver.resolve({ userhost: 'h', port: undefined }), {
    ok: false,
    failure: 'unsafeCommand',
    source: 'GIT_SSH_COMMAND',
  });
  assert.deepEqual(runner.runs, []);
});

void test('CommandSshResolver reports unresolved when the ssh program cannot start', async () => {
  const resolver = new CommandSshResolver(
    { text: '/nonexistent/ssh', source: 'GIT_SSH_COMMAND' },
    new NodeProcessRunner(),
  );
  assert.deepEqual(await resolver.resolve({ userhost: 'h', port: undefined }), {
    ok: false,
    failure: 'unresolved',
    source: 'GIT_SSH_COMMAND',
  });
});

void test('CommandSshResolver reports unresolved on non-zero exit or missing hostname', async () => {
  const outputs = [{ exitCode: 255 }, { stdout: 'user git\n' }, { stdout: 'hostname \n' }];
  for (const output of outputs) {
    const resolver = new CommandSshResolver(
      { text: 'ssh', source: 'default' },
      new FakeProcessRunner([output]),
    );
    const resolution = await resolver.resolve({ userhost: 'h', port: undefined });
    assert.deepEqual(
      resolution,
      { ok: false, failure: 'unresolved', source: 'default' },
      JSON.stringify(output),
    );
  }
});
