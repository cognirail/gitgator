import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import type {
  ActivateIssue,
  AdminSource,
  CliFailure,
  CliIssue,
  EntryIssue,
  InstallMessage,
  ProbeIssue,
  ReadTokenIssue,
  RotateIssue,
  StepFiveIssue,
  StepFourIssue,
  StepSevenIssue,
  StepSixIssue,
  UpdateIssue,
} from '../domain/admin-issue.ts';
import type { AdminLine } from '../domain/admin-protocol.ts';
import {
  PLAIN_CHECK_KEYS,
  type CheckSubject,
  type DetailedCheckSubject,
} from '../domain/check-record.ts';
import { LANGUAGES } from '../domain/config.ts';
import type { DoctorCheckId, DoctorFix } from '../domain/doctor-check.ts';
import type { GhReadIssue } from '../domain/gh-read.ts';
import type { UninstallReportRow } from '../domain/uninstall-plan.ts';

import {
  selectAdminCatalog,
  type AdminCatalog,
  type CliMessage,
  type FailedReadGate,
} from './admin-catalog.ts';

// 每个联合类型一张样例表，键 = code：漏一个 code 或多一个都编译不过
type Samples<T extends { readonly code: string }> = {
  readonly [K in T['code']]: Extract<T, { code: K }>;
};

type KeySamples<T extends { readonly key: string }> = {
  readonly [K in T['key']]: Extract<T, { key: K }>;
};

const STEP_FOUR = {
  badInvoker: { code: 'badInvoker', user: 'root' },
  entryMissing: { code: 'entryMissing', entry: '/usr/local/libexec/gitgator' },
  foreignAccount: { code: 'foreignAccount' },
  homeExists: { code: 'homeExists', home: '/var/gitgator' },
  noFreeUniqueId: { code: 'noFreeUniqueId' },
  attributeMismatch: { code: 'attributeMismatch', key: 'UniqueID' },
  homeUnexpected: { code: 'homeUnexpected', home: '/var/gitgator' },
  foreignSudoers: { code: 'foreignSudoers', file: '/etc/sudoers.d/gitgator' },
  sudoersInvalid: { code: 'sudoersInvalid', detail: 'syntax error' },
  credentialHelperFailed: { code: 'credentialHelperFailed', detail: 'exit 1' },
} as const satisfies Samples<StepFourIssue>;

const CANARY = 'halo/gitgator-canary';

const STEP_FIVE = {
  tokenFormat: { code: 'tokenFormat' },
  tokenRejected: {
    code: 'tokenRejected',
    verdict: { ok: false, reason: 'scopes', scopes: 'repo' },
  },
  canaryNotPrivate: { code: 'canaryNotPrivate', canary: CANARY },
  canaryLookupFailed: { code: 'canaryLookupFailed', canary: CANARY, status: 'network' },
  canaryCreateFailed: { code: 'canaryCreateFailed', canary: CANARY, status: 422 },
  canaryNamesExhausted: { code: 'canaryNamesExhausted', owner: 'halo' },
  gateSecretPassed: { code: 'gateSecretPassed', canary: CANARY },
  gateSecretNotScanned: { code: 'gateSecretNotScanned', canary: CANARY, output: 'remote: denied' },
  gateWorkflowFailed: { code: 'gateWorkflowFailed', canary: CANARY, output: 'refusing workflow' },
  stageFourMissing: { code: 'stageFourMissing' },
  configUnreadable: { code: 'configUnreadable', file: '~/.config/gitgator/config' },
  configInvalid: { code: 'configInvalid', file: '~/.config/gitgator/config' },
  homeUnexpected: { code: 'homeUnexpected', home: '/var/gitgator' },
  tokenRequired: { code: 'tokenRequired' },
  headerUnreadable: { code: 'headerUnreadable' },
  configWriteFailed: { code: 'configWriteFailed', file: '~/.config/gitgator/config' },
  canaryPushFailed: { code: 'canaryPushFailed', canary: CANARY, output: 'rejected' },
} as const satisfies Samples<StepFiveIssue>;

const STEP_SIX = {
  stageFiveMissing: { code: 'stageFiveMissing' },
  probeAllowMissing: { code: 'probeAllowMissing', marker: '/var/gitgator/probe-allow' },
  readRouteOff: { code: 'readRouteOff' },
  canaryMissing: { code: 'canaryMissing', owner: 'halo' },
  canaryPushFailed: { code: 'canaryPushFailed', canary: CANARY, detail: 'rejected' },
} as const satisfies Samples<StepSixIssue>;

