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
import type { PackageRegistry } from '../port/package-registry.ts';
import { LAUNCHERS } from '../domain/release.ts';
import { GIT, GitFixture } from '../testing/git-fixture.ts';

import { GitReleaseSource } from './git-release-source.ts';
import { InstalledReleaseSource } from './installed-release-source.ts';
import { PackageReleaseSource } from './package-release-source.ts';
import { ReleaseActivate, type ActivateOutcome } from './release-activate.ts';
import type { ReleaseSource } from './release-source.ts';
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
  for (const launcher of LAUNCHERS.keys()) {
    fixture.write(launcher, `#!/bin/sh\n# ${launcher}\n`);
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
    links: [],
  };
  mkdirSync(path.join(root, 'libexec'));
  mkdirSync(path.join(root, 'tmp'));
  return { fixture, root, configDirectory, layout, archive, archiveBytes };
}

function updater(w: World, downloaded = w.archiveBytes): ReleaseUpdate {
  return new ReleaseUpdate({
    fileSystem: new NodeFileSystem(),
    store: new NodeReleaseStore(false),
    nodeArchive: w.archive,
    downloadNode: (): Promise<Uint8Array> => Promise.resolve(downloaded),
    isPinnedArchive: (content): boolean => sha256(content) === w.archive.sha256,
  });
}

function gitSource(w: World, revision: string): GitReleaseSource {
  return new GitReleaseSource(
    {
      git: GIT,
      gitEnv: w.fixture.env,
      runner: new NodeProcessRunner(),
      store: new NodeReleaseStore(false),
    },
    w.fixture.repository,
    revision,
  );
}

