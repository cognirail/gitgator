import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MemoryFileSystem } from '../testing/memory-file-system.ts';

import { FetchGithubApi, parseHeaderLines, type FetchFunction } from './fetch-github-api.ts';

const API = 'http://127.0.0.1:9';
const HEADER_FILE = '/home/.gh-auth-header';

interface Call {
  readonly url: string;
  readonly headers: Record<string, string>;
}

function respond(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): { fetch: FetchFunction; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchFunction = (url, init) => {
    calls.push({ url, headers: { ...(init.headers as Record<string, string>) } });
    return Promise.resolve(
      new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers }),
    );
  };
  return { fetch, calls };
}

/** 文件存在但读不了（权限） */
class UnreadableFileSystem extends MemoryFileSystem {
  override readText(): Promise<string> {
    return Promise.reject(new Error('EACCES'));
  }
}

const failingFetch: FetchFunction = () => Promise.reject(new TypeError('fetch failed'));

function api(fetch: FetchFunction, files: Readonly<Record<string, string>> = {}): FetchGithubApi {
  return new FetchGithubApi(API, HEADER_FILE, new MemoryFileSystem(files), fetch);
}

void test('认证头文件里的头只进请求头', async () => {
  const { fetch, calls } = respond(200, { private: true });
  const header = ['Authorization: Bearer test-value', ''].join('\n');
  await api(fetch, { [HEADER_FILE]: header }).getRepository('halo/demo');
  const [call] = calls;
  assert.ok(call !== undefined);
  assert.equal(call.url, `${API}/repos/halo/demo`);
  assert.equal(call.headers.Authorization, 'Bearer test-value');
  assert.equal(call.headers.Accept, 'application/vnd.github+json');
});

void test('头文件不在按匿名', async () => {
  const { fetch, calls } = respond(200, { private: false });
  const lookup = await api(fetch).getRepository('halo/demo');
  assert.deepEqual(lookup, { ok: true, isPrivate: false, parent: undefined, fullName: undefined });
  assert.equal(calls[0]?.headers.Authorization, undefined);
});

void test('private 只认布尔；fork 才读 parent.full_name', async () => {
  const stringy = await api(respond(200, { private: 'true' }).fetch).getRepository('a/b');
  assert.deepEqual(stringy, {
    ok: true,
    isPrivate: undefined,
    parent: undefined,
    fullName: undefined,
  });
  const fork = await api(
    respond(200, { private: false, fork: true, parent: { full_name: 'Up/b' } }).fetch,
  ).getRepository('a/b');
  assert.deepEqual(fork, { ok: true, isPrivate: false, parent: 'Up/b', fullName: undefined });
  const notFork = await api(
    respond(200, { fork: false, parent: { full_name: 'Up/b' } }).fetch,
  ).getRepository('a/b');
  assert.deepEqual(notFork, {
    ok: true,
    isPrivate: undefined,
    parent: undefined,
    fullName: undefined,
  });
});

void test('full_name 原样带出（仓转让后以它为准）', async () => {
  const lookup = await api(respond(200, { private: true, full_name: 'New/b' }).fetch).getRepository(
    'a/b',
  );
  assert.deepEqual(lookup, { ok: true, isPrivate: true, parent: undefined, fullName: 'New/b' });
});

void test('非 200 给状态码；JSON 坏了按未知；网络错误给 network', async () => {
  assert.deepEqual(await api(respond(404, {}).fetch).getRepository('a/b'), {
    ok: false,
    status: 404,
  });
  assert.deepEqual(await api(respond(200, 'not json').fetch).getRepository('a/b'), {
    ok: true,
    isPrivate: undefined,
    parent: undefined,
    fullName: undefined,
  });
  assert.deepEqual(await api(failingFetch).getRepository('a/b'), { ok: false, status: 'network' });
});

void test('getUser 读 x-oauth-scopes', async () => {
  const { fetch } = respond(200, {}, { 'x-oauth-scopes': 'repo, workflow' });
  assert.deepEqual(await api(fetch).getUser(), { ok: true, scopes: 'repo, workflow' });
  assert.deepEqual(await api(respond(401, {}).fetch).getUser(), { ok: false, status: 401 });
});

void test('头文件读不了（不是不存在）就抛，不悄悄变匿名', async () => {
  const fileSystem = new UnreadableFileSystem({});
  const unreadable = new FetchGithubApi(API, HEADER_FILE, fileSystem, respond(200, {}).fetch);
  await assert.rejects(unreadable.getUser(), /cannot read GitHub auth header file/);
});

void test('parseHeaderLines：一行一个「名: 值」，空行与没有冒号的行跳过', () => {
  assert.deepEqual(parseHeaderLines('A: 1\r\n\nbroken\nB:2: 3\n'), { A: '1', B: '2: 3' });
});
