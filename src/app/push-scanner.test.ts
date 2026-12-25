// 扫描引擎对真 git 仓的行为：用例移植自旧 test/push-scan.test.sh 的服务端部分。假 key 运行时拼出，本文件字面上不含密钥格式。
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { GitObjectSource } from '../adapter/git-object-source.ts';
import { NodeFileSystem } from '../adapter/node-file-system.ts';
import { NodeProcessRunner } from '../adapter/node-process-runner.ts';
import { parseAllowList } from '../domain/scan/allow-list.ts';
import { parseKeywords } from '../domain/gator-rules/index.ts';
import { selectRules } from '../domain/scan/rules.ts';
import type { RefUpdate } from '../domain/receive.ts';
import { GIT, GitFixture } from '../testing/git-fixture.ts';

import { PushScanner, type ScanReport } from './push-scanner.ts';

const ZERO = '0'.repeat(40);
const AWS = `AKIA${'Q'.repeat(16)}`;
const REPOSITORY_ID = 'github.com/me/public-repo';
const fixtures: GitFixture[] = [];

after(() => {
  for (const fixture of fixtures) {
    fixture.remove();
  }
});

function newFixture(): GitFixture {
  const fixture = new GitFixture();
  fixtures.push(fixture);
  return fixture;
}

interface ScanOptions {
  readonly known?: readonly string[];
  readonly oldOid?: string;
  readonly ref?: string;
  readonly allow?: string;
  readonly isPrivate?: boolean;
}

async function scan(
  fixture: GitFixture,
  newOid: string,
  options: ScanOptions = {},
): Promise<ScanReport> {
  const keywords = parseKeywords('# 注释行不算\nacmecorp\nword:widg\n');
  assert.ok(keywords.ok);
  const allow = parseAllowList(options.allow ?? '', REPOSITORY_ID);
  assert.ok(allow.ok);
  const source = new GitObjectSource(
    { git: GIT, repository: fixture.repository, env: fixture.env },
    new NodeProcessRunner(),
    new NodeFileSystem(),
  );
  const update: RefUpdate = {
    oldOid: options.oldOid ?? ZERO,
    newOid,
    ref: options.ref ?? 'refs/heads/main',
  };
  return new PushScanner(source).scan([update], options.known ?? [], {
    rules: selectRules(keywords.rules, options.isPrivate ?? false),
    allowEntries: allow.entries,
  });
}

function rulesHit(report: ScanReport): string[] {
  return report.hits.map((hit) => `${hit.location}:${hit.line} ${hit.ruleId}`);
}

void test('clean content passes', async () => {
  const fixture = newFixture();
  fixture.write('a.txt', 'clean\n');
  const report = await scan(fixture, fixture.commit('init'));
  assert.deepEqual(rulesHit(report), []);
});

void test('file content keyword hits case-insensitively; commit message, author and file name hit too', async () => {
  const fixture = newFixture();
  fixture.write('notes.txt', 'has AcmeCorp inside\n');
  fixture.write('acmecorp-plan.md', 'x\n');
  const head = fixture.commit('mention acmecorp', 'dev@acmecorp.example');
  const hits = rulesHit(await scan(fixture, head));
  assert.ok(
    hits.some((hit) => hit.startsWith('notes.txt (') && hit.endsWith(':1 kw:acmecorp')),
    hits.join('\n'),
  );
  assert.ok(
    hits.some((hit) => hit.startsWith('commit ') && hit.endsWith('kw:acmecorp')),
    hits.join('\n'),
  );
  assert.ok(
    hits.some((hit) => hit.startsWith('tree ') && hit.endsWith('kw:acmecorp')),
    hits.join('\n'),
  );
});

void test('a hit in a path with whitespace quotes the path so its end is visible', async () => {
  const fixture = newFixture();
  fixture.write('my notes.txt', 'has AcmeCorp inside\n');
  const hits = rulesHit(await scan(fixture, fixture.commit('init')));
  assert.ok(
    hits.some((hit) => hit.startsWith('"my notes.txt" (') && hit.endsWith(':1 kw:acmecorp')),
    hits.join('\n'),
  );
});

void test('word: keywords match whole words only, hyphen counts as a boundary', async () => {
  const fixture = newFixture();
  fixture.write('a.txt', 'widget\n');
  const clean = await scan(fixture, fixture.commit('c1'));
  assert.deepEqual(rulesHit(clean), []);
  fixture.write('b.txt', 'the widg-thing\n');
  const hits = rulesHit(await scan(fixture, fixture.commit('c2')));
  assert.ok(
    hits.some((hit) => hit.endsWith('kw:widg')),
    hits.join('\n'),
  );
});