function update(
  w: World,
  revision = 'HEAD',
  downloaded?: Uint8Array,
  source: ReleaseSource = gitSource(w, revision),
): Promise<UpdateOutcome> {
  return updater(w, downloaded).run({
    source,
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
    gitlabUpstreamBase: 'https://',
    gitlabApiBase: 'https://',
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

/** 只需格式合法的场景；记录与改规则用例用 update 给出的真实提交 */
const ANY_COMMIT = 'c'.repeat(40);

interface Staged {
  readonly staging: string;
  readonly hash: string;
  readonly commit: string;
  readonly subject?: string | undefined;
}

async function staged(w: World): Promise<Staged> {
  const outcome = await update(w);
  assert.equal(outcome.kind, 'staged');
  return outcome;
}

/** 普通激活（不是改规则）；提交默认取暂存时的那个 */
function activate(
  activator: ReleaseActivate,
  hash: string,
  staging: string,
  options: { readonly commit?: string; readonly isRulesOnly?: boolean } = {},
): Promise<ActivateOutcome> {
  return activator.run({
    hash,
    staging,
    commit: options.commit ?? ANY_COMMIT,
    isRulesOnly: options.isRulesOnly ?? false,
  });
}

function mode(file: string): number {
  return lstatSync(file).mode & 0o777;
}

void test('update：只导出提交里的 src 与启动器，配上 policy 与下载包，给出 16 位哈希', async () => {
  const w = world();
  const { staging, hash, subject } = await staged(w);
  assert.match(hash, /^[0-9a-f]{16}$/);
  // 激活前给人看的说明首行取自真 git
  assert.equal(subject, 'init');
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
  const outcome = await activate(activator(w), hash, staging);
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
  const activated = await activate(activator(w), first.hash, first.staging);
  assert.equal(activated.kind, 'activated');
  const legacy = path.join(w.layout.releases, LEGACY_RELEASE);
  assert.equal(readFileSync(path.join(legacy, 'push-scan.pl'), 'utf8'), 'old\n');
  assert.equal(existsSync(path.join(w.layout.entry, 'push-scan.pl')), false);
  const second = await staged(w);
  const again = await activate(activator(w), second.hash, second.staging);
  assert.equal(again.kind, 'activated');
  assert.equal(existsSync(legacy), false);
  const releases = execFileSync('/bin/ls', [w.layout.releases], { encoding: 'utf8' }).trim();
  assert.equal(releases, path.basename(again.release));
});

void test('activate 拒绝且不碰入口：哈希格式错、暂存区被改、含链接、执行链不过', async () => {
  const w = world();
  const { staging, hash } = await staged(w);
  const badHash = await activate(activator(w), '../../etc', staging);
  assert.equal(badHash.kind === 'refused' && badHash.issue.code, 'badHash');
  const pointer = path.join(w.root, 'staging-link');
  symlinkSync(staging, pointer);
  const viaLink = await activate(activator(w), hash, pointer);
  assert.deepEqual(viaLink.kind === 'refused' && viaLink.issue, {
    code: 'stagingIrregular',
    path: '.',
  });
  const relative = await activate(activator(w), hash, 'tmp/x');
  assert.equal(relative.kind === 'refused' && relative.issue.code, 'stagingNotAbsolute');
  const rejected = await activate(activator(w, ['writable /x']), hash, staging);
  assert.deepEqual(rejected.kind === 'refused' && rejected.issue, {
    code: 'candidateRejected',
    lines: ['writable /x'],
  });
  assert.deepEqual(execFileSync('/bin/ls', ['-A', w.layout.releases], { encoding: 'utf8' }), '');
  appendFileSync(path.join(staging, 'policy', 'allow'), 'x');
  const changed = await activate(activator(w), hash, staging);
  assert.equal(changed.kind === 'refused' && changed.issue.code, 'hashMismatch');
  symlinkSync('/etc/hosts', path.join(staging, 'policy', 'extra'));
  const linked = await activate(activator(w), hash, staging);
  assert.deepEqual(linked.kind === 'refused' && linked.issue, {
    code: 'stagingIrregular',
    path: 'policy/extra',
  });
  assert.equal(existsSync(w.layout.entry), false);
  assert.equal(existsSync(path.join(w.layout.state, 'staging')), false);
});

void test('激活后把提交记进 <state>/release；提交格式不对拒绝', async () => {
  const w = world();
  const { staging, hash, commit } = await staged(w);
  const bad = await activate(activator(w), hash, staging, { commit: 'HEAD' });
  assert.deepEqual(bad.kind === 'refused' && bad.issue, { code: 'badCommit', commit: 'HEAD' });
  const done = await activate(activator(w), hash, staging, { commit });
  assert.equal(done.kind === 'activated' && done.isCommitRecorded, true);
  assert.equal(readFileSync(path.join(w.layout.state, 'release'), 'utf8'), `${commit}\n`);
});

void test('改规则：只有 policy/ 变了才放行；代码变了列出差异路径拒绝；没装过拒绝', async () => {
  const w = world();
  const first = await staged(w);
  const nothing = await activate(activator(w), first.hash, first.staging, {
    commit: first.commit,
    isRulesOnly: true,
  });
  assert.deepEqual(nothing.kind === 'refused' && nothing.issue, {
    code: 'rulesOnlyNothingInstalled',
    entry: w.layout.entry,
  });
  const installed = await activate(activator(w), first.hash, first.staging, {
    commit: first.commit,
  });
  assert.equal(installed.kind, 'activated');
  appendFileSync(path.join(w.configDirectory, 'keywords'), 'projecty\n');
  const rules = await staged(w);
  const ruled = await activate(activator(w), rules.hash, rules.staging, {
    commit: rules.commit,
    isRulesOnly: true,
  });
  assert.equal(ruled.kind, 'activated');
  w.fixture.write('src/entry/gateway/serve.ts', 'export const smuggled = 1;\n');
  w.fixture.write('src/extra.ts', 'export {};\n');
  w.fixture.commit('code change');
  const code = await staged(w);
  const smuggled = await activate(activator(w), code.hash, code.staging, {
    commit: code.commit,
    isRulesOnly: true,
  });
  assert.deepEqual(smuggled.kind === 'refused' && smuggled.issue, {
    code: 'rulesOnlyCodeChanged',
    paths: ['src/entry/gateway/serve.ts', 'src/extra.ts'],
  });
  assert.equal(realpathSync(w.layout.entry), ruled.release);
});

void test('改规则沿用已装代码：从已装版本照拷代码，与 git 导出同一提交的哈希相同，rules-only 放行', async () => {
  const w = world();
  const first = await staged(w);
  const installed = await activate(activator(w), first.hash, first.staging, {
    commit: first.commit,
  });
  assert.equal(installed.kind, 'activated');
  const fromGit = await staged(w);
  const fromInstalled = await update(
    w,
    'HEAD',
    undefined,
    new InstalledReleaseSource(
      { fileSystem: new NodeFileSystem(), store: new NodeReleaseStore(false) },
      w.layout.entry,
      first.commit,
    ),
  );
  assert.equal(fromInstalled.kind, 'staged');
  assert.equal(fromInstalled.hash, fromGit.hash);
  assert.equal(fromInstalled.subject, undefined);
  appendFileSync(path.join(w.configDirectory, 'keywords'), 'projecty\n');
  const ruled = await update(
    w,
    'HEAD',
    undefined,
    new InstalledReleaseSource(
      { fileSystem: new NodeFileSystem(), store: new NodeReleaseStore(false) },
      w.layout.entry,
      first.commit,
    ),
  );
  assert.equal(ruled.kind, 'staged');
  const activated = await activate(activator(w), ruled.hash, ruled.staging, {
    commit: first.commit,
    isRulesOnly: true,
  });
  assert.equal(activated.kind, 'activated');
});

/** 照 npm pack 的布局（条目都在 package/ 下）打出同一提交的 tarball，配上 release.json */
function packTarball(w: World, commit: string, version: string): Uint8Array {
  const build = path.join(w.root, `pack-${version}`);
  mkdirSync(path.join(build, 'package'), { recursive: true });
  const archive = execFileSync(
    GIT,
    ['-C', w.fixture.repository, 'archive', 'HEAD', 'src', 'launcher'],
    {
      env: w.fixture.env,
    },
  );
  execFileSync('/usr/bin/tar', ['-x', '-f', '-', '-C', path.join(build, 'package')], {
    input: archive,
  });
  writeFileSync(
    path.join(build, 'package', 'release.json'),
    JSON.stringify({ version, commit, subject: 'init' }),
  );
  const tarball = path.join(w.root, `gitgator-${version}.tgz`);
  execFileSync('/usr/bin/tar', ['-c', '-z', '-f', tarball, '-C', build, 'package']);
  return readFileSync(tarball);
}

function sri(content: Uint8Array): string {
  return `sha512-${createHash('sha512').update(content).digest('base64')}`;
}

function packageSource(w: World, registry: PackageRegistry, info: string): PackageReleaseSource {
  const directory = path.join(w.root, 'npm-gitgator');
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, 'release.json'), info);
  return new PackageReleaseSource(
    {
      fileSystem: new NodeFileSystem(),
      runner: new NodeProcessRunner(),
      store: new NodeReleaseStore(false),
      registry,
    },
    directory,
  );
}

void test('npm 来源：按 registry 的 sha512 核对后从 tarball 导出，与 git 同一提交哈希相同；不符、未发布、坏 release.json 都拒', async () => {
  const w = world();
  const commit = execFileSync(GIT, ['-C', w.fixture.repository, 'rev-parse', 'HEAD'], {
    env: w.fixture.env,
    encoding: 'utf8',
  }).trim();
  const tarball = packTarball(w, commit, '1.2.3');
  const info = JSON.stringify({ version: '1.2.3', commit, subject: 'init' });
  let integrity = sri(tarball);
  const registry: PackageRegistry = {
    version: (name, version) =>
      Promise.resolve(
        name === 'gitgator' && version === '1.2.3'
          ? { tarball: 'https://registry.example/gitgator-1.2.3.tgz', integrity }
          : undefined,
      ),
    download: () => Promise.resolve(tarball),
  };
  const fromGit = await staged(w);
  const fromPackage = await update(w, 'HEAD', undefined, packageSource(w, registry, info));
  assert.equal(fromPackage.kind, 'staged');
  assert.equal(fromPackage.hash, fromGit.hash);
  assert.deepEqual(
    [fromPackage.version, fromPackage.commit, fromPackage.subject],
    ['1.2.3', commit, 'init'],
  );
  assert.equal(existsSync(path.join(fromPackage.staging, 'release.json')), false);
  integrity = sri(new TextEncoder().encode('other'));
  const tampered = await update(w, 'HEAD', undefined, packageSource(w, registry, info));
  assert.deepEqual(tampered.kind === 'refused' && tampered.issue, {
    code: 'packageIntegrity',
    version: '1.2.3',
  });
  const missing = await update(
    w,
    'HEAD',
    undefined,
    packageSource(w, registry, JSON.stringify({ version: '9.9.9', commit, subject: 'x' })),
  );
  assert.deepEqual(missing.kind === 'refused' && missing.issue, {
    code: 'packageNotPublished',
    version: '9.9.9',
  });
  const broken = await update(w, 'HEAD', undefined, packageSource(w, registry, '{'));
  assert.equal(broken.kind === 'refused' && broken.issue.code, 'packageInfoInvalid');
});
