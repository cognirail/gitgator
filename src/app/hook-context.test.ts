import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { GatewayConfig } from '../domain/gateway-config.ts';
import { MemoryPathInspector } from '../testing/memory-path-inspector.ts';

import { resolveHookContext, type HookEnvironment } from './hook-context.ts';

const CONFIG = { home: '/gw', upstreamBase: 'https://github.com/' } as GatewayConfig;
const INSPECTOR = new MemoryPathInspector({
  '/gw/repos/github.com/halo/demo.git': { kind: 'directory' },
});

function environment(name: string | undefined): HookEnvironment {
  return {
    slug: 'halo/demo',
    name,
    gitlab: undefined,
    pushOptions: [],
    cwd: '/gw/repos/github.com/halo/demo.git',
  };
}

void test('转推地址用原大小写，与 slug 不是同一仓就退回 slug', async () => {
  assert.deepEqual(await resolveHookContext(environment('Halo/Demo'), CONFIG, INSPECTOR, []), {
    slug: 'halo/demo',
    displayName: 'Halo/Demo',
    upstreamUrl: 'https://github.com/Halo/Demo.git',
  });
  for (const name of ['Halo/other', undefined]) {
    const context = await resolveHookContext(environment(name), CONFIG, INSPECTOR, []);
    assert.ok('upstreamUrl' in context);
    assert.equal(context.upstreamUrl, 'https://github.com/halo/demo.git', String(name));
  }
});
