import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkHostPattern, isHostMatch } from './host-pattern.ts';

void test('checkHostPattern classifies patterns', () => {
  const cases = [
    ['gitlab.example.com', undefined],
    ['*.example.com', undefined],
    ['github.com', 'matchesGithub'],
    ['*.github.com', 'matchesGithub'],
    ['*.com', 'matchesGithub'],
    ['ssh.github.com', 'matchesGithub'],
    ['mygithub.com', undefined],
    ['*.mygithub.com', undefined],
    ['*', 'malformed'],
    ['a..b', 'malformed'],
    ['-a.com', 'malformed'],
    ['UPPER.com', 'malformed'],
    ['*.*.com', 'malformed'],
  ] as const;
  for (const [pattern, expected] of cases) {
    assert.equal(checkHostPattern(pattern), expected, pattern);
  }
});

void test('isHostMatch: exact host, or any depth of subdomain for *. but not the parent itself', () => {
  assert.equal(isHostMatch('gitlab.example.com', 'gitlab.example.com'), true);
  assert.equal(isHostMatch('gitlab.example.com', 'x.gitlab.example.com'), false);
  assert.equal(isHostMatch('*.example.com', 'a.b.example.com'), true);
  assert.equal(isHostMatch('*.example.com', 'example.com'), false);
  assert.equal(isHostMatch('*.example.com', 'badexample.com'), false);
});
