import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyRemote, settleSshCheck, type RoutingPolicy } from './routing.ts';

const POLICY: RoutingPolicy = {
  owners: ['HaloXie', 'Cognirail'],
  passHosts: ['gitlab.example.com', '*.corp.net'],
  gitlabHosts: ['code.corp.net'],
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
    ['https://code.corp.net/group/sub/app.git', 'gateway'],
    ['git@code.corp.net:group/app.git', 'gateway'],
    ['https://code.corp.net/solo', 'invalidGitlabPath'],
    ['https://code.corp.net:8443/group/app', 'invalidGitlabPath'],
    ['https://code.corp.net:443/group/app', 'gateway'],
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
  assert.equal(settleSshCheck(check, 'gitlab.example.com', []).kind, 'pass');
  for (const destination of ['github.com', 'SSH.GitHub.com']) {
    const route = settleSshCheck(check, destination, []);
    assert.equal(
      route.kind === 'refuse' ? route.reason.code : route.kind,
      'sshAliasToGithub',
      destination,
    );
  }
});

void test('classifyRemote hands GitLab hosts to the gateway with host and project path', () => {
  assert.deepEqual(classifyRemote('ssh://git@code.corp.net:2222/Group/App.git', POLICY, []), {
    kind: 'gateway',
    target: 'code.corp.net/Group/App',
  });
  assert.deepEqual(classifyRemote('https://github.com/Cognirail/r.git', POLICY, []), {
    kind: 'gateway',
    target: 'github.com/Cognirail/r',
  });
});

void test('settleSshCheck refuses ssh aliases that land on a gitlab_hosts host', () => {
  const check = classifyRemote('git@gitlab.example.com:team/app', POLICY, []);
  assert.ok(check.kind === 'sshCheck');
  const route = settleSshCheck(check, 'Code.Corp.net', POLICY.gitlabHosts);
  assert.ok(route.kind === 'refuse');
  assert.equal(route.reason.code, 'sshAliasToGitlab');
});

void test('settleSshCheck treats a trailing-dot FQDN as the same host', () => {
  const check = classifyRemote('git@gitlab.example.com:team/app', POLICY, []);
  assert.ok(check.kind === 'sshCheck');
  const toGitlab = settleSshCheck(check, 'code.corp.net.', POLICY.gitlabHosts);
  assert.ok(toGitlab.kind === 'refuse');
  assert.equal(toGitlab.reason.code, 'sshAliasToGitlab');
  const toGithub = settleSshCheck(check, 'GitHub.com.', []);
  assert.ok(toGithub.kind === 'refuse');
  assert.equal(toGithub.reason.code, 'sshAliasToGithub');
});
