import assert from 'node:assert/strict';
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
    'owner/..',
    'owner/.hidden',
    'owner/.git',
    `${'a'.repeat(40)}/x`,
  ];
  for (const reference of rejected) {
    assert.equal(parseGithubRepository(reference), undefined, reference);
  }
});

void test('isGithubRepositoryName refuses dot-leading names that would traverse paths', () => {
  assert.equal(isGithubRepositoryName('.'), false);
  assert.equal(isGithubRepositoryName('..'), false);
  assert.equal(isGithubRepositoryName('a.b'), true);
});

void test('isSameOwner ignores case', () => {
  assert.equal(isSameOwner('HaloXie', 'haloxie'), true);
  assert.equal(isSameOwner('a', 'b'), false);
});
