// 端到端（GitLab）：真 git push -o → serve 入口 → 缓存仓 receive-pack → pre-receive → 带着 push options 转推到本地 file:// 上游。
// 上游裸仓开了 advertisePushOptions，post-receive 记下收到的 options 并回一行「MR 链接」，验证网关原样转交。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { startFakeGithubApi } from '../../testing/fake-github-api.ts';
import { GIT, GitFixture } from '../../testing/git-fixture.ts';
import { installGateway, type InstalledGateway } from '../../testing/installed-gateway.ts';

const HOST = 'code.example.com';
const TOKEN = 'fixture-gitlab-token';
const fixtures: GitFixture[] = [];
const api = await startFakeGithubApi({
  gitlabProjects: new Map([
    [`${HOST}/ops/deploy`, 'private'],
    [`${HOST}/team/app`, 'public'],
  ]),
});

after(() => {
  api.close();
  for (const fixture of fixtures) {
    fixture.remove();
  }
});

interface World extends InstalledGateway {
  readonly wrapper: string;
  /** GitLab 上游裸仓 */
  readonly project: string;
  /** 上游 post-receive 记下的 push options */
  readonly received: string;
}

function install(projectPath: string, options: { readonly allowAutoMerge?: string } = {}): World {
  const fixture = new GitFixture();
  fixtures.push(fixture);
  const installed = installGateway(fixture, {
    apiBase: api.base,
    gitlabHosts: `${HOST}\n`,
    denyTags: `${HOST}/ops/*\n`,
    allowAutoMerge: options.allowAutoMerge ?? '',
  });
  const root = path.dirname(path.dirname(path.dirname(installed.upstream)));
  writeFileSync(
    path.join(root, 'home', '.gitlab-credentials'),
    `https://oauth2:${TOKEN}@${HOST}\n`,
  );
  const project = path.join(root, 'gitlab', HOST, `${projectPath}.git`);
  fixture.git('clone', '-q', '--bare', fixture.repository, project);
  fixture.git('--git-dir', project, 'config', 'receive.advertisePushOptions', 'true');
  const received = path.join(root, 'received-options');
  const hook = path.join(project, 'hooks', 'post-receive');
  writeFileSync(
    hook,
    [
      '#!/bin/sh',
      `: > '${received}'`,
      'i=0',
      'while [ "$i" -lt "${GIT_PUSH_OPTION_COUNT:-0}" ]; do',
      String.raw`  eval "printf '%s\n' \"\$GIT_PUSH_OPTION_$i\"" >> '${received}'`,
      '  i=$((i + 1))',
      'done',
      'echo "View merge request: https://example.invalid/mr/1" >&2',
      '',
    ].join('\n'),
  );
  chmodSync(hook, 0o755);
  const wrapper = path.join(installed.library, '..', 'serve-wrapper');
  const serve = path.join(installed.library, 'src', 'entry', 'gateway', 'serve.ts');
  writeFileSync(
    wrapper,
    `#!/bin/sh\nexec env -i '${process.execPath}' '${serve}' receive ${HOST}/${projectPath}\n`,
  );
  chmodSync(wrapper, 0o755);
  return { ...installed, wrapper, project, received };
}

function push(
  world: World,
  args: readonly string[],
): Promise<{ status: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      GIT,
      [
        'push',
        `--receive-pack=${world.wrapper}`,
        ...args.slice(0, -1),
        world.project,
        ...args.slice(-1),
      ],
      { cwd: world.fixture.repository, env: world.fixture.env },
    );
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (status) => {
      resolve({ status, stderr });
    });
  });
}

/** 没有这个 ref 返回空串 */
function projectRef(world: World, ref: string): string {
  return world.fixture.git(
    '--git-dir',
    world.project,
    'for-each-ref',
    '--format=%(objectname)',
    ref,
  );
}

function lastLog(world: World): Record<string, unknown> {
  const lines = readFileSync(world.log, 'utf8').trim().split('\n');
  const parsed: unknown = JSON.parse(lines.at(-1) ?? '{}');
  assert.ok(typeof parsed === 'object' && parsed !== null);
  return parsed as Record<string, unknown>;
}

void test('push options 原样转给 GitLab，上游回的 MR 链接传回推送者；提交身份不校验', async () => {
  const world = install('ops/Deploy');
  world.fixture.write('b.txt', 'clean\n');
  const head = world.fixture.commit('add b', 'someone@example.com');
  const result = await push(world, [
    '-o',
    'merge_request.create',
    '-o',
    'merge_request.title=Bump image',
    'main:feature',
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(projectRef(world, 'refs/heads/feature'), head);
  assert.equal(
    readFileSync(world.received, 'utf8'),
    'merge_request.create\nmerge_request.title=Bump image\n',
  );
  assert.match(result.stderr, /View merge request: https:\/\/example\.invalid\/mr\/1/);
  assert.ok(api.gitlabTokens.includes(TOKEN));
  const record = lastLog(world);
  assert.equal(record.verdict, 'allow');
  assert.equal(record.repo, `${HOST}/ops/Deploy`);
  assert.equal(record.vis, 'private');
});

void test('自动合并的 push option 默认拒推，allow_auto_merge 命中才放行', async () => {
  const refused = install('ops/Deploy');
  refused.fixture.write('b.txt', 'clean\n');
  refused.fixture.commit('add b');
  const option = 'merge_request.merge_when_pipeline_succeeds';
  const denied = await push(refused, ['-o', 'merge_request.create', '-o', option, 'main:feature']);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /allow_auto_merge/);
  assert.equal(projectRef(refused, 'refs/heads/feature'), '');
  assert.equal(lastLog(refused).stage, 'rules');

  const allowed = install('ops/Deploy', { allowAutoMerge: `${HOST}/ops/**\n` });
  allowed.fixture.write('b.txt', 'clean\n');
  allowed.fixture.commit('add b');
  const result = await push(allowed, ['-o', option, 'main:feature']);
  assert.equal(result.status, 0, result.stderr);
});

void test('deny_tags 项目拒推 tag，分支照常；不在 deny_tags 的项目可推 tag', async () => {
  const deploy = install('ops/Deploy');
  deploy.fixture.git('tag', 'v1');
  const denied = await push(deploy, ['refs/tags/v1']);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /deny_tags/);
  assert.equal(projectRef(deploy, 'refs/tags/v1'), '');

  const app = install('team/app');
  app.fixture.git('tag', 'v1');
  const result = await push(app, ['refs/tags/v1']);
  assert.equal(result.status, 0, result.stderr);
  assert.notEqual(projectRef(app, 'refs/tags/v1'), '');
});

void test('关键字只在公开项目上拦，私有项目只查密钥格式', async () => {
  const app = install('team/app');
  app.fixture.write('b.txt', 'launch ProjectX\n');
  app.fixture.commit('add b');
  const blocked = await push(app, ['main']);
  assert.notEqual(blocked.status, 0);
  assert.equal(lastLog(app).stage, 'scan');
  assert.equal(lastLog(app).vis, 'public');

  const deploy = install('ops/Deploy');
  deploy.fixture.write('b.txt', 'launch ProjectX\n');
  deploy.fixture.commit('add b');
  const result = await push(deploy, ['main']);
  assert.equal(result.status, 0, result.stderr);
});
