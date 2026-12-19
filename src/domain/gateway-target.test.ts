import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isGatewaySlug } from './gateway-target.ts';

void test('isGatewaySlug accepts lowercase owner/repo, including dot-leading names', () => {
  for (const slug of ['halo/demo', 'justin-anamnesis/.github', 'halo/a.b', 'halo/...']) {
    assert.equal(isGatewaySlug(slug), true, slug);
  }
});

void test('isGatewaySlug rejects path tokens, uppercase, and extra segments', () => {
  for (const slug of ['halo/.', 'halo/..', 'halo/..git/', 'Halo/demo', 'halo', 'halo/a/b', '']) {
    assert.equal(isGatewaySlug(slug), false, slug);
  }
});
