import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseRemoteUrl, redactRemoteUrl } from './remote-url.ts';

void test('parseRemoteUrl understands scheme URLs and scp syntax', () => {
  const cases = [
    [
      'https://token@GitHub.com/a/b.git',
      {
        scheme: 'https',
        userhost: 'token@GitHub.com',
        host: 'github.com',
        port: undefined,
        path: 'a/b.git',
      },
    ],
    [
      'ssh://git@host.example:2222/x/y',
      {
        scheme: 'ssh',
        userhost: 'git@host.example',
        host: 'host.example',
        port: '2222',
        path: 'x/y',
      },
    ],
    [
      'git@github.com:a/b.git',
      {
        scheme: 'scp',
        userhost: 'git@github.com',
        host: 'github.com',
        port: undefined,
        path: 'a/b.git',
      },
    ],
    [`http://host`, { scheme: 'http', userhost: 'host', host: 'host', port: undefined, path: '' }],
  ] as const;
  for (const [url, expected] of cases) {
    assert.deepEqual(parseRemoteUrl(url), expected, url);
  }
});

void test('parseRemoteUrl returns undefined for local paths and userless host:path', () => {
  for (const url of ['/srv/repo.git', './repo', 'host:path', 'file:///srv/repo', 'https:///path']) {
    assert.equal(parseRemoteUrl(url), undefined, url);
  }
});

void test('parseRemoteUrl refuses ambiguous writes that clients may split differently', () => {
  const ambiguous = [
    'https://u@github.com?@gitlab.example.com/HaloXie/repo.git',
    'https://u@github.com#@gitlab.example.com/HaloXie/repo.git',
    'https://github.com?@gitlab.example.com/HaloXie/repo.git',
    String.raw`https://github.com\@gitlab.example.com/x`,
    'https://gitlab.example.com:443x/x',
    'https://[::1]/x',
    'git@github.com@gitlab.example.com:x/y.git',
    '@gitlab.example.com:x/y.git',
    '/srv/user@gitlab.example.com:repo',
    './user@github.com:HaloXie/repo.git',
  ];
  for (const url of ambiguous) {
    assert.equal(parseRemoteUrl(url), undefined, url);
  }
});

void test('parseRemoteUrl treats an empty port as no port', () => {
  assert.equal(parseRemoteUrl('ssh://git@gitlab.example.com:/group/repo.git')?.port, undefined);
});

void test('redactRemoteUrl drops userinfo from scheme URLs only', () => {
  assert.equal(redactRemoteUrl('https://user:secret@github.com/a/b'), 'https://github.com/a/b');
  assert.equal(redactRemoteUrl('https://github.com/a/b'), 'https://github.com/a/b');
  assert.equal(redactRemoteUrl('git@github.com:a/b'), 'git@github.com:a/b');
});
