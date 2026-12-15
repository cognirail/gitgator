import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Route } from '../domain/routing.ts';
import type { SshResolution, SshTarget } from '../port/ssh-destination.ts';

import { RemoteRouter } from './remote-router.ts';

const POLICY = {
  owners: ['haloxie'],
  passHosts: ['gitlab.example.com'],
  gitlabHosts: [],
  refuseRemoteHosts: [],
};

function routerAnswering(resolution: SshResolution): { router: RemoteRouter; asked: SshTarget[] } {
  const asked: SshTarget[] = [];
  const router = new RemoteRouter(POLICY, {
    resolve: (target): Promise<SshResolution> => {
      asked.push(target);
      return Promise.resolve(resolution);
    },
  });
  return { router, asked };
}

function codeOf(route: Route): string {
  return route.kind === 'refuse' ? route.reason.code : route.kind;
}

void test('RemoteRouter does not ask ssh for non-ssh remotes', async () => {
  const { router, asked } = routerAnswering({ ok: true, hostname: 'unused' });
  assert.equal(codeOf(await router.route('https://github.com/haloxie/r', [])), 'gateway');
  assert.equal(codeOf(await router.route('https://gitlab.example.com/x', [])), 'pass');
  assert.deepEqual(asked, []);
});

void test('RemoteRouter settles ssh remotes by the resolved destination', async () => {
  const { router, asked } = routerAnswering({ ok: true, hostname: 'github.com' });
  assert.equal(
    codeOf(await router.route('ssh://git@gitlab.example.com:2222/x', [])),
    'sshAliasToGithub',
  );
  assert.deepEqual(asked, [{ userhost: 'git@gitlab.example.com', port: '2222' }]);
});

void test('RemoteRouter maps each resolution failure to its refusal', async () => {
  const cases = [
    ['unsafeCommand', 'sshCommandUnsafe'],
    ['notSsh', 'sshCommandNotSsh'],
    ['unresolved', 'sshUnresolved'],
  ] as const;
  for (const [failure, expected] of cases) {
    const { router } = routerAnswering({ ok: false, failure, source: 'GIT_SSH_COMMAND' });
    assert.equal(codeOf(await router.route('git@gitlab.example.com:x', [])), expected, failure);
  }
});