const STEP_SEVEN = {
  stageSixMissing: { code: 'stageSixMissing' },
  probeDenyMissing: { code: 'probeDenyMissing' },
  configUnreadable: { code: 'configUnreadable' },
  loginCanaryMissing: { code: 'loginCanaryMissing' },
  foreignHelperLink: { code: 'foreignHelperLink', path: '/usr/local/bin/git-credential-gitgator' },
  backupFailed: { code: 'backupFailed', detail: 'EACCES' },
  routeNotOn: { code: 'routeNotOn' },
  gateFailed: { code: 'gateFailed', step: 'scanMarkMissing', detail: 'remote: denied' },
} as const satisfies Samples<StepSevenIssue>;

const ROTATE = {
  tokenFormat: { code: 'tokenFormat' },
  tokenRejected: { code: 'tokenRejected', verdict: { ok: false, reason: 'status', status: 401 } },
  configUnreadable: { code: 'configUnreadable', file: '~/.config/gitgator/config' },
  configInvalid: { code: 'configInvalid', file: '~/.config/gitgator/config' },
  noCanaryState: { code: 'noCanaryState' },
  homeUnexpected: { code: 'homeUnexpected', home: '/var/gitgator' },
  canaryNotOwnPrivate: { code: 'canaryNotOwnPrivate', canary: CANARY },
  directPushFailed: { code: 'directPushFailed', canary: CANARY, output: 'rejected' },
  switchFailed: { code: 'switchFailed', step: 'credentials' },
} as const satisfies Samples<RotateIssue>;

const READ_TOKEN = {
  stageFiveMissing: { code: 'stageFiveMissing' },
  readRouteFailed: { code: 'readRouteFailed' },
  tokenNotGiven: { code: 'tokenNotGiven', owner: 'halo' },
  badTokenFormat: { code: 'badTokenFormat', owner: 'halo' },
  readGateFailed: {
    code: 'readGateFailed',
    owner: 'halo',
    verdict: { ok: false, reason: 'expired' },
  },
  keychainWriteFailed: { code: 'keychainWriteFailed', owner: 'halo' },
  keychainMismatch: { code: 'keychainMismatch', owner: 'halo' },
} as const satisfies Samples<ReadTokenIssue>;

const PROBE = {
  canaryMissing: { code: 'canaryMissing', owner: 'halo' },
  probeFailed: {
    code: 'probeFailed',
    results: [
      { owner: 'halo', channel: 'ssh', outcome: 'ok' },
      { owner: 'halo', channel: 'api', outcome: 'ratelimit' },
    ],
  },
  readGateFailed: {
    code: 'readGateFailed',
    owner: 'halo',
    verdict: { ok: false, reason: 'gitWritable' },
  },
  canaryPushFailed: { code: 'canaryPushFailed', canary: CANARY, detail: 'rejected' },
} as const satisfies Samples<ProbeIssue>;

const UPDATE = {
  keywordsEmpty: { code: 'keywordsEmpty' },
  keywordWordEmpty: { code: 'keywordWordEmpty', line: 3 },
  badRevision: { code: 'badRevision', revision: 'nope' },
  archiveFailed: { code: 'archiveFailed', detail: 'exit 128' },
  configMissing: { code: 'configMissing', path: '~/.config/gitgator/config' },
  configInvalid: { code: 'configInvalid', issues: [{ code: 'unknownKey', line: 2, key: 'k' }] },
  policyFileMissing: { code: 'policyFileMissing', path: '~/.config/gitgator/keywords' },
  nodeChecksum: { code: 'nodeChecksum', url: 'https://nodejs.org/dist/node.tar.gz' },
  packageInfoInvalid: { code: 'packageInfoInvalid', path: '/opt/npm/gitgator/release.json' },
  packageNotPublished: { code: 'packageNotPublished', version: '1.2.3' },
  packageRegistry: { code: 'packageRegistry', detail: 'HTTP 503' },
  packageIntegrity: { code: 'packageIntegrity', version: '1.2.3' },
} as const satisfies Samples<UpdateIssue>;

