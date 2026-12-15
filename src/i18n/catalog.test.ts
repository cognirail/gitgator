import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LANGUAGES, type ConfigIssue } from '../domain/config.ts';
import type { RefuseReason } from '../domain/routing.ts';

import { selectCatalog } from './catalog.ts';

const ISSUES: readonly ConfigIssue[] = [
  { code: 'malformedLine', line: 1, text: 't' },
  { code: 'unknownKey', line: 2, key: 'k' },
  { code: 'invalidValue', line: 3, key: 'lang', value: 'v' },
  { code: 'missingRequired', keys: ['login', 'identity'] },
  { code: 'loginNotOwner', login: 'l' },
  { code: 'passHostMatchesGithub', pattern: '*.com' },
  { code: 'canaryOwnerNotListed', canary: 'o/c' },
  { code: 'duplicateCanaryOwner', owner: 'o' },
  { code: 'gitlabHostUnknown', key: 'deny_tags', pattern: 'h/p' },
];

const REASONS: readonly RefuseReason[] = [
  { code: 'unparseable', url: 'u' },
  { code: 'invalidGithubPath', url: 'u' },
  { code: 'invalidGitlabPath', url: 'u' },
  { code: 'siblingRemoteRefused', host: 'h', remote: 'ssh://h/x.git' },
  { code: 'ownerNotAllowed', owner: 'o' },
  { code: 'sshCommandUnsafe', source: 's', host: 'h' },
  { code: 'sshCommandNotSsh', source: 's', host: 'h' },
  { code: 'sshUnresolved', host: 'h' },
  { code: 'sshAliasToGithub', host: 'h', destination: 'github.com' },
  { code: 'sshAliasToGitlab', host: 'h', destination: 'code.example.com' },
  { code: 'hostNotAllowed', host: 'h' },
];

void test('every catalog renders every issue and refusal with its fields filled in', () => {
  for (const language of LANGUAGES) {
    const catalog = selectCatalog(language);
    const messages = [
      ...ISSUES.map((issue) => catalog.configIssue(issue)),
      ...REASONS.map((reason) => catalog.refuseReason(reason)),
    ];
    for (const message of messages) {
      assert.ok(message !== '' && !message.includes('undefined'), `${language}: ${message}`);
    }
    assert.equal(new Set(messages).size, messages.length, language);
  }
});