void test('secrets inside binary files are found', async () => {
  const fixture = newFixture();
  fixture.write(
    'blob.bin',
    Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(` ${AWS} `), Buffer.from([0])]),
  );
  const hits = rulesHit(await scan(fixture, fixture.commit('bin')));
  assert.ok(
    hits.some((hit) => hit.startsWith('blob.bin') && hit.endsWith('secret:aws')),
    hits.join('\n'),
  );
});

void test('ref names and annotated tag messages are scanned; deleting a ref is not', async () => {
  const fixture = newFixture();
  const head = fixture.commit('clean');
  const refHits = rulesHit(await scan(fixture, head, { ref: 'refs/heads/acmecorp-branch' }));
  assert.ok(
    refHits.some((hit) => hit.startsWith('ref refs/heads/acmecorp-branch')),
    refHits.join('\n'),
  );
  fixture.git(
    '-c',
    'user.email=t@example.com',
    '-c',
    'user.name=t',
    'tag',
    '-a',
    'v1',
    '-m',
    'release for acmecorp',
  );
  const tag = fixture.git('rev-parse', 'v1');
  const tagHits = rulesHit(await scan(fixture, tag, { ref: 'refs/tags/v1', known: [head] }));
  assert.ok(
    tagHits.some((hit) => hit.startsWith('v1 (') && hit.endsWith('kw:acmecorp')),
    tagHits.join('\n'),
  );
  assert.deepEqual(
    rulesHit(await scan(fixture, ZERO, { oldOid: head, ref: 'refs/heads/acmecorp' })),
    [],
  );
});

void test('commits the destination already has are not rescanned', async () => {
  const fixture = newFixture();
  fixture.write('old.txt', 'acmecorp\n');
  const base = fixture.commit('old');
  fixture.write('new.txt', 'clean\n');
  const head = fixture.commit('new');
  assert.deepEqual(rulesHit(await scan(fixture, head, { known: [base], oldOid: base })), []);
  assert.ok(rulesHit(await scan(fixture, head)).some((hit) => hit.startsWith('old.txt')));
});

void test('only lines missing from the old version at the same path are reported', async () => {
  const fixture = newFixture();
  fixture.write('a.txt', 'acmecorp old\n');
  const base = fixture.commit('base');
  fixture.write('a.txt', 'acmecorp old\nclean tail\n');
  const clean = fixture.commit('clean edit');
  assert.deepEqual(rulesHit(await scan(fixture, clean, { known: [base], oldOid: base })), []);
  fixture.write('a.txt', 'acmecorp old\nclean tail\nacmecorp new\n');
  const dirty = fixture.commit('dirty edit');
  const hits = rulesHit(await scan(fixture, dirty, { known: [clean], oldOid: clean }));
  assert.deepEqual(
    hits
      .filter((hit) => hit.startsWith('a.txt'))
      .map((hit) => hit.split(':').at(-2)?.split(' ', 1)[0]),
    ['3'],
  );
});

void test('the same new blob at an old path and a new path: old-line exemption applies only to the old path', async () => {
  const fixture = newFixture();
  fixture.write('a.txt', 'acmecorp old\n');
  const base = fixture.commit('base');
  fixture.write('a.txt', 'acmecorp old\nclean\n');
  fixture.write('copy.txt', 'acmecorp old\nclean\n');
  const head = fixture.commit('copy');
  const hits = rulesHit(await scan(fixture, head, { known: [base], oldOid: base }));
  assert.ok(
    hits.some((hit) => hit.startsWith('copy.txt')),
    hits.join('\n'),
  );
  assert.ok(
    hits.every((hit) => !hit.startsWith('a.txt')),
    hits.join('\n'),
  );
});

void test('a pure rename uploads no new blob; rename plus edit scans the new path in full', async () => {
  const fixture = newFixture();
  fixture.write('a.txt', 'acmecorp old\n');
  const base = fixture.commit('base');
  fixture.git('mv', 'a.txt', 'b.txt');
  const renamed = fixture.commit('rename');
  assert.ok(
    rulesHit(await scan(fixture, renamed, { known: [base], oldOid: base })).every(
      (hit) => !hit.startsWith('b.txt'),
    ),
  );
  fixture.git('mv', 'b.txt', 'c.txt');
  fixture.write('c.txt', 'acmecorp old\nmore\n');
  const moved = fixture.commit('rename and edit');
  const hits = rulesHit(await scan(fixture, moved, { known: [renamed], oldOid: renamed }));
  assert.ok(
    hits.some((hit) => hit.startsWith('c.txt')),
    hits.join('\n'),
  );
});

