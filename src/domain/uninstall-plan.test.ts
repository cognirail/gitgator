import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isSystemUid } from './gateway-account.ts';
import { hasFailure, isReleaseDirectoryName, isOnlyLogFiles } from './uninstall-plan.ts';

void test('版本目录名：16 位小写哈希加后缀，或 legacy', () => {
  assert.equal(isReleaseDirectoryName('0123456789abcdef-Ab12Cd', 'legacy'), true);
  assert.equal(isReleaseDirectoryName('legacy', 'legacy'), true);
  assert.equal(isReleaseDirectoryName('0123456789ABCDEF-x', 'legacy'), false);
  assert.equal(isReleaseDirectoryName('0123456789abcdef', 'legacy'), false);
  assert.equal(isReleaseDirectoryName('notes', 'legacy'), false);
});

void test('日志目录只含轮转日志才整个删', () => {
  assert.equal(isOnlyLogFiles(['push.jsonl', 'push.jsonl.1'], 'push.jsonl'), true);
  assert.equal(isOnlyLogFiles([], 'push.jsonl'), true);
  assert.equal(isOnlyLogFiles(['push.jsonl', 'other'], 'push.jsonl'), false);
  assert.equal(isOnlyLogFiles(['push.jsonlx'], 'push.jsonl'), false);
});

void test('系统 uid 段与失败汇总', () => {
  assert.equal(isSystemUid(400), true);
  assert.equal(isSystemUid(499), true);
  assert.equal(isSystemUid(501), false);
  assert.equal(hasFailure([{ id: 'a', action: 'skip', target: '', reason: '' }]), false);
  assert.equal(hasFailure([{ id: 'a', action: 'fail', target: '', reason: '' }]), true);
});
