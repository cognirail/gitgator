import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FetchPackageRegistry } from './fetch-package-registry.ts';

const REGISTRY = 'https://registry.example/';

function registry(
  status: number,
  body: unknown,
): { registry: FetchPackageRegistry; urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    registry: new FetchPackageRegistry(REGISTRY, (url) => {
      urls.push(url);
      return Promise.resolve(Response.json(body, { status }));
    }),
  };
}

void test('version：取 dist.tarball 与 dist.integrity；404 是没发布；其他状态、缺字段、非 https 都抛', async () => {
  const published = {
    tarball: 'https://registry.example/gitgator-1.2.3.tgz',
    integrity: 'sha512-AAAA',
  };
  const ok = registry(200, { name: 'gitgator', version: '1.2.3', dist: published });
  assert.deepEqual(await ok.registry.version('gitgator', '1.2.3'), published);
  assert.deepEqual(ok.urls, ['https://registry.example/gitgator/1.2.3']);
  assert.equal(await registry(404, {}).registry.version('gitgator', '9.9.9'), undefined);
  await assert.rejects(registry(503, {}).registry.version('gitgator', '1.2.3'), /HTTP 503/u);
  await assert.rejects(
    registry(200, { dist: { tarball: published.tarball } }).registry.version('gitgator', '1.2.3'),
    /dist\.integrity missing/u,
  );
  await assert.rejects(
    registry(200, {
      dist: { ...published, tarball: 'http://registry.example/x.tgz' },
    }).registry.version('gitgator', '1.2.3'),
    /not https/u,
  );
});
