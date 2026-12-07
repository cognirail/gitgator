import assert from 'node:assert/strict';
import { test } from 'node:test';

import { remoteCommandPath, shellQuote } from './remote-helper.ts';
import { parseRemoteUrl, type RemoteUrl } from './remote-url.ts';

function remote(url: string): RemoteUrl {
  const parsed = parseRemoteUrl(url);
  assert.ok(parsed !== undefined, url);
  return parsed;
}

void test('shellQuote 照 git 的 sq_quote：单引号与感叹号单独转义', () => {
  assert.equal(shellQuote('a/b.git'), "'a/b.git'");
  assert.equal(shellQuote("it's"), String.raw`'it'\''s'`);
  assert.equal(shellQuote('hi!'), String.raw`'hi'\!''`);
});

void test('remoteCommandPath：scp 写法原样，ssh:// 补前导 /，/~user 去掉前导 /', () => {
  assert.equal(remoteCommandPath(remote('git@host:team/repo.git')), 'team/repo.git');
  assert.equal(remoteCommandPath(remote('ssh://git@host/srv/repo.git')), '/srv/repo.git');
  assert.equal(remoteCommandPath(remote('ssh://git@host/~me/repo.git')), '~me/repo.git');
});