const ACTIVATE = {
  rulesOnlyCodeChanged: {
    code: 'rulesOnlyCodeChanged',
    paths: ['src/app/serve.ts', 'package.json'],
  },
  rulesOnlyNothingInstalled: {
    code: 'rulesOnlyNothingInstalled',
    entry: '/usr/local/libexec/gitgator',
  },
  badCommit: { code: 'badCommit', commit: 'abc' },
  badHash: { code: 'badHash', hash: 'xyz' },
  stagingNotAbsolute: { code: 'stagingNotAbsolute', staging: 'stage' },
  stagingUnreadable: { code: 'stagingUnreadable', staging: '/Users/halo/stage' },
  stagingIrregular: { code: 'stagingIrregular', path: '/Users/halo/stage/link' },
  hashMismatch: { code: 'hashMismatch', expected: '0123456789abcdef', actual: 'fedcba9876543210' },
  nodeChecksum: { code: 'nodeChecksum' },
  nodeExtractFailed: { code: 'nodeExtractFailed', detail: 'tar exit 2' },
  candidateRejected: { code: 'candidateRejected', lines: ['bin/serve: not owned by root'] },
  entryIsFile: { code: 'entryIsFile', entry: '/usr/local/libexec/gitgator' },
} as const satisfies Samples<ActivateIssue>;

const CLI = {
  rootEntryBroken: { code: 'rootEntryBroken', entry: '/usr/local/libexec/gitgator' },
  rootEntryNotInstalled: { code: 'rootEntryNotInstalled', entry: '/usr/local/libexec/gitgator' },
  rootAuthFailed: { code: 'rootAuthFailed' },
  adminProtocol: { code: 'adminProtocol', detail: 'not JSON' },
  promptUnavailable: { code: 'promptUnavailable', prompt: 'Continue?' },
} as const satisfies Samples<CliFailure>;

const READ_GATE = {
  noCanary: { ok: false, reason: 'noCanary' },
  noToken: { ok: false, reason: 'noToken' },
  notFineGrained: { ok: false, reason: 'notFineGrained' },
  readFailed: { ok: false, reason: 'readFailed', status: 404 },
  notPrivate: { ok: false, reason: 'notPrivate' },
  expiryBad: { ok: false, reason: 'expiryBad' },
  expired: { ok: false, reason: 'expired' },
  apiWritable: { ok: false, reason: 'apiWritable', status: 200 },
  gitWritable: { ok: false, reason: 'gitWritable' },
  gitUnexpected: { ok: false, reason: 'gitUnexpected' },
} as const satisfies {
  readonly [K in FailedReadGate['reason']]: Extract<FailedReadGate, { reason: K }>;
};

const DOCTOR = {
  gatewayCheck: { output: 'chain broken' },
  legacyInstall: { entry: '/usr/local/libexec/gitgator' },
  legacySnapshots: { path: '~/.local/state/gitgator' },
  pushRoute: {},
  helperLink: {
    link: '/usr/local/bin/git-credential-gitgator',
    entry: '/usr/local/libexec/gitgator',
    state: 'missing',
  },
  readRoute: {},
  readGate: { owner: 'halo', error: 'expired' },
  readTokenExpiring: { owner: 'halo', date: '2027-01-01' },
  probeDeny: { output: 'ssh push ok' },
  remoteRoute: {
    repository: '~/code/app',
    remote: 'origin',
    url: 'git@github.com:halo/app.git',
    route: 'direct',
  },
  scanRoot: { path: '~/code' },
  gatewayUnlogged: { log: '/var/gitgator/log' },
  identity: { repository: '~/code/app', got: 'a <a@x>', want: 'b <b@x>' },
} as const satisfies Record<DoctorCheckId, Readonly<Record<string, string>>>;

const FIXES = { install7: true, install5: true, readToken: true } as const satisfies Record<
  DoctorFix,
  true
>;

// read-route-uninstall / uninstall 里经变量传进 decision 的原因（源码扫描抓不到字面量），其余由下面的扫描补全
const INDIRECT_REASONS = [
  'none',
  'revoked',
  'foreign',
  'absent',
  'originallyAbsent',
  'snapshotUnreadable',
  'userChanged',
];
const DECIDE_SOURCES = ['../app/uninstall.ts', '../app/read-route-uninstall.ts'];
const BUG_HINTS = ['请报 bug', 'please report a bug'];
// decision('<动作>', <对象>, '<原因>') 里第三个实参是字面量的那些
const DECISION_LITERAL =
  /decision\('(?:skip|keep|delete|restore|fail)', (?:[\w.]+|'[\w ]+'), '([A-Za-z]+)'\)/gu;

function skipRow(reason: string): UninstallReportRow {
  return { id: 'x', action: 'skip', target: 't', reason };
}

function hasBugHint(text: string): boolean {
  return BUG_HINTS.some((hint) => text.includes(hint));
}

/** 这个原因走了兜底（文案表里没有它） */
function isUnlisted(catalog: AdminCatalog, reason: string): boolean {
  return hasBugHint(catalog.uninstallRow(skipRow(reason)));
}

