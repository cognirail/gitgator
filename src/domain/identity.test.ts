import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatIdentity, parseIdentity } from './identity.ts';

void test('parseIdentity round-trips a well-formed identity', () => {
  const identity = parseIdentity('Halo Xie <halo@example.com>');
  assert.ok(identity !== undefined);
  assert.deepEqual(identity, { name: 'Halo Xie', email: 'halo@example.com' });
  assert.equal(formatIdentity(identity), 'Halo Xie <halo@example.com>');
});

void test('parseIdentity rejects identities the gateway cannot compare safely', () => {
  const rejected = [
    'Halo <halo@example.com',
    'Halo  <halo@example.com>',
    'Halo <a@b@example.com>',
    'Halo <noat.example.com>',
    'Ha|lo <halo@example.com>',
    'Halo\u{7} <halo@example.com>',
    '<halo@example.com>',
    '  Halo <halo@example.com>',
    'Halo <halo @example.com>',
  ];
  for (const text of rejected) {
    assert.equal(parseIdentity(text), undefined, text);
  }
});
