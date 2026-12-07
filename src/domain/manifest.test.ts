import assert from 'node:assert/strict';
import { test } from 'node:test';

import { computeManifestHash } from './manifest.ts';

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

void test('computeManifestHash ignores entry order and is 16 hex characters', () => {
  const a = { path: 'a', content: bytes('1') };
  const b = { path: 'b', content: bytes('2') };
  const hash = computeManifestHash([a, b]);
  assert.match(hash, /^[0-9a-f]{16}$/);
  assert.equal(computeManifestHash([b, a]), hash);
});

void test('computeManifestHash separates file sets that differ only in path boundaries', () => {
  const merged = computeManifestHash([{ path: 'a b', content: bytes('x') }]);
  const split = computeManifestHash([
    { path: 'a', content: bytes('x') },
    { path: 'b', content: bytes('x') },
  ]);
  const newline = computeManifestHash([{ path: 'a\nb', content: bytes('x') }]);
  assert.equal(new Set([merged, split, newline]).size, 3);
});

void test('computeManifestHash changes with content', () => {
  assert.notEqual(
    computeManifestHash([{ path: 'a', content: bytes('1') }]),
    computeManifestHash([{ path: 'a', content: bytes('2') }]),
  );
});