function render(catalog: AdminCatalog): string[] {
  return [
    ...Object.values(STEP_FOUR).map((each) => catalog.stepFourIssue(each)),
    ...Object.values(STEP_FIVE).map((each) => catalog.stepFiveIssue(each)),
    ...Object.values(STEP_SIX).map((each) => catalog.stepSixIssue(each)),
    ...Object.values(STEP_SEVEN).map((each) => catalog.stepSevenIssue(each)),
    ...Object.values(ROTATE).map((each) => catalog.rotateIssue(each)),
    ...Object.values(READ_TOKEN).map((each) => catalog.readTokenIssue(each)),
    ...Object.values(PROBE).map((each) => catalog.probeIssue(each)),
    ...Object.values(UPDATE).map((each) => catalog.updateIssue(each)),
    ...Object.values(ACTIVATE).map((each) => catalog.activateIssue(each)),
    ...Object.values(CLI).map((each) => catalog.cliFailure(each)),
    ...Object.values(READ_GATE).map((each) => catalog.readGate('halo', each)),
    ...Object.entries(DOCTOR).map(([id, detail]) =>
      catalog.doctorFinding({ id: id as DoctorCheckId, severity: 'fail', detail }),
    ),
    catalog.doctorFinding({
      id: 'helperLink',
      severity: 'fail',
      detail: { ...DOCTOR.helperLink, state: 'foreign' },
    }),
    ...Object.keys(FIXES).map((fix) => catalog.doctorFix(fix as DoctorFix)),
  ];
}

async function decideReasons(): Promise<string[]> {
  const found = new Set(INDIRECT_REASONS);
  for (const source of DECIDE_SOURCES) {
    const text = await readFile(new URL(source, import.meta.url), 'utf8');
    const matches = text.matchAll(DECISION_LITERAL);
    for (const match of matches) {
      found.add(match[1] ?? '');
    }
  }
  return [...found];
}

void test('every admin code renders a non-empty message in both languages', () => {
  for (const language of LANGUAGES) {
    const messages = render(selectAdminCatalog(language));
    for (const message of messages) {
      assert.ok(message.length > 0, `${language}: empty message`);
      assert.ok(!message.includes('undefined'), `${language}: ${message}`);
      assert.ok(!message.includes('[object'), `${language}: ${message}`);
    }
  }
});

void test('values reach the text: paths, statuses and probe lines', () => {
  const zh = selectAdminCatalog('zh');
  assert.match(
    zh.activateIssue(ACTIVATE.rulesOnlyCodeChanged),
    /src\/app\/serve\.ts.*package\.json/u,
  );
  assert.match(zh.stepFiveIssue(STEP_FIVE.canaryLookupFailed), /网络不通/u);
  assert.match(
    selectAdminCatalog('en').probeIssue(PROBE.probeFailed),
    /halo SSH: can write\n {2}halo API: API rate limited/u,
  );
});

void test('every uninstall reason the decide functions emit has its own message', async () => {
  const reasons = await decideReasons();
  for (const language of LANGUAGES) {
    const catalog = selectAdminCatalog(language);
    const missing = reasons.filter((reason) => isUnlisted(catalog, reason));
    assert.deepEqual(missing, [], `${language}: reasons without a message`);
    for (const reason of ['own:2', 'original:3']) {
      assert.ok(!isUnlisted(catalog, reason), reason);
    }
    assert.match(catalog.uninstallRow(skipRow('brandNewReason')), /bug/u);
    const failed = catalog.uninstallRow({
      id: 'x',
      action: 'fail',
      target: 't',
      reason: 'EACCES: denied',
    });
    assert.ok(failed.includes('EACCES: denied') && !failed.includes('bug'));
  }
});

const ENTRY = {
  notRoot: { code: 'notRoot' },
  noSuchAccount: { code: 'noSuchAccount', invoker: 'ghost' },
  notOwnName: { code: 'notOwnName', invoker: 'ghost' },
} as const satisfies Samples<EntryIssue>;

