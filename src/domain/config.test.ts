import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseConfig, withSourceLine, type ConfigIssue } from './config.ts';

const REQUIRED = [
  'owners = HaloXie Cognirail',
  'login = HaloXie',
  'identity = Halo <halo@example.com>',
];

function parseLines(...extra: string[]): ReturnType<typeof parseConfig> {
  return parseConfig([...REQUIRED, ...extra].join('\n'));
}

function issuesOf(result: ReturnType<typeof parseConfig>): readonly ConfigIssue[] {
  return result.ok ? [] : result.issues;
}

void test('parseConfig fills defaults when only required keys are present', () => {
  const result = parseLines('# comment', '');
  assert.ok(result.ok);
  assert.deepEqual(result.config, {
    owners: ['HaloXie', 'Cognirail'],
    login: 'HaloXie',
    identity: { name: 'Halo', email: 'halo@example.com' },
    language: 'zh',
    scanRoot: undefined,
    refuseRemoteHosts: [],
    passHosts: undefined,
    canaries: [],
    gitlabHosts: [],
    denyTags: [],
    allowAutoMerge: [],
  });
});

void test('parseConfig keeps an empty pass_hosts as asked-and-none, and lowercases hosts', () => {
  const empty = parseLines('pass_hosts =');
  assert.ok(empty.ok);
  assert.deepEqual(empty.config.passHosts, []);
  const listed = parseLines('pass_hosts = GitLab.Example.com *.corp.net');
  assert.ok(listed.ok);
  assert.deepEqual(listed.config.passHosts, ['gitlab.example.com', '*.corp.net']);
});

void test('parseConfig: a repeated key takes the last value', () => {
  const result = parseLines('lang = zh', 'lang = en');
  assert.ok(result.ok);
  assert.equal(result.config.language, 'en');
});

void test('parseConfig reports line-level issues with line numbers', () => {
  assert.deepEqual(issuesOf(parseLines('no separator', 'color = red', 'lang = fr')), [
    { code: 'malformedLine', line: 4, text: 'no separator' },
    { code: 'unknownKey', line: 5, key: 'color' },
    { code: 'invalidValue', line: 6, key: 'lang', value: 'fr' },
  ]);
});

void test('parseConfig reports missing required keys', () => {
  assert.deepEqual(issuesOf(parseConfig('owners = a')), [
    { code: 'missingRequired', keys: ['login', 'identity'] },
  ]);
});

void test('parseConfig enforces cross-key rules', () => {
  const cases = [
    [['login = someone'], [{ code: 'loginNotOwner', login: 'someone' }]],
    [['pass_hosts = *.com'], [{ code: 'passHostMatchesGithub', pattern: '*.com' }]],
    [['canary = other/c'], [{ code: 'canaryOwnerNotListed', canary: 'other/c' }]],
    [['canary = haloxie/a HaloXie/b'], [{ code: 'duplicateCanaryOwner', owner: 'HaloXie' }]],
  ] as const;
  for (const [extra, expected] of cases) {
    assert.deepEqual(issuesOf(parseLines(...extra)), expected, extra.join(' '));
  }
});

void test('parseConfig validates scan_root shape', () => {
  for (const value of ['~', '~/code', '/abs/path']) {
    assert.ok(parseLines(`scan_root = ${value}`).ok, value);
  }
  for (const value of ['relative', '~other/x']) {
    assert.equal(parseLines(`scan_root = ${value}`).ok, false, value);
  }
});

void test('withSourceLine：没有就补在末尾，不同就替换那一行，同值不写', () => {
  assert.equal(withSourceLine('login = a', '/src/g'), 'login = a\nsource = /src/g\n');
  assert.equal(
    withSourceLine('source = /old\nlogin = a\n', '/src/g'),
    'source = /src/g\nlogin = a\n',
  );
  assert.equal(withSourceLine('login = a\nsource = /src/g\n', '/src/g'), undefined);
});

void test('parseConfig reads the GitLab keys in lowercase', () => {
  const result = parseLines(
    'gitlab_hosts = Code.Example.com',
    'deny_tags = code.example.com/Ops/*',
    'allow_auto_merge = code.example.com/team/**',
  );
  assert.ok(result.ok);
  assert.deepEqual(result.config.gitlabHosts, ['code.example.com']);
  assert.deepEqual(result.config.denyTags, ['code.example.com/ops/*']);
  assert.deepEqual(result.config.allowAutoMerge, ['code.example.com/team/**']);
});

void test('parseConfig refuses GitLab rules whose host is not in gitlab_hosts', () => {
  assert.deepEqual(issuesOf(parseLines('deny_tags = code.example.com/ops/*')), [
    { code: 'gitlabHostUnknown', key: 'deny_tags', pattern: 'code.example.com/ops/*' },
  ]);
});

void test('parseConfig refuses wildcard or GitHub gitlab_hosts and malformed project patterns', () => {
  for (const line of [
    'gitlab_hosts = *.example.com',
    'gitlab_hosts = github.com',
    'deny_tags = code.example.com',
  ]) {
    assert.equal(issuesOf(parseLines(line))[0]?.code, 'invalidValue', line);
  }
});
