import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isOwnAccount, parseDsclRecord, pickUniqueId } from './gateway-account.ts';

const OWN = [
  'dsAttrTypeNative:IsHidden: 1',
  'NFSHomeDirectory: /Users/gitgator',
  'RealName:',
  ' gitGator',
  'UniqueID: 401',
  'UserShell: /usr/bin/false',
  '',
].join('\n');

void test('dscl 输出：折行的值与 dsAttrTypeNative 前缀都认', () => {
  assert.deepEqual(parseDsclRecord(OWN), {
    realName: 'gitGator',
    home: '/Users/gitgator',
    shell: '/usr/bin/false',
    uniqueId: '401',
    isHidden: '1',
  });
  assert.equal(isOwnAccount(parseDsclRecord(OWN)), true);
});

void test('同名但属性不符就不是本工具建的', () => {
  for (const [from, to] of [
    ['UniqueID: 401', 'UniqueID: 501'],
    ['UserShell: /usr/bin/false', 'UserShell: /bin/zsh'],
    ['dsAttrTypeNative:IsHidden: 1', ''],
    [' gitGator', ' Someone'],
  ] as const) {
    const changed = OWN.split(from).join(to);
    assert.equal(isOwnAccount(parseDsclRecord(changed)), false, from);
  }
});

void test('uid 取 400 起第一个空位，系统段用满返回 undefined', () => {
  assert.equal(pickUniqueId(new Set([400, 401, 403])), 402);
  const full = new Set(Array.from({ length: 100 }, (_, index) => 400 + index));
  assert.equal(pickUniqueId(full), undefined);
});