const CLI_ISSUES = {
  notSourceCheckout: {
    code: 'notSourceCheckout',
    launcher: '/usr/local/libexec/gitgator/current',
    config: '~/.config/gitgator/config',
    source: '/Users/halo/gg',
  },
  revisionNotSupported: { code: 'revisionNotSupported', revision: 'v1' },
  dryRunNeedsInit: {
    code: 'dryRunNeedsInit',
    missing: 'keywords',
    file: '~/.config/gitgator/keywords',
  },
  installedCommitMissing: { code: 'installedCommitMissing' },
  repositoryUnknown: { code: 'repositoryUnknown', value: 'remote.origin.url' },
  visibilityFailed: { code: 'visibilityFailed', slug: 'halo/app', detail: 'sudo: denied' },
  writeTokenNotGiven: { code: 'writeTokenNotGiven' },
  configMissing: { code: 'configMissing', path: '~/.config/gitgator/config' },
  configInvalid: { code: 'configInvalid', issues: [{ code: 'unknownKey', line: 2, key: 'k' }] },
  allowRepositoryInvalid: { code: 'allowRepositoryInvalid', value: 'gitlab.com/x/y' },
  allowPathInvalid: { code: 'allowPathInvalid', value: 'a b' },
  allowRuleInvalid: { code: 'allowRuleInvalid', value: 'word' },
  noteInvalid: { code: 'noteInvalid' },
  keywordInvalid: { code: 'keywordInvalid', value: '#acme' },
  passHostInvalid: { code: 'passHostInvalid', value: 'a/b' },
  passHostMatchesGithub: { code: 'passHostMatchesGithub', value: '*.github.com' },
} as const satisfies Samples<CliIssue>;

const INSTALL_MESSAGES = {
  'init.lang': { key: 'init.lang' },
  'init.login': { key: 'init.login' },
  'init.loginInvalid': { key: 'init.loginInvalid', value: 'bad name' },
  'init.owners': { key: 'init.owners' },
  'init.ownersInvalid': { key: 'init.ownersInvalid', value: 'a,b' },
  'init.ownersMissingLogin': { key: 'init.ownersMissingLogin', login: 'halo' },
  'init.identity': { key: 'init.identity' },
  'init.configWritten': { key: 'init.configWritten', file: '~/.config/gitgator/config' },
  'init.configInvalid': {
    key: 'init.configInvalid',
    issues: [{ code: 'unknownKey', line: 2, key: 'k' }],
  },
  'init.scanError': { key: 'init.scanError', detail: '~/code/app: EACCES' },
  'init.keywordsEdit': { key: 'init.keywordsEdit', file: '~/.config/gitgator/keywords' },
  'init.keywordsInvalid': {
    key: 'init.keywordsInvalid',
    issue: { code: 'keywordWordEmpty', line: 4 },
  },
  'init.keywordsStillExample': { key: 'init.keywordsStillExample' },
  'init.passHosts': { key: 'init.passHosts' },
  'init.passHostsChosen': { key: 'init.passHostsChosen', hosts: ['gitlab.acme.dev'] },
  'init.passHostsRefused': {
    key: 'init.passHostsRefused',
    repository: '~/code/app',
    host: 'git.acme.dev',
  },
  'init.passHostsConfirm': { key: 'init.passHostsConfirm' },
  'init.passHostsExtra': { key: 'init.passHostsExtra' },
  'init.passHostInvalid': { key: 'init.passHostInvalid', pattern: 'a/b', issue: 'malformed' },
  'flow.stepStart': { key: 'flow.stepStart', index: 1, total: 4, step: 4 },
  'flow.stepDone': { key: 'flow.stepDone', index: 1, total: 4, step: 4 },
  'flow.stepSkipped': { key: 'flow.stepSkipped', index: 2, total: 4, step: 5 },
  'flow.confirm': { key: 'flow.confirm', step: 6 },
  'flow.cancelled': { key: 'flow.cancelled', step: 6 },
  'flow.writeToken': { key: 'flow.writeToken' },
  'flow.tokenNotGiven': { key: 'flow.tokenNotGiven' },
  'flow.revoked': { key: 'flow.revoked' },
  'flow.retryProbeDeny': { key: 'flow.retryProbeDeny' },
  'dryRun.planned': { key: 'dryRun.planned', words: ['mkdir', '-p', '/var/log/gitgator'] },
  'dryRun.undecidable': {
    key: 'dryRun.undecidable',
    words: ['gitgator', 'probe', 'deny'],
    detail: 'fake secret pushed',
  },
  'dryRun.unseen': {
    key: 'dryRun.unseen',
    words: ['install-step-five.ts', 'halo'],
    detail: 'gate push refused',
  },
  'plan.4': {
    key: 'plan.4',
    account: 'gitgator',
    sudoers: '/etc/sudoers.d/gitgator',
    logDirectory: '/var/log/gitgator',
  },
  'plan.5': { key: 'plan.5', home: '/var/gitgator' },
  'plan.6': { key: 'plan.6', gitconfig: '/Users/halo/.gitconfig' },
  'plan.7': {
    key: 'plan.7',
    gitconfig: '/Users/halo/.gitconfig',
    links: ['/usr/local/bin/git-remote-gitgator', '/usr/local/bin/gitgator'],
  },
  'desktop.waitEnter': { key: 'desktop.waitEnter' },
} as const satisfies KeySamples<InstallMessage>;

