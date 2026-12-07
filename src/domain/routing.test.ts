import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyRemote, settleSshCheck, type RoutingPolicy } from './routing.ts';

const POLICY: RoutingPolicy = {
  owners: ['HaloXie', 'Cognirail'],
  passHosts: ['gitlab.example.com', '*.corp.net'],
  refuseRemoteHosts: ['gitlab.internal'],
};

function kindOrCode(url: string, siblings: readonly string[] = []): string {
  const decision = classifyRemote(url, POLICY, siblings);
  return decision.kind === 'refuse' ? decision.reason.code : decision.kind;
}

void test('classifyRemote routes by host, owner and pass list', () => {
  const cases = [
    ['https://github.com/haloxie/repo.git', 'gateway'],
    ['git@github.com:Cognirail/gitgator.git', 'gateway'],
    ['https://github.com/stranger/repo', 'ownerNotAllowed'],
    ['https://github.com/a/b/c', 'invalidGithubPath'],
    ['https://gitlab.example.com/x/y', 'pass'],
    ['git@gitlab.example.com:x/y', 'sshCheck'],
    ['ssh://git@a.corp.net/x', 'sshCheck'],
    ['https://elsewhere.org/x', 'hostNotAllowed'],
    ['/local/path', 'unparseable'],
    ['https://u@github.com?@gitlab.example.com/haloxie/r.git', 'unparseable'],
    ['git@github.com@gitlab.example.com:haloxie/r.git', 'unparseable'],
  ] as const;
  for (const [url, expected] of cases) {
    assert.equal(kindOrCode(url), expected, url);
  }
});

void test('classifyRemote refuses GitHub when a sibling remote points at a refused host', () => {
  assert.equal(
    kindOrCode('https://github.com/haloxie/r', ['git@GitLab.Internal:x/y']),
    'siblingRemoteRefused',
  );
});

void test('classifyRemote redacts tokens from refusal messages', () => {
  const decision = classifyRemote('https://tok@github.com/a', POLICY, []);
  assert.deepEqual(decision, {
    kind: 'refuse',
    reason: { code: 'invalidGithubPath', url: 'https://github.com/a' },
  });
});

void test('settleSshCheck refuses ssh aliases that land on GitHub', () => {
  const check = classifyRemote('git@gitlab.example.com:x/y', POLICY, []);
  assert.ok(check.kind === 'sshCheck');
  assert.equal(settleSshCheck(check, 'gitlab.example.com').kind, 'pass');
  for (const destination of ['github.com', 'SSH.GitHub.com']) {
    const route = settleSshCheck(check, destination);
    assert.equal(
      route.kind === 'refuse' ? route.reason.code : route.kind,
      'sshAliasToGithub',
      destination,
    );
  }
});
