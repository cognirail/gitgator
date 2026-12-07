import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { fakeFineGrainedToken } from '../testing/fake-tokens.ts';
import { GIT } from '../testing/git-fixture.ts';
import { RecordingProcessRunner } from '../testing/recording-process-runner.ts';

import { NodeProcessRunner } from './node-process-runner.ts';
import { ProcessCanaryPush } from './process-canary-push.ts';

const upstream = mkdtempSync(path.join(tmpdir(), 'gitgator-upstream-'));
after(() => {
  rmSync(upstream, { recursive: true, force: true });
});

const ISOLATED = {
  PATH: '/usr/bin:/bin',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
};

function bare(slug: string, isRejecting: boolean): string {
  const directory = path.join(upstream, `${slug}.git`);
  execFileSync(GIT, ['init', '-q', '--bare', directory], { env: ISOLATED });
  if (isRejecting) {
    const hook = path.join(directory, 'hooks', 'pre-receive');
    writeFileSync(hook, "#!/bin/sh\necho 'Write access to repository not granted.' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
  }
  return directory;
}

function pusher(runner: RecordingProcessRunner): ProcessCanaryPush {
  return new ProcessCanaryPush({
    git: GIT,
    runner,
    identity: { name: 'Halo', email: 'halo@example.com' },
    env: { ...ISOLATED, HOME: upstream },
    httpsBase: `file://${upstream}/`,
    sshBase: `file://${upstream}/`,
    now: () => new Date('2026-12-07T00:00:00Z'),
  });
}

void test('令牌直推：被拒、输出带权限原因；令牌不进 argv 与环境；临时目录删掉', async () => {
  bare('halo/locked', true);
  const runner = new RecordingProcessRunner(new NodeProcessRunner());
  const token = fakeFineGrainedToken('c');
  const attempt = await pusher(runner).withToken('halo/locked', token);
  assert.equal(attempt.isPushed, false);
  assert.match(attempt.output, /not granted/);
  assert.equal(runner.isMentioned(token), false);
  assert.equal(attempt.output.includes(token), false);
  const removal = runner.calls.find((call) => call[0] === '/bin/rm');
  assert.ok(removal !== undefined);
  const root = removal.at(removal.indexOf('--') + 1) ?? '';
  const prefix = path.join(tmpdir(), 'gitgator-push.');
  assert.equal(root.startsWith(prefix), true);
  assert.equal(existsSync(root), false);
});

void test('直推成功后删掉远端分支', async () => {
  const directory = bare('halo/open', false);
  const runner = new RecordingProcessRunner(new NodeProcessRunner());
  const attempt = await pusher(runner).direct('halo/open', 'https');
  assert.equal(attempt.isPushed, true, attempt.output);
  const heads = execFileSync(GIT, ['for-each-ref', 'refs/heads'], {
    cwd: directory,
    env: ISOLATED,
    encoding: 'utf8',
  });
  assert.equal(heads, '');
});