const CLI_MESSAGES = {
  unknownCommand: { key: 'unknownCommand', name: 'frobnicate' },
  exporting: { key: 'exporting', revision: 'HEAD' },
  exportingPackage: { key: 'exportingPackage' },
  exportingInstalled: { key: 'exportingInstalled' },
  installedCodeKept: { key: 'installedCodeKept' },
  confirmActivate: { key: 'confirmActivate' },
  notActivated: { key: 'notActivated' },
  rootTip: { key: 'rootTip', action: 'install-step-five' },
  rootRunning: { key: 'rootRunning', action: 'install-step-five' },
  rootDone: { key: 'rootDone', action: 'install-step-five' },
  alreadyActive: { key: 'alreadyActive', entry: 'kw:acme' },
  saved: { key: 'saved', file: '~/.config/gitgator/keywords', entry: 'kw:acme' },
  inactiveEntries: { key: 'inactiveEntries' },
  askWriteToken: { key: 'askWriteToken' },
  askWriteTokenOrKeep: { key: 'askWriteTokenOrKeep' },
  askReadToken: { key: 'askReadToken', owner: 'halo' },
  revokeWriteTokenFirst: { key: 'revokeWriteTokenFirst' },
  confirmUninstall: { key: 'confirmUninstall' },
  notUninstalled: { key: 'notUninstalled' },
  logFiles: { key: 'logFiles', pushLog: '/var/log/gitgator/push.jsonl', routeLog: '~/route.jsonl' },
  doctorClean: { key: 'doctorClean', remoteCount: 7 },
  runAsYourself: { key: 'runAsYourself' },
  'status.stepDone': { key: 'status.stepDone', step: 4 },
  'status.stepMissing': { key: 'status.stepMissing', step: 6 },
  'status.releaseMissing': { key: 'status.releaseMissing' },
  'status.legacyInstall': { key: 'status.legacyInstall' },
  'status.release': { key: 'status.release', hash: 'b'.repeat(12), commit: undefined },
} as const satisfies KeySamples<CliMessage>;

const GH_READ = {
  'ghr.ownerValueMissing': { code: 'ghr.ownerValueMissing' },
  'ghr.apiWriteFlag': { code: 'ghr.apiWriteFlag', flag: '--method' },
  'ghr.notReadOnly': { code: 'ghr.notReadOnly', command: 'repo', subcommand: 'delete' },
  'ghr.noOrigin': { code: 'ghr.noOrigin' },
  'ghr.originNotGithub': { code: 'ghr.originNotGithub' },
  'ghr.configUnreadable': { code: 'ghr.configUnreadable', config: '~/.config/gitgator/config' },
  'ghr.ownerNotConfigured': {
    code: 'ghr.ownerNotConfigured',
    owner: 'Stranger',
    config: '~/.config/gitgator/config',
  },
  'ghr.tokenMissing': { code: 'ghr.tokenMissing', owner: 'Halo' },
  'ghr.ghMissing': { code: 'ghr.ghMissing' },
} as const satisfies Samples<GhReadIssue>;

// 每个来源成功时那一行（字段齐全）；键 = 来源，漏一个编译不过
const DONE = {
  install4: { kind: 'done', isAccountCreated: true, uniqueId: 401 },
  install5: {
    kind: 'done',
    isTokenRegistered: true,
    canaries: [CANARY],
    created: [CANARY],
    branchesLeft: ['gitgator-probe-1'],
  },
  install6: { kind: 'ready', isInternetPasswordFound: true },
  install7: { kind: 'done', isLinkCreated: true, isBackupTaken: true, leftBranches: ['probe-2'] },
  rotate: { kind: 'done', canary: CANARY, retiredHeader: 'header-1', isBranchLeft: true },
  activate: {
    kind: 'activated',
    release: '0123456789abcdef-x',
    removed: [],
    left: ['old-release'],
    isCommitRecorded: false,
  },
  uninstall: {
    kind: 'report',
    isDryRun: true,
    rows: [
      { id: 'h', action: 'delete', target: '/usr/local/bin/git-remote-gitgator', reason: 'own' },
    ],
  },
  probe: { kind: 'passed', results: [{ owner: 'halo', channel: 'ssh', outcome: 'no' }] },
  readToken: { kind: 'done', kept: ['acme'], issued: ['halo'] },
} as const satisfies Record<AdminSource, AdminLine>;

