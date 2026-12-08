import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FakeProcessRunner } from '../testing/fake-process-runner.ts';

import { scanPushTargets } from './push-targets.ts';

void test('scanPushTargets：每个仓每个 remote 的全部推送地址，去掉 gitgator:: 前缀，本地路径跳过、权限错误不报', async () => {
  const runner = new FakeProcessRunner([
    {
      stdout: '/h/b/.git\n/h/a/.git\n',
      stderr: 'find: /h/x: Permission denied\nfind: /h/y: weird\n',
    },
    { stdout: 'origin\n' },
    {
      stdout:
        'gitgator::git@github.com:Halo/a.git\nhttps://git.corp.example/team/a.git\n/srv/mirror.git\n',
    },
    { stdout: 'origin\nbroken\n' },
    { stdout: 'git@github.com:Org/b.git\n' },
    { exitCode: 2, stderr: 'no such remote' },
  ]);
  const scan = await scanPushTargets({ runner, git: 'git', scanRoot: '/h', env: {} });
  assert.deepEqual(scan.targets, [
    { host: 'github.com', path: 'Halo/a.git', repository: '/h/a' },
    { host: 'git.corp.example', path: 'team/a.git', repository: '/h/a' },
    { host: 'github.com', path: 'Org/b.git', repository: '/h/b' },
  ]);
  assert.deepEqual(scan.errors, ['find: /h/y: weird']);
  assert.deepEqual(runner.runs[1]?.args, ['-C', '/h/a', 'remote']);
});
