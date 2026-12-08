import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addAllow,
  addKeyword,
  addPassHost,
  allowStatus,
  keywordStatus,
  parseInstalledCommit,
  passHostStatus,
} from './policy-edit.ts';

const ALLOW = {
  repository: 'github.com/halo/demo',
  path: 'docs/*.md',
  rule: 'kw:internal',
  note: undefined,
  date: '2026-12-07',
};
const CONFIG = 'owners = halo\nlogin = halo\nidentity = Halo <halo@example.com>\n';

void test('allow add：三列校验同旧版，带说明时先写一行注释，缺结尾换行先补', () => {
  assert.deepEqual(addAllow('x', { ...ALLOW, note: 'design docs' }), {
    ok: true,
    text: 'x\n# 2026-12-07 design docs\ngithub.com/halo/demo docs/*.md kw:internal\n',
    entry: 'github.com/halo/demo docs/*.md kw:internal',
    isDuplicate: false,
  });
  assert.equal(addAllow('', { ...ALLOW, repository: 'halo/demo' }).ok, false);
  assert.equal(addAllow('', { ...ALLOW, path: 'a#b' }).ok, false);
  assert.equal(addAllow('', { ...ALLOW, rule: 'regex:x' }).ok, false);
  assert.equal(addAllow('', { ...ALLOW, note: 'a\nb' }).ok, false);
});

void test('allow add：仓名大小写不同也算重复，原文不动', () => {
  const text = 'GitHub.com/Halo/demo docs/*.md kw:internal\n';
  const edit = addAllow(text, ALLOW);
  assert.ok(edit.ok);
  assert.equal(edit.isDuplicate, true);
  assert.equal(edit.text, text);
});

void test('allow 列表：与已装 policy/allow 逐条比对，注释与非三列行不算', () => {
  const user = '# note\ngithub.com/halo/a x kw:1\ngithub.com/halo/b y kw:2\nbroken line\n';
  assert.deepEqual(allowStatus(user, 'github.com/HALO/a x kw:1\n'), [
    { entry: 'github.com/halo/a x kw:1', isActive: true },
    { entry: 'github.com/halo/b y kw:2', isActive: false },
  ]);
});

void test('keywords add：去重、拒绝注释与空 word:，整份过推送时的同一判据', () => {
  assert.deepEqual(addKeyword('alpha\n', 'beta'), {
    ok: true,
    text: 'alpha\nbeta\n',
    entry: 'beta',
    isDuplicate: false,
  });
  const duplicate = addKeyword('alpha\n', 'alpha');
  assert.equal(duplicate.ok && duplicate.isDuplicate, true);
  assert.equal(addKeyword('', 'word:').ok, false);
  assert.equal(addKeyword('', '#x').ok, false);
  assert.deepEqual(keywordStatus('alpha\nbeta\n', 'alpha\n'), [
    { entry: 'alpha', isActive: true },
    { entry: 'beta', isActive: false },
  ]);
});

void test('pass add：小写、并入原有 pass_hosts 行，github 与畸形主机拒绝', () => {
  const first = addPassHost(CONFIG, 'GitLab.example.com');
  assert.ok(first.ok);
  assert.equal(first.text, `${CONFIG}pass_hosts = gitlab.example.com\n`);
  const second = addPassHost(first.text, '*.corp.example');
  assert.ok(second.ok);
  assert.equal(second.text, `${CONFIG}pass_hosts = gitlab.example.com *.corp.example\n`);
  const again = addPassHost(second.text, 'gitlab.example.com');
  assert.equal(again.ok && again.isDuplicate, true);
  assert.deepEqual(addPassHost(CONFIG, '*.github.com'), {
    ok: false,
    issue: { code: 'passHostMatchesGithub', value: '*.github.com' },
  });
  assert.equal(addPassHost(CONFIG, 'bad host').ok, false);
  assert.equal(addPassHost('nonsense', 'gitlab.example.com').ok, false);
  assert.deepEqual(passHostStatus(['a.example', 'b.example'], 'a.example\n'), [
    { entry: 'a.example', isActive: true },
    { entry: 'b.example', isActive: false },
  ]);
});

void test('已装提交：40 位小写十六进制才算', () => {
  const commit = 'a'.repeat(40);
  assert.equal(parseInstalledCommit(`${commit}\n`), commit);
  assert.equal(parseInstalledCommit('HEAD'), undefined);
  assert.equal(parseInstalledCommit(''), undefined);
});
