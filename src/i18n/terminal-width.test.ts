import assert from 'node:assert/strict';
import { test } from 'node:test';

import { displayWidth, elidePath, truncateToWidth } from './terminal-width.ts';

void test('宽度：中文与全角两列，组合符号不另占列，ASCII 一列', () => {
  assert.equal(displayWidth('abc'), 3);
  assert.equal(displayWidth('网关'), 4);
  assert.equal(displayWidth('ＡＢ'), 4);
  assert.equal(displayWidth('é'), 1);
  assert.equal(displayWidth('✓ ok'), 4);
});

void test('截断按列：放不下的宽字符整个丢掉，结尾补 …', () => {
  assert.equal(truncateToWidth('hello', 10), 'hello');
  assert.equal(truncateToWidth('hello world', 6), 'hello…');
  assert.equal(truncateToWidth('推送安全网关', 6), '推送…');
  assert.equal(displayWidth(truncateToWidth('推送安全网关', 5)), 5);
});

void test('路径：家目录换 ~，超宽时保留开头与最后一段', () => {
  const home = '/Users/halo';
  assert.equal(elidePath('/Users/halo/a/b', 40, home), '~/a/b');
  assert.equal(elidePath('/Users/halo/Desktop/work/deep/repo', 20, home), '~/Desktop/…/repo');
  assert.equal(elidePath('/Users/halox/repo', 40, home), '/Users/halox/repo');
  assert.equal(elidePath('/a/very-long-final-segment-name', 10), 'very-long…');
});
