import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { isNodeArchitecture, isPinnedArchive, NODE_VERSION, nodeArchive } from './node-runtime.ts';

void test('包名、下载地址与包内 node 路径按版本与架构拼出', () => {
  assert.deepEqual(nodeArchive('arm64'), {
    fileName: `node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
    url: `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-darwin-arm64.tar.gz`,
    sha256: 'aa9549349e47dffaa42dcf95d6e06ade8c4bdafc980979883b88767670df385a',
    binary: `node-v${NODE_VERSION}-darwin-arm64/bin/node`,
  });
});

void test('内容的 sha256 不等于钉值就不认', () => {
  assert.equal(isPinnedArchive('arm64', new TextEncoder().encode('not node')), false);
  assert.equal(isPinnedArchive('x64', new Uint8Array()), false);
});

void test('只认 arm64 与 x64', () => {
  assert.equal(isNodeArchitecture('arm64'), true);
  assert.equal(isNodeArchitecture('x64'), true);
  assert.equal(isNodeArchitecture('ia32'), false);
});

void test('钉的版本与 mise.toml 一致', () => {
  const mise = readFileSync(path.resolve(import.meta.dirname, '..', '..', 'mise.toml'), 'utf8');
  const lines = mise.split('\n');
  assert.ok(lines.includes(`node = "${NODE_VERSION}"`));
});
