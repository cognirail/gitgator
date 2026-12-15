import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkGitlabPush,
  parseGitlabProject,
  parseGitlabTarget,
  parseProjectPattern,
  type GitlabProject,
  type GitlabRules,
  type ProjectPattern,
} from './gitlab.ts';

function patterns(...texts: string[]): readonly ProjectPattern[] {
  return texts.map((text) => {
    const pattern = parseProjectPattern(text);
    assert.ok(pattern !== undefined, text);
    return pattern;
  });
}

function project(rawPath: string): GitlabProject {
  const parsed = parseGitlabProject('code.example.com', rawPath);
  assert.ok(parsed !== undefined, rawPath);
  return parsed;
}

const DEPLOY = project('ops/Deploy-App.git');
const CODE = project('team/app');

const RULES: GitlabRules = {
  denyTags: patterns('code.example.com/ops/*'),
  allowAutoMerge: patterns('code.example.com/team/**'),
};

void test('parseGitlabProject keeps nested groups and the display case, strips one .git', () => {
  assert.deepEqual(parseGitlabProject('code.example.com', '/a/b/C.git/'), {
    host: 'code.example.com',
    path: 'a/b/C',
    slug: 'a/b/c',
  });
  assert.equal(parseGitlabProject('code.example.com', 'a/b.git.git')?.path, 'a/b.git');
});

void test('parseGitlabProject refuses single segments, traversal and GitHub', () => {
  for (const path of ['solo', 'a/../b', 'a/.hidden', 'a//b', 'a/b c', '']) {
    assert.equal(parseGitlabProject('code.example.com', path), undefined, path);
  }
  assert.equal(parseGitlabProject('github.com', 'a/b'), undefined);
});

void test('parseGitlabTarget only accepts configured hosts', () => {
  assert.equal(parseGitlabTarget('code.example.com/a/b', ['code.example.com'])?.slug, 'a/b');
  assert.equal(parseGitlabTarget('other.example.com/a/b', ['code.example.com']), undefined);
  assert.equal(parseGitlabTarget('github.com/a/b', ['code.example.com']), undefined);
});

void test('parseProjectPattern needs an exact GitLab host and a non-empty glob', () => {
  assert.ok(parseProjectPattern('Code.Example.com/Ops/*') !== undefined);
  for (const text of [
    'code.example.com',
    'code.example.com/',
    '*.example.com/a',
    'code.example.com/ops/deploy.git',
    'code.example.com/ops/',
    'github.com/a/b',
  ]) {
    assert.equal(parseProjectPattern(text), undefined, text);
  }
});

void test('checkGitlabPush refuses tag refs only on deny_tags projects', () => {
  assert.deepEqual(checkGitlabPush(DEPLOY, ['refs/tags/v1'], [], RULES), {
    code: 'tagRefused',
    project: 'code.example.com/ops/Deploy-App',
    ref: 'refs/tags/v1',
  });
  assert.equal(checkGitlabPush(DEPLOY, ['refs/heads/main'], [], RULES), undefined);
  assert.equal(checkGitlabPush(CODE, ['refs/tags/v1'], [], RULES), undefined);
});

void test('checkGitlabPush refuses both auto-merge options unless allow_auto_merge matches', () => {
  for (const option of [
    'merge_request.merge_when_pipeline_succeeds',
    'merge_request.auto_merge',
    ' Merge_Request.Auto_Merge = true',
  ]) {
    assert.equal(
      checkGitlabPush(DEPLOY, ['refs/heads/x'], ['merge_request.create', option], RULES)?.code,
      'autoMergeRefused',
      option,
    );
    assert.equal(checkGitlabPush(CODE, ['refs/heads/x'], [option], RULES), undefined, option);
  }
  const options = ['merge_request.create', 'merge_request.target=main', 'merge_request.draft'];
  assert.equal(checkGitlabPush(DEPLOY, ['refs/heads/x'], options, RULES), undefined);
});
