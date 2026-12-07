import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ReadTokenStore } from '../port/read-token-store.ts';

import { answerCredential } from './credential-helper.ts';

/** 按 owner 记一个占位值；记下被问过哪些 owner */
class MapStore implements ReadTokenStore {
  private readonly values: ReadonlyMap<string, string>;
  readonly asked: string[] = [];

  constructor(values: Readonly<Record<string, string>>) {
    this.values = new Map(Object.entries(values));
  }

  find(owner: string): Promise<string | undefined> {
    this.asked.push(owner);
    return Promise.resolve(this.values.get(owner));
  }
}

const OWNERS = ['Halo', 'cognirail'];
const request = (fields: string): string => `${fields}\n\n`;

void test('名单里的 owner：按名单原写法取值，输出用户名与值两行', async () => {
  const store = new MapStore({ Halo: 'placeholder-1' });
  const output = await answerCredential(
    'get',
    request('protocol=https\nhost=github.com\npath=halo/demo.git'),
    OWNERS,
    store,
  );
  assert.match(output, /^username=[^\n]+\n[a-z]+=placeholder-1\n$/);
  assert.deepEqual(store.asked, ['Halo']);
});

void test('不该答的请求什么都不输出，也不去问存储', async () => {
  const store = new MapStore({ Halo: 'placeholder-1' });
  const cases = [
    ['get', 'protocol=https\nhost=github.com\npath=stranger/demo.git'],
    ['get', 'protocol=http\nhost=github.com\npath=halo/demo.git'],
    ['get', 'protocol=https\nhost=gitlab.com\npath=halo/demo.git'],
    ['get', 'protocol=https\nhost=github.com'],
    ['store', 'protocol=https\nhost=github.com\npath=halo/demo.git'],
    ['erase', 'protocol=https\nhost=github.com\npath=halo/demo.git'],
  ] as const;
  for (const [operation, fields] of cases) {
    assert.equal(await answerCredential(operation, request(fields), OWNERS, store), '', fields);
  }
  assert.deepEqual(store.asked, []);
});

void test('存储里没有该 owner 的值：什么都不输出', async () => {
  const output = await answerCredential(
    'get',
    request('protocol=https\nhost=GitHub.com\npath=cognirail/x'),
    OWNERS,
    new MapStore({}),
  );
  assert.equal(output, '');
});
