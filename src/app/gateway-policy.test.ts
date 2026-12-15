import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryFileSystem } from '../testing/memory-file-system.ts';

import { GatewayPolicy } from './gateway-policy.ts';

void test('gitlab_hosts 与 deny_tags 不在（旧版渲染的规则）都按规则不可用拒，不当成空规则', async () => {
  const policy = new GatewayPolicy('/policy', new MemoryFileSystem({}));
  assert.deepEqual(await policy.loadGitlabHosts(), {
    ok: false,
    notice: { code: 'policyUnreadable', file: '/policy/gitlab_hosts' },
  });
  assert.deepEqual(await policy.loadGitlabRules(), {
    ok: false,
    notice: { code: 'policyUnreadable', file: '/policy/deny_tags' },
  });
});
