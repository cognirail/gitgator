import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryFileSystem } from '../testing/memory-file-system.ts';

import { GatewayPolicy } from './gateway-policy.ts';

void test('gitlab_hosts 文件不在（旧版渲染的规则）按没有 GitLab 主机，deny_tags 不在仍拒', async () => {
  const policy = new GatewayPolicy('/policy', new MemoryFileSystem({}));
  assert.deepEqual(await policy.loadGitlabHosts(), { ok: true, value: [] });
  const rules = await policy.loadGitlabRules();
  assert.equal(rules.ok, false);
});
