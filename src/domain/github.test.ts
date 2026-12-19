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
  assert.equal(parseGithubRepository('Justin-Anamnesis/.github')?.slug, 'justin-anamnesis/.github');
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
    'owner/.',
    'owner/..',
    'owner/..git',
    `${'a'.repeat(40)}/x`,
  ];
  for (const reference of rejected) {
    assert.equal(parseGithubRepository(reference), undefined, reference);
  }
});

void test('isGithubRepositoryName leaves name policy to GitHub, except the path tokens . and ..', () => {
  for (const name of ['.github', '.dotfiles', 'a.b', '...', '..git', '.a']) {
    assert.equal(isGithubRepositoryName(name), true, name);
  }
  for (const name of ['.', '..']) {
    assert.equal(isGithubRepositoryName(name), false, name);
  }
});

void test('isSameOwner ignores case', () => {
  assert.equal(isSameOwner('HaloXie', 'haloxie'), true);
  assert.equal(isSameOwner('a', 'b'), false);
});
