// update → activate 集成：真 git、真 tar、临时目录里的真文件系统；不 sudo、不改属主，执行链核对由替身代替。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { NodeFileSystem } from '../adapter/node-file-system.ts';
import { NodeProcessRunner } from '../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../adapter/node-release-store.ts';
import type { GatewayConfig } from '../domain/gateway-config.ts';
import { LEGACY_RELEASE, type InstallLayout } from '../domain/install-layout.ts';
import type { NodeArchive } from '../domain/node-runtime.ts';
import { GIT, GitFixture } from '../testing/git-fixture.ts';

import { ReleaseActivate } from './release-activate.ts';
import { ReleaseUpdate, type UpdateOutcome } from './release-update.ts';

const fixtures: GitFixture[] = [];

after(() => {
  for (const fixture of fixtures) {
    fixture.remove();
  }
});

const BINARY = 'node-vtest/bin/node';
const NODE_BYTES = 'fake node binary\n';

interface World {
  readonly fixture: GitFixture;
  readonly root: string;
  readonly configDirectory: string;
  readonly layout: InstallLayout;
  readonly archive: NodeArchive;
  readonly archiveBytes: Uint8Array;
}

function sha256(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

/** 源码仓（src + 四个启动器）、用户配置、一个只含 bin/node 的 tar.gz 下载包 */
function world(): World {
  const fixture = new GitFixture();
  fixtures.push(fixture);
  const root = realpathSync(fixture.root);
  fixture.write('src/entry/gateway/serve.ts', 'export {};\n');
  for (const launcher of [
    'gitgator-serve',
    'hooks/pre-receive',
    'git-remote-gitgator',
    'git-credential-gitgator',
  ]) {
    fixture.write(`launcher/${launcher}`, `#!/bin/sh\n# ${launcher}\n`);
  }
  fixture.write('README.md', 'not exported\n');
  fixture.commit('init');
  const configDirectory = path.join(root, 'config');
  mkdirSync(configDirectory);
  writeFileSync(
    path.join(configDirectory, 'config'),
    'owners = Halo\nlogin = Halo\nidentity = t <t@example.com>\npass_hosts = gitlab.example.com\n',
  );
  writeFileSync(path.join(configDirectory, 'keywords'), '# rules\nprojectx\n');
  writeFileSync(path.join(configDirectory, 'allow'), '');
  const build = path.join(root, 'build');
  mkdirSync(path.join(build, path.dirname(BINARY)), { recursive: true });
  writeFileSync(path.join(build, BINARY), NODE_BYTES);
  const tarball = path.join(root, 'node.tar.gz');
  execFileSync('/usr/bin/tar', ['-c', '-z', '-f', tarball, '-C', build, BINARY]);
  const archiveBytes = readFileSync(tarball);
  const archive: NodeArchive = {
    fileName: 'node.tar.gz',
    url: 'https://nodejs.example/node.tar.gz',
    sha256: sha256(archiveBytes),
    binary: BINARY,
  };
  const layout: InstallLayout = {
    entry: path.join(root, 'libexec', 'gitgator'),
    releases: path.join(root, 'libexec', 'gitgator-releases'),
    state: path.join(root, 'state'),
  };
  mkdirSync(path.join(root, 'libexec'));
  mkdirSync(path.join(root, 'tmp'));
  return { fixture, root, configDirectory, layout, archive, archiveBytes };
}

function updater(w: World, downloaded = w.archiveBytes): ReleaseUpdate {
  return new ReleaseUpdate({
    git: GIT,
    gitEnv: w.fixture.env,
    runner: new NodeProcessRunner(),
    fileSystem: new NodeFileSystem(),
    store: new NodeReleaseStore(false),
    nodeArchive: w.archive,
    downloadNode: (): Promise<Uint8Array> => Promise.resolve(downloaded),
    isPinnedArchive: (content): boolean => sha256(content) === w.archive.sha256,
  });
}

function update(w: World, revision = 'HEAD', downloaded?: Uint8Array): Promise<UpdateOutcome> {
  return updater(w, downloaded).run({
    repository: w.fixture.repository,
    revision,
    configDirectory: w.configDirectory,
    stagingParent: path.join(w.root, 'tmp'),
  });
}

function activator(w: World, rejection: readonly string[] = []): ReleaseActivate {
  const config: GatewayConfig = {
    library: w.layout.entry,
    home: path.join(w.root, 'home'),
    git: GIT,
    path: '/usr/bin:/bin',
    upstreamBase: 'https://github.com/',
    apiBase: 'https://api.github.com',
    isChainChecked: true,
    log: path.join(w.root, 'push.jsonl'),
    isServeViaSudo: true,
    security: '/usr/bin/security',
  };
  return new ReleaseActivate({
    layout: w.layout,
    config,
    fileSystem: new NodeFileSystem(),
    store: new NodeReleaseStore(false),
    runner: new NodeProcessRunner(),
    nodeArchive: w.archive,
    isPinnedArchive: (content): boolean => sha256(content) === w.archive.sha256,
    verifyCandidate: (): Promise<readonly string[]> => Promise.resolve(rejection),
  });
}

async function staged(w: World): Promise<{ staging: string; hash: string }> {
  const outcome = await update(w);
  assert.equal(outcome.kind, 'staged');
  return outcome;
}

function mode(file: string): number {
  return lstatSync(file).mode & 0o777;
}

void test('update：只导出提交里的 src 与启动器，配上 policy 与下载包，给出 16 位哈希', async () => {
  const w = world();
  const { staging, hash } = await staged(w);
  assert.match(hash, /^[0-9a-f]{16}$/);
  assert.equal(path.dirname(staging), path.join(w.root, 'tmp'));
  for (const file of [
    'gitgator-serve',
    'hooks/pre-receive',
    'git-remote-gitgator',
    'git-credential-gitgator',
    'src/entry/gateway/serve.ts',
    'package.json',
    'node.tar.gz',
  ]) {
    assert.equal(existsSync(path.join(staging, file)), true, file);
  }
  assert.equal(existsSync(path.join(staging, 'launcher')), false);
  assert.equal(existsSync(path.join(staging, 'README.md')), false);
  const policy = (name: string): string => readFileSync(path.join(staging, 'policy', name), 'utf8');
  assert.equal(policy('owners'), 'Halo\n');
  assert.equal(policy('identity'), 't <t@example.com>\n');
  assert.equal(policy('pass_hosts'), 'gitlab.example.com\n');
  assert.equal(policy('refuse_remote_hosts'), '');
  assert.equal(policy('keywords'), '# rules\nprojectx\n');
});

void test('update 拒绝：版本不是提交、关键字无效、word: 为空、下载包不符；拒绝时不留暂存目录', async () => {
  const w = world();
  const bad = await update(w, '--output=x');
  assert.deepEqual(bad, {
    kind: 'refused',
    issue: { code: 'badRevision', revision: '--output=x' },
  });
  writeFileSync(path.join(w.configDirectory, 'keywords'), '# only comments\n\n');
  const comments = await update(w);
  assert.deepEqual(comments.kind === 'refused' && comments.issue, { code: 'keywordsEmpty' });
  writeFileSync(path.join(w.configDirectory, 'keywords'), 'projectx\nword:  \n');
  const empty = await update(w);
  assert.deepEqual(empty.kind === 'refused' && empty.issue, { code: 'keywordWordEmpty', line: 2 });
  writeFileSync(path.join(w.configDirectory, 'keywords'), 'projectx\n');
  const checksum = await update(w, 'HEAD', new TextEncoder().encode('tampered'));
  assert.equal(checksum.kind === 'refused' && checksum.issue.code, 'nodeChecksum');
  assert.deepEqual(
    execFileSync('/bin/ls', ['-A', path.join(w.root, 'tmp')], { encoding: 'utf8' }),
    '',
  );
});

void test('首装：入口是指向版本目录的链接，版本目录权限、conf、解出的 node 都对', async () => {
  const w = world();
  const { staging, hash } = await staged(w);
  const outcome = await activator(w).run(hash, staging);
  assert.equal(outcome.kind, 'activated');
  const { release } = outcome;
  assert.equal(path.dirname(release), w.layout.releases);
  assert.ok(path.basename(release).startsWith(`${hash}-`));
  assert.equal(lstatSync(w.layout.entry).isSymbolicLink(), true);
  assert.equal(realpathSync(w.layout.entry), release);
  assert.equal(readlinkSync(w.layout.entry).startsWith('gitgator-releases/'), true);
  assert.equal(readFileSync(path.join(release, 'runtime', 'node'), 'utf8'), NODE_BYTES);
  assert.equal(mode(path.join(release, 'runtime', 'node')), 0o755);
  assert.equal(mode(path.join(release, 'gitgator-serve')), 0o755);
  assert.equal(mode(path.join(release, 'hooks', 'pre-receive')), 0o755);
  assert.equal(mode(path.join(release, 'policy', 'keywords')), 0o644);
  assert.equal(mode(path.join(release, 'policy')), 0o755);
  assert.match(
    readFileSync(path.join(release, 'conf'), 'utf8'),
    /^GG_LIBRARY=.*\/libexec\/gitgator$/m,
  );
  assert.equal(existsSync(path.join(release, 'node.tar.gz')), false);
  assert.equal(existsSync(path.join(w.layout.state, 'staging')), false);
});

void test('从旧版真目录迁移：旧目录挪到 legacy；下一次激活删掉 legacy 与上一版', async () => {
  const w = world();
  mkdirSync(w.layout.entry);
  writeFileSync(path.join(w.layout.entry, 'push-scan.pl'), 'old\n');
  const first = await staged(w);
  const activated = await activator(w).run(first.hash, first.staging);
  assert.equal(activated.kind, 'activated');
  const legacy = path.join(w.layout.releases, LEGACY_RELEASE);
  assert.equal(readFileSync(path.join(legacy, 'push-scan.pl'), 'utf8'), 'old\n');
  assert.equal(existsSync(path.join(w.layout.entry, 'push-scan.pl')), false);
  const second = await staged(w);
  const again = await activator(w).run(second.hash, second.staging);
  assert.equal(again.kind, 'activated');
  assert.equal(existsSync(legacy), false);
  const releases = execFileSync('/bin/ls', [w.layout.releases], { encoding: 'utf8' }).trim();
  assert.equal(releases, path.basename(again.release));
});

void test('activate 拒绝且不碰入口：哈希格式错、暂存区被改、含链接、执行链不过', async () => {
  const w = world();
  const { staging, hash } = await staged(w);
  const badHash = await activator(w).run('../../etc', staging);
  assert.equal(badHash.kind === 'refused' && badHash.issue.code, 'badHash');
  const pointer = path.join(w.root, 'staging-link');
  symlinkSync(staging, pointer);
  const viaLink = await activator(w).run(hash, pointer);
  assert.deepEqual(viaLink.kind === 'refused' && viaLink.issue, {
    code: 'stagingIrregular',
    path: '.',
  });
  const relative = await activator(w).run(hash, 'tmp/x');
  assert.equal(relative.kind === 'refused' && relative.issue.code, 'stagingNotAbsolute');
  const rejected = await activator(w, ['writable /x']).run(hash, staging);
  assert.deepEqual(rejected.kind === 'refused' && rejected.issue, {
    code: 'candidateRejected',
    lines: ['writable /x'],
  });
  assert.deepEqual(execFileSync('/bin/ls', ['-A', w.layout.releases], { encoding: 'utf8' }), '');
  appendFileSync(path.join(staging, 'policy', 'allow'), 'x');
  const changed = await activator(w).run(hash, staging);
  assert.equal(changed.kind === 'refused' && changed.issue.code, 'hashMismatch');
  symlinkSync('/etc/hosts', path.join(staging, 'policy', 'extra'));
  const linked = await activator(w).run(hash, staging);
  assert.deepEqual(linked.kind === 'refused' && linked.issue, {
    code: 'stagingIrregular',
    path: 'policy/extra',
  });
  assert.equal(existsSync(w.layout.entry), false);
  assert.equal(existsSync(path.join(w.layout.state, 'staging')), false);
});