// 每个来源的拒因样例表（uninstall 只有入口共用的拒因）
const REFUSALS: Readonly<Record<AdminSource, readonly { readonly code: string }[]>> = {
  install4: Object.values(STEP_FOUR),
  install5: Object.values(STEP_FIVE),
  install6: Object.values(STEP_SIX),
  install7: Object.values(STEP_SEVEN),
  rotate: Object.values(ROTATE),
  activate: Object.values(ACTIVATE),
  uninstall: [],
  probe: Object.values(PROBE),
  readToken: Object.values(READ_TOKEN),
};

const SOURCES = Object.keys(DONE) as AdminSource[];

function assertReadable(language: string, message: string): void {
  assert.ok(message.length > 0, `${language}: empty message`);
  assert.ok(!message.includes('undefined'), `${language}: ${message}`);
  assert.ok(!message.includes('[object'), `${language}: ${message}`);
  assert.ok(!message.includes('{"'), `${language}: raw JSON in ${message}`);
}

void test('adminLine renders every refusal, entry refusal, usage, error and success of every source', () => {
  for (const language of LANGUAGES) {
    const catalog = selectAdminCatalog(language);
    for (const source of SOURCES) {
      const lines = [
        ...[...REFUSALS[source], ...Object.values(ENTRY)].map((issue) => ({
          kind: 'refused',
          issue,
        })),
        { kind: 'usage', usage: 'rotate.ts <user>' },
        { kind: 'error', message: 'EACCES: /var/gitgator' },
        DONE[source],
      ];
      for (const line of lines) {
        assertReadable(language, catalog.adminLine(source, line));
      }
    }
  }
});

void test('adminLine puts the field values into the text and picks the next step by source', () => {
  for (const language of LANGUAGES) {
    const catalog = selectAdminCatalog(language);
    assert.ok(
      catalog
        .adminLine('install4', { kind: 'refused', issue: ENTRY.noSuchAccount })
        .includes('ghost'),
    );
    assert.ok(
      catalog.adminLine('activate', { kind: 'error', message: 'EACCES: x' }).includes('EACCES: x'),
    );
    assert.ok(
      catalog
        .adminLine('rotate', { kind: 'usage', usage: 'rotate.ts <user>' })
        .includes('rotate.ts <user>'),
    );
    // 同一个 code（configUnreadable）在第 5 步与 rotate 下给不同的下一步
    const five = catalog.adminLine('install5', {
      kind: 'refused',
      issue: STEP_FIVE.configUnreadable,
    });
    const rotate = catalog.adminLine('rotate', { kind: 'refused', issue: ROTATE.configUnreadable });
    assert.match(five, /gitgator install 5/u);
    assert.match(rotate, /gitgator rotate/u);
    assert.match(catalog.adminLine('install4', DONE.install4), /401/u);
    assert.match(catalog.adminLine('install5', DONE.install5), /gitgator-probe-1/u);
    assert.match(catalog.adminLine('rotate', DONE.rotate), /header-1/u);
    assert.match(
      catalog.adminLine('activate', DONE.activate),
      /old-release[\s\S]*gitgator update/u,
    );
    assert.match(catalog.adminLine('uninstall', DONE.uninstall), /git-remote-gitgator/u);
    assert.match(catalog.adminLine('readToken', DONE.readToken), /acme[\s\S]*halo/u);
  }
});

void test('adminLine survives a skewed installed entry: unknown code and missing fields', () => {
  for (const language of LANGUAGES) {
    const catalog = selectAdminCatalog(language);
    const unknown = catalog.adminLine('install5', {
      kind: 'refused',
      issue: { code: 'fromTheFuture' },
    });
    assert.match(unknown, /fromTheFuture[\s\S]*gitgator update/u);
    for (const source of SOURCES) {
      const text = catalog.adminLine(source, { kind: DONE[source].kind });
      assert.ok(!text.includes('undefined') && !text.includes('[object'), `${language}: ${text}`);
    }
  }
});

