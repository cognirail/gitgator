import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { isGithubRepositoryName, isSameOwner, parseGithubRepository } from './github.ts';

void test('parseGithubRepository accepts owner/name and strips one .git suffix', () => {
  assert.deepEqual(parseGithubRepository('Cognirail/GitGator.git'), {
    owner: 'Cognirail',
    name: 'GitGator',
    slug: 'cognirail/gitgator',
  });
  assert.equal(parseGithubRepository('a/b.git.git')?.name, 'b.git');
});

void test('parseGithubRepository rejects malformed references', () => {
  const rejected = [
    '',
    'owner',
    'owner/',
    '/name',
    'a/b/c',
    'own er/x',
    'owner/.git',
    'owner/a b',
    `${'a'.repeat(40)}/x`,
  ];
  for (const reference of rejected) {
    assert.equal(parseGithubRepository(reference), undefined, reference);
  }
});

void test('isGithubRepositoryName leaves name policy to GitHub, including dot-leading names', () => {
  for (const name of ['.github', '.dotfiles', 'a.b', '.', '..']) {
    assert.equal(isGithubRepositoryName(name), true, name);
  }
});

void test('dot names cannot escape the cache root once .git is appended', () => {
  const base = '/cache/github.com';
  for (const name of ['.', '..', '.github']) {
    const slug = parseGithubRepository(`owner/${name}`)?.slug;
    assert.ok(slug !== undefined, name);
    const repository = path.join(base, `${slug}.git`);
    assert.equal(path.dirname(repository), path.join(base, 'owner'), name);
  }
});

void test('isSameOwner ignores case', () => {
  assert.equal(isSameOwner('HaloXie', 'haloxie'), true);
  assert.equal(isSameOwner('a', 'b'), false);
});
