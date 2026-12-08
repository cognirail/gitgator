import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalOwner, ownerFromOrigin, parseGhReadArguments } from './gh-read.ts';

void test('只读清单内的子命令放行，--owner 剥掉后其余原样给 gh', () => {
  for (const args of [
    ['repo', 'view'],
    ['repo', 'list', 'acme'],
    ['search', 'code', 'x'],
    ['search'],
    ['issue', 'list'],
    ['issue', 'view', '1'],
    ['pr', 'list'],
    ['pr', 'view', '2'],
    ['pr', 'diff', '2'],
    ['pr', 'checks', '2'],
    ['release', 'list'],
    ['release', 'view', 'v1'],
    ['api', 'repos/acme/x'],
    ['api'],
  ]) {
    assert.deepEqual(parseGhReadArguments(args), { ok: true, owner: undefined, ghArgs: args });
  }
  assert.deepEqual(parseGhReadArguments(['--owner', 'Acme', 'pr', 'list']), {
    ok: true,
    owner: 'Acme',
    ghArgs: ['pr', 'list'],
  });
});

void test('清单外的子命令拒，报出前两个词', () => {
  for (const [args, command, subcommand] of [
    [['repo', 'create'], 'repo', 'create'],
    [['pr', 'merge', '1'], 'pr', 'merge'],
    [['issue', 'close'], 'issue', 'close'],
    [['release', 'create'], 'release', 'create'],
    [['auth', 'token'], 'auth', 'token'],
    [['repo'], 'repo', ''],
    [[], '', ''],
    [['--owner', 'acme', 'secret', 'list'], 'secret', 'list'],
  ] as const) {
    assert.deepEqual(parseGhReadArguments(args), {
      ok: false,
      issue: { code: 'ghr.notReadOnly', command, subcommand },
    });
  }
});

void test('--owner 后面没有值拒', () => {
  assert.deepEqual(parseGhReadArguments(['--owner']), {
    ok: false,
    issue: { code: 'ghr.ownerValueMissing' },
  });
});

void test('api 只允许 GET：改方法与带请求体的参数都拒', () => {
  for (const flag of [
    '-X',
    '--method',
    '--method=POST',
    '-f',
    '-fa=1',
    '--field',
    '--field=a=1',
    '-F',
    '-Fa=1',
    '--raw-field',
    '--input',
    '--input=body.json',
  ]) {
    assert.deepEqual(parseGhReadArguments(['api', 'repos/acme/x', flag, 'v']), {
      ok: false,
      issue: { code: 'ghr.apiWriteFlag', flag },
    });
  }
  assert.equal(parseGhReadArguments(['api', 'repos/acme/x', '--jq', '.name']).ok, true);
  // 只查 api 的参数：其他子命令不受这条限制
  assert.equal(parseGhReadArguments(['pr', 'list', '-F', 'json']).ok, true);
});

void test('origin 的三种 GitHub 写法取 owner，别的 host 或格式认不出', () => {
  assert.equal(ownerFromOrigin('git@github.com:Acme/x.git'), 'Acme');
  assert.equal(ownerFromOrigin('ssh://git@github.com/acme/x'), 'acme');
  assert.equal(ownerFromOrigin('https://github.com/acme/x.git'), 'acme');
  assert.equal(ownerFromOrigin('https://someone@github.com/acme/x'), 'acme');
  assert.equal(ownerFromOrigin('https://gitlab.com/acme/x'), undefined);
  assert.equal(ownerFromOrigin('git@github.com:acme'), undefined);
  assert.equal(ownerFromOrigin('https://github.com.evil.example/acme/x'), undefined);
  assert.equal(ownerFromOrigin('/local/path'), undefined);
});

void test('owner 按配置 owners 的写法规范大小写，不在 owners 里给 undefined', () => {
  assert.equal(canonicalOwner('acme', ['Other', 'AcMe']), 'AcMe');
  assert.equal(canonicalOwner('nobody', ['AcMe']), undefined);
});