void test('allow passes named rules on matching paths of this repository only', async () => {
  const fixture = newFixture();
  fixture.write('fix/deep/key.txt', `${AWS} acmecorp\n`);
  fixture.write('other/key.txt', `${AWS}\n`);
  const head = fixture.commit('fixtures');
  const allow = '# 注释\ngithub.com/ME/public-repo fix/**/*.txt secret:*\n';
  const hits = rulesHit(await scan(fixture, head, { allow }));
  assert.ok(
    hits.some((hit) => hit.startsWith('fix/deep/key.txt') && hit.endsWith('kw:acmecorp')),
    hits.join('\n'),
  );
  assert.ok(
    hits.every((hit) => !(hit.startsWith('fix/deep/key.txt') && hit.endsWith('secret:aws'))),
    hits.join('\n'),
  );
  assert.ok(
    hits.some((hit) => hit.startsWith('other/key.txt') && hit.endsWith('secret:aws')),
    hits.join('\n'),
  );
  const elsewhere = rulesHit(
    await scan(fixture, head, { allow: 'github.com/someone/else fix/** *\n' }),
  );
  assert.ok(
    elsewhere.some((hit) => hit.startsWith('fix/deep/key.txt') && hit.endsWith('secret:aws')),
  );
});

void test('allow path globs match raw path bytes: ? is one byte, not one character', async () => {
  const fixture = newFixture();
  fixture.write('a.txt', `${AWS}\n`);
  fixture.write('中.txt', `${AWS}\n`);
  const head = fixture.commit('one-byte and multi-byte names');
  const hits = rulesHit(
    await scan(fixture, head, { allow: 'github.com/me/public-repo ?.txt secret:*\n' }),
  );
  assert.ok(
    hits.every((hit) => !hit.startsWith('a.txt')),
    hits.join('\n'),
  );
  assert.ok(
    hits.some((hit) => hit.startsWith('中.txt') && hit.endsWith('secret:aws')),
    hits.join('\n'),
  );
});

void test('root tree entries the destination already has are not reported again', async () => {
  const fixture = newFixture();
  fixture.write('acmecorp-plan.md', 'x\n');
  const base = fixture.commit('base');
  fixture.write('other.txt', 'clean\n');
  const head = fixture.commit('unrelated edit');
  const hits = rulesHit(await scan(fixture, head, { known: [base], oldOid: base }));
  assert.ok(
    hits.every((hit) => !hit.startsWith('tree ')),
    hits.join('\n'),
  );
});

void test('the same blob placed in an allowed path and another path is still caught at the other path', async () => {
  const fixture = newFixture();
  fixture.write('fix/key.txt', `${AWS}\n`);
  fixture.write('src/leak.txt', `${AWS}\n`);
  const head = fixture.commit('same blob twice');
  const hits = rulesHit(
    await scan(fixture, head, { allow: 'github.com/me/public-repo fix/** *\n' }),
  );
  assert.ok(
    hits.some((hit) => hit.startsWith('src/leak.txt') && hit.endsWith('secret:aws')),
    hits.join('\n'),
  );
});

void test('private repositories skip keywords but never secrets', async () => {
  const fixture = newFixture();
  fixture.write('a.txt', `acmecorp ${AWS}\n`);
  const hits = rulesHit(await scan(fixture, fixture.commit('c'), { isPrivate: true }));
  assert.ok(hits.some((hit) => hit.endsWith('secret:aws')));
  assert.ok(hits.every((hit) => !hit.endsWith('kw:acmecorp')));
});

void test('LFS pointers: unreadable content is reported, readable content is scanned', async () => {
  const fixture = newFixture();
  const sha = 'a'.repeat(64);
  fixture.write(
    'big.bin',
    `version https://git-lfs.github.com/spec/v1\noid sha256:${sha}\nsize 3\n`,
  );
  const head = fixture.commit('lfs');
  const missing = await scan(fixture, head);
  assert.deepEqual(
    missing.unreadableLfs.map((item) => item.sha256),
    [sha],
  );
  fixture.writeUntracked(`.git/lfs/objects/aa/aa/${sha}`, `real ${AWS}\n`);
  const report = await scan(fixture, head);
  assert.deepEqual(report.unreadableLfs, []);
  assert.ok(rulesHit(report).some((hit) => hit.includes('[LFS]') && hit.endsWith('secret:aws')));
});