void test('CLI issues, install prompts and CLI messages render with their values in both languages', () => {
  for (const language of LANGUAGES) {
    const catalog = selectAdminCatalog(language);
    for (const issue of Object.values(CLI_ISSUES)) {
      assertReadable(language, catalog.cliIssue(issue));
    }
    for (const message of Object.values(INSTALL_MESSAGES)) {
      assertReadable(language, catalog.installMessage(message));
    }
    for (const message of Object.values(CLI_MESSAGES)) {
      assertReadable(language, catalog.cliMessage(message));
    }
    for (const issue of Object.values(GH_READ)) {
      assertReadable(language, catalog.ghReadIssue(issue));
    }
    assert.ok(catalog.ghReadIssue(GH_READ['ghr.tokenMissing']).includes('gitgator read-token'));
    assert.ok(catalog.ghReadIssue(GH_READ['ghr.apiWriteFlag']).includes('--method'));
    assertReadable(language, catalog.usage('log [n]'));
    assert.ok(catalog.usage('log [n]').includes('gitgator log [n]'));
    assert.ok(catalog.cliIssue(CLI_ISSUES.visibilityFailed).includes('halo/app'));
    assert.ok(catalog.cliIssue(CLI_ISSUES.notSourceCheckout).includes('/Users/halo/gg'));
    assert.ok(catalog.cliIssue(CLI_ISSUES.dryRunNeedsInit).includes('keywords'));
    assert.ok(
      catalog.installMessage(INSTALL_MESSAGES['flow.cancelled']).includes('gitgator install 6'),
    );
    assert.ok(
      catalog.installMessage(INSTALL_MESSAGES['plan.7']).includes('/usr/local/bin/gitgator'),
    );
    assert.ok(
      catalog.installMessage(INSTALL_MESSAGES['plan.4']).includes('/etc/sudoers.d/gitgator'),
    );
    assert.ok(
      catalog.installMessage(INSTALL_MESSAGES['init.passHostsRefused']).includes('git.acme.dev'),
    );
    assert.ok(catalog.cliMessage(CLI_MESSAGES.doctorClean).includes('7'));
  }
});

/** 每个带字段的验证项一条：Record 的键穷尽 DetailedCheckSubject，漏一个类型检查就报 */
const DETAILED_SUBJECTS: {
  readonly [K in DetailedCheckSubject['key']]: Extract<DetailedCheckSubject, { key: K }>;
} = {
  previousStage: { key: 'previousStage', stage: 6 },
  stageMarker: { key: 'stageMarker', stage: 7 },
  canaryPush: { key: 'canaryPush', canary: 'halo/canary-x' },
  gateSecretBlocked: { key: 'gateSecretBlocked', canary: 'halo/canary-x' },
  invokerName: { key: 'invokerName', user: 'someone' },
  entryInstalled: { key: 'entryInstalled', entry: '/usr/local/libexec/gitgator' },
  gatewayHome: { key: 'gatewayHome', home: '/Users/gitgator' },
  sudoers: { key: 'sudoers', file: '/etc/sudoers.d/gitgator' },
  logDirectory: { key: 'logDirectory', path: '/var/log/gitgator' },
  userConfig: { key: 'userConfig', file: '/Users/x/.config/gitgator/config' },
  gateWorkflowPushed: { key: 'gateWorkflowPushed', canary: 'halo/canary-x' },
  probeMarker: { key: 'probeMarker', marker: '/Users/x/.gitgator-probe-deny' },
  gitconfigBackup: { key: 'gitconfigBackup', file: '/Users/x/.gitconfig' },
  gateClone: { key: 'gateClone', canary: 'halo/canary-x' },
  gatePush: { key: 'gatePush', canary: 'halo/canary-x' },
  readGate: { key: 'readGate', owner: 'acme-x' },
  localRepositories: { key: 'localRepositories', count: 41 },
  remoteRoutes: { key: 'remoteRoutes', count: 86 },
  scanRoot: { key: 'scanRoot', path: '/Users/x/code' },
  commitIdentity: { key: 'commitIdentity', count: 39 },
};

void test('逐项验证记录：每种语言每一项都有文案、字段写进去；耗时满 1 秒才带上', () => {
  const subjects: readonly CheckSubject[] = [
    ...PLAIN_CHECK_KEYS.map((key) => ({ key })),
    ...Object.values(DETAILED_SUBJECTS),
  ];
  for (const language of LANGUAGES) {
    const catalog = selectAdminCatalog(language);
    for (const subject of subjects) {
      const quick = catalog.checkRecord({ ...subject, status: 'ok', elapsedMs: 999 });
      assert.ok(quick.length > 0, `${language} ${subject.key}`);
      for (const [field, value] of Object.entries(subject)) {
        if (field !== 'key') {
          assert.ok(quick.includes(String(value)), `${language} ${subject.key} ${field}`);
        }
      }
      const slow = catalog.checkRecord({ ...subject, status: 'fail', elapsedMs: 12_345 });
      assert.ok(slow.startsWith(quick) && slow.includes('12.3'), `${language} ${subject.key}`);
    }
  }
});
