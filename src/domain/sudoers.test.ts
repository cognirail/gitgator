import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isOwnSudoers, isSudoersUsername, renderSudoers } from './sudoers.ts';

const SERVE = '/usr/local/libexec/gitgator/gitgator-serve';

void test('与旧版逐字相同的三行', () => {
  assert.equal(
    renderSudoers('mac', SERVE, 'note'),
    [
      '# gitGator：note',
      `Defaults!${SERVE} env_reset`,
      `mac ALL=(gitgator) NOPASSWD: ${SERVE} receive *, ${SERVE} check, ${SERVE} visibility *`,
      '',
    ].join('\n'),
  );
});

void test('用户名不合格、是 root、说明带换行都拒绝生成', () => {
  for (const name of ['root', 'Mac', 'a b', 'x,ALL', '', 'a\nb', '%admin']) {
    assert.equal(isSudoersUsername(name), false, name);
    assert.throws(() => renderSudoers(name, SERVE, 'note'));
  }
  assert.throws(() => renderSudoers('mac', SERVE, 'line\nALL ALL=(ALL) ALL'));
  assert.equal(isSudoersUsername('first.last'), true);
});

void test('只认首行带标记的文件是本工具写的', () => {
  assert.equal(isOwnSudoers(renderSudoers('mac', SERVE, 'note')), true);
  assert.equal(isOwnSudoers('mac ALL=(ALL) ALL\n'), false);
});
