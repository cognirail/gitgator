// Admin-side English messages: each one = the reason + the next step (a copyable gitgator command).
// Wording ports the matching entries of the legacy bash implementation.
import type {
  ActivateIssue,
  AdminDone,
  CanaryIssue,
  CliFailure,
  CliIssue,
  EntryIssue,
  GateIssue,
  InstallMessage,
  InstallPosition,
  ProbeChannelResult,
  ProbeIssue,
  ReadTokenIssue,
  RotateIssue,
  StepFiveIssue,
  StepFourIssue,
  StepSevenIssue,
  StepSixIssue,
  TokenIssue,
  UpdateIssue,
} from '../domain/admin-issue.ts';
import {
  isPlainSubject,
  shownSeconds,
  type CheckRecord,
  type CheckSubject,
  type DetailedCheckSubject,
  type PlainCheckKey,
} from '../domain/check-record.ts';
import type { DoctorFinding, DoctorFix } from '../domain/doctor-check.ts';
import type { GhReadIssue } from '../domain/gh-read.ts';
import type { UninstallReportRow } from '../domain/uninstall-plan.ts';

import type { AdminTexts, CliMessage, FailedReadGate } from './admin-catalog.ts';
import { EN } from './en.ts';

const CONFIG_FILE = '~/.config/gitgator/config';
const GH_READ_COMMANDS =
  'api (GET only), search, repo view|list, issue list|view, pr list|view|diff|checks, release list|view';
const TOKENS_PAGE = 'https://github.com/settings/tokens';

function next(text: string, command: string): string {
  return `${text}. Next: ${command}`;
}

function status(value: number | 'network'): string {
  return value === 'network' ? 'network unreachable' : `HTTP ${String(value)}`;
}

function tokenIssue(issue: TokenIssue): string {
  if (issue.code === 'tokenFormat') {
    return next(
      'What you pasted is not a GitHub classic PAT',
      'issue a new one and rerun the same command',
    );
  }
  const { verdict } = issue;
  switch (verdict.reason) {
    case 'status': {
      return next(
        `This PAT failed to authenticate (GET /user ${status(verdict.status)})`,
        'rerun with a valid PAT',
      );
    }
    case 'scopes': {
      return next(
        `Its scopes are not exactly repo, workflow (got: ${verdict.scopes ?? 'none'})`,
        `reissue it at ${TOKENS_PAGE} with only those two checked`,
      );
    }
    case 'login': {
      return next(
        `This PAT belongs to ${verdict.login ?? 'an unknown account'}, not the login in config`,
        'issue it from the login account itself',
      );
    }
  }
}

function canaryIssue(issue: CanaryIssue): string {
  switch (issue.code) {
    case 'canaryNotPrivate': {
      return next(
        `Canary ${issue.canary} is public; a canary must be private`,
        `point ${CONFIG_FILE} at a private repo, or delete the canary line so install creates one`,
      );
    }
    case 'canaryLookupFailed': {
      return next(
        `Looking up canary ${issue.canary} failed (${status(issue.status)})`,
        'once the network is back, gitgator install 5',
      );
    }
    case 'canaryCreateFailed': {
      return next(
        `Creating private canary ${issue.canary} failed (${status(issue.status)})`,
        'make sure the PAT may create repos for this owner, then gitgator install 5',
      );
    }
    case 'canaryNamesExhausted': {
      return next(
        `Every gitgator-canary name under ${issue.owner} is taken`,
        `write a canary into ${CONFIG_FILE} by hand`,
      );
    }
  }
}

function gateIssue(issue: GateIssue): string {
  switch (issue.code) {
    case 'gateSecretPassed': {
      return next(
        `Secret gate: a fake secret pushed to ${issue.canary} through the gateway was accepted`,
        'the gateway scan is not working; run gitgator doctor',
      );
    }
    case 'gateSecretNotScanned': {
      return next(
        `Secret gate: the push to ${issue.canary} was rejected, but not by the gateway scanner: ${issue.output}`,
        'act on the output, then gitgator install 5',
      );
    }
    case 'gateWorkflowFailed': {
      return next(
        `Workflow gate: forwarding a workflow file to ${issue.canary} failed (PAT missing the workflow scope?): ${issue.output}`,
        'reissue a PAT with workflow, then gitgator rotate',
      );
    }
  }
}

function probeOutcome(result: ProbeChannelResult): string {
  const channel = result.channel.toUpperCase();
  switch (result.outcome) {
    case 'ok': {
      return `${result.owner} ${channel}: can write`;
    }
    case 'no': {
      return `${result.owner} ${channel}: denied`;
    }
    case 'info': {
      return `${result.owner} ${channel}: no credential to try`;
    }
    case 'other': {
      return `${result.owner} ${channel}: unrecognized result`;
    }
    case 'ratelimit': {
      return `${result.owner} ${channel}: API rate limited, undecided`;
    }
  }
}

function detailedSubject(subject: DetailedCheckSubject): string {
  switch (subject.key) {
    case 'previousStage': {
      return `step ${String(subject.stage)} is done`;
    }
    case 'stageMarker': {
      return `write the step ${String(subject.stage)} marker`;
    }
    case 'canaryPush': {
      return `push canary ${subject.canary} through the gateway`;
    }
    case 'gateSecretBlocked': {
      return `gate: a push with a secret is blocked by the gateway scanner (${subject.canary})`;
    }
    case 'invokerName': {
      return `user name ${subject.user} is safe for sudoers`;
    }
    case 'entryInstalled': {
      return `fixed entry is in place: ${subject.entry}`;
    }
    case 'gatewayHome': {
      return `gateway home has the right owner: ${subject.home}`;
    }
    case 'sudoers': {
      return `sudoers rule written and accepted by visudo: ${subject.file}`;
    }
    case 'logDirectory': {
      return `push log directory is ready: ${subject.path}`;
    }
    case 'userConfig': {
      return `config is readable and valid: ${subject.file}`;
    }
    case 'gateWorkflowPushed': {
      return `gate: a workflow file can be pushed (write token has workflow scope, ${subject.canary})`;
    }
    case 'probeMarker': {
      return `probe marker exists: ${subject.marker}`;
    }
    case 'gitconfigBackup': {
      return `back up gitconfig (first time only): ${subject.file}`;
    }
    case 'gateClone': {
      return `gate: fresh clone of canary ${subject.canary}`;
    }
    case 'gatePush': {
      return `gate: a plain push from the fresh clone goes through the gateway (${subject.canary})`;
    }
    case 'readGate': {
      return `read token can read the canary of ${subject.owner}`;
    }
    case 'localRepositories': {
      return `scan local repositories: found ${String(subject.count)}`;
    }
    case 'remoteRoutes': {
      return `every push destination goes through the gateway: checked ${String(subject.count)}`;
    }
    case 'scanRoot': {
      return `scan root exists: ${subject.path}`;
    }
    case 'commitIdentity': {
      return `commit identity equals the gateway identity in repositories with a GitHub remote: checked ${String(subject.count)}`;
    }
  }
}

const PLAIN_SUBJECTS: Readonly<Record<PlainCheckKey, string>> = {
  gatewayAccount: 'gateway account gitgator is ready',
  credentialHelper: 'git credential helper set for the gateway account',
  writeToken: 'write token is registered and usable',
  canaries: 'a canary repository is ready for every owner',
  readRoute: 'global read route is on',
  canaryPerOwner: 'every owner has a canary',
  ghLogout: 'log out of gh (best effort)',
  loginCanary: 'config has a canary owned by login',
  helperLinks: 'command links on PATH are ready',
  pushRoute: 'global pushInsteadOf has all four entries (read back)',
  gatewaySelfCheck: 'gateway self-check',
  installSteps: 'install steps 4–7 are all done',
  legacyInstall: 'fixed entry is not a legacy install',
  legacySnapshots: 'no repositories added by the legacy add',
  probeDeny: 'deny probe: direct writes to GitHub are refused',
  gatewayLog: 'pushes in the last 7 days all have gateway log entries',
};

function checkSubject(subject: CheckSubject): string {
  return isPlainSubject(subject) ? PLAIN_SUBJECTS[subject.key] : detailedSubject(subject);
}

function detail(finding: DoctorFinding, key: string): string {
  return finding.detail[key] ?? '';
}

function remoteRoute(finding: DoctorFinding): string {
  const repository = detail(finding, 'repository');
  const error = finding.detail.error;
  if (error !== undefined) {
    return next(
      `Listing local repos failed (not counted as an empty pass): ${repository} ${error}`.trim(),
      'fix it, then gitgator doctor',
    );
  }
  return next(
    `Bypasses gitGator: ${repository} (${detail(finding, 'remote')} → ${detail(finding, 'url')}, route ${detail(finding, 'route')})`,
    `make the push URL a plain url (no explicit pushurl), or add the host to pass_hosts in ${CONFIG_FILE}`,
  );
}

const UNINSTALL_REASONS: Readonly<Record<string, string>> = {
  absent: 'not present',
  own: "it is gitGator's",
  foreign: 'not created by gitGator, left alone',
  foreignAccount: 'an account with that name exists but gitGator did not create it, left alone',
  foreignEntries: 'contains things that are not gitGator’s, kept',
  unreadable: 'unreadable; confirming it needs root',
  notOwnHelper: 'the credential helper is not this tool, left alone',
  unchanged: 'already the pre-install value',
  userChanged:
    'you changed it after install, left alone (the pre-install value is in the snapshot)',
  snapshotUnreadable:
    'the snapshot entry for this key is unrecognized; not restored, snapshot kept',
  originallyAbsent: 'did not exist before install, removed',
  noSnapshots: 'no record of the three pull keys',
  readRouteKept:
    'some key was changed by you after install and not restored; snapshot kept for comparison',
  readRouteSnapshots: 'record of the three pull keys, removed after restoring',
  dryRun:
    'dry-run does not revoke; a real run asks you to delete it on the web, then checks each for 401',
  notRevoked: `the write PAT is still valid or could not be checked, nothing was removed: delete the PAT named gitgator at ${TOKENS_PAGE}, then rerun gitgator uninstall`,
  none: 'no auth header for it on this machine, nothing to check: confirm on the web that the PAT named gitgator is deleted',
  revoked: 'revoked on GitHub (401)',
  createdByInstall: "the file did not exist before install and is empty without gitGator's keys",
  notEmptyOrPreexisting: 'existed before install, or holds content you added, kept',
  gitconfigPresent:
    'there was no gitconfig before install and it now holds content you added; marker kept',
  gitconfigAbsent: 'gitconfig is gone; marker removed',
  matchesGitconfig: 'matches the restored gitconfig',
  gitconfigChanged:
    'differs from the restored gitconfig (you changed it after install); kept for comparison',
  neededForRerun: 'an item failed; kept so gitgator uninstall can be rerun',
  legacyLayout: 'legacy install directory',
  legacySnapshots:
    'legacy add snapshots remain; the whole state directory is left for the legacy uninstall',
  remainOnGithub:
    'canary repos on GitHub are not deleted automatically; delete them on the web yourself',
  notADirectory: 'not a directory, nothing is deleted through it',
  accountNotDeleted: 'the account was not deleted, so its home directory is kept',
  purge: '--purge: removed',
  noPurge: 'your config is kept (add --purge to remove it)',
};

const ACTIONS: Readonly<Record<UninstallReportRow['action'], string>> = {
  delete: 'delete',
  restore: 'restore',
  keep: 'keep',
  skip: 'skip',
  fail: 'FAIL',
};

function uninstallReason(row: UninstallReportRow): string {
  const known = UNINSTALL_REASONS[row.reason];
  if (known !== undefined) {
    return known;
  }
  const count = /^(own|original):(\d+)$/.exec(row.reason);
  if (count !== null) {
    return count[1] === 'own'
      ? `remove the ${count[2] ?? ''} value(s) gitGator wrote`
      : `restore the ${count[2] ?? ''} pre-install value(s)`;
  }
  // A failed row's reason is the raw error message; any other unknown reason is a missing message in the code
  return row.action === 'fail'
    ? row.reason
    : `${row.reason} (unlisted reason, please report a bug)`;
}

function hasItems(items: readonly unknown[] | undefined): items is readonly unknown[] {
  return items !== undefined && items.length > 0;
}

function list(items: readonly string[] | undefined): string {
  return hasItems(items) ? items.join(', ') : 'none';
}

function when(isShown: boolean | undefined, text: string): string | undefined {
  return isShown === true ? text : undefined;
}

/** First line plus indented notes (undefined notes are left out) */
function withNotes(head: string, notes: readonly (string | undefined)[]): string {
  const shown = notes.filter((note) => note !== undefined).map((note) => `  ${note}`);
  return [head, ...shown].join('\n');
}

type FlowMessage = Extract<InstallMessage, { key: `flow.${string}` | `dryRun.${string}` }>;

function position(at: InstallPosition): string {
  return `[${String(at.index)}/${String(at.total)}]`;
}

/** The install flow's own progress, prompts and stop reasons (split out so no switch exceeds 30 cases) */
function flowMessage(message: FlowMessage): string {
  switch (message.key) {
    case 'flow.stepStart': {
      return `${position(message)} step ${String(message.step)}`;
    }
    case 'flow.stepDone': {
      return `${position(message)} step ${String(message.step)} done`;
    }
    case 'flow.stepSkipped': {
      return `${position(message)} step ${String(message.step)} was already done, skipped (to run it again: gitgator install ${String(message.step)})`;
    }
    case 'flow.confirm': {
      return `Run step ${String(message.step)}?`;
    }
    case 'flow.cancelled': {
      return next(
        `Step ${String(message.step)} did not run (you chose not to continue)`,
        `gitgator install ${String(message.step)}`,
      );
    }
    case 'flow.writeToken': {
      return 'Paste the write token you just created (input is hidden; the clipboard is cleared afterwards)';
    }
    case 'flow.tokenNotGiven': {
      return next('No write token was given, so step 5 did not run', 'gitgator install 5');
    }
    case 'flow.revoked': {
      return 'Have you revoked the old write credentials on the pages just opened?';
    }
    case 'flow.retryProbeDeny': {
      return 'Check again now (gitgator probe deny)?';
    }
    case 'dryRun.planned': {
      return `would run ${message.words.join(' ')}`;
    }
    case 'dryRun.unseen': {
      const detail = message.detail === undefined ? '' : `: ${message.detail}`;
      return `cannot see (only root or the gateway account can read it) ${message.words.join(' ')}${detail}`;
    }
    case 'dryRun.undecidable': {
      const detail = message.detail === undefined ? '' : ` (rehearsal result: ${message.detail})`;
      return `cannot judge (depends on an action the rehearsal only recorded; a real run tells) ${message.words.join(' ')}${detail}`;
    }
  }
}

export const ADMIN_EN: AdminTexts = {
  stepFourIssue(issue: StepFourIssue): string {
    switch (issue.code) {
      case 'badInvoker': {
        return next(
          `${issue.user} is not a usable local account`,
          'run gitgator install 4 as yourself',
        );
      }
      case 'entryMissing': {
        return next(
          `The gateway entry ${issue.entry} is missing`,
          'install the gateway first with gitgator update',
        );
      }
      case 'foreignAccount': {
        return next(
          'A user named gitgator exists but this tool did not create it; not reused',
          'check who owns it, deal with it, then gitgator install 4',
        );
      }
      case 'homeExists': {
        return next(
          `Home directory ${issue.home} already exists; not taken over`,
          'check who owns it, deal with it, then gitgator install 4',
        );
      }
      case 'noFreeUniqueId': {
        return next('No free UID left in 400–499', 'free a system UID, then gitgator install 4');
      }
      case 'attributeMismatch': {
        return next(
          `After creating the gitgator account, ${issue.key} reads back different from what was written`,
          'check dscl, then gitgator install 4',
        );
      }
      case 'homeUnexpected': {
        return next(
          `${issue.home} is not a real directory owned by gitgator with mode 700`,
          'check who owns it, fix it, then gitgator install 4',
        );
      }
      case 'foreignSudoers': {
        return next(
          `${issue.file} does not start with the gitGator marker, so install did not write it; not overwritten`,
          'check who owns it, deal with it, then gitgator install 4',
        );
      }
      case 'sudoersInvalid': {
        return next(`The generated sudoers failed visudo: ${issue.detail}`, 'please report a bug');
      }
      case 'credentialHelperFailed': {
        return next(
          `Setting credential.helper for gitgator failed: ${issue.detail}`,
          'fix it, then gitgator install 4',
        );
      }
    }
  },

  stepFiveIssue(issue: StepFiveIssue): string {
    switch (issue.code) {
      case 'tokenFormat':
      case 'tokenRejected': {
        return tokenIssue(issue);
      }
      case 'canaryNotPrivate':
      case 'canaryLookupFailed':
      case 'canaryCreateFailed':
      case 'canaryNamesExhausted': {
        return canaryIssue(issue);
      }
      case 'gateSecretPassed':
      case 'gateSecretNotScanned':
      case 'gateWorkflowFailed': {
        return gateIssue(issue);
      }
      case 'stageFourMissing': {
        return next('Finish step 4 first', 'gitgator install 4');
      }
      case 'configUnreadable': {
        return next(
          `Cannot read ${issue.file}`,
          "write it from this repo's examples/config, then gitgator install 5",
        );
      }
      case 'configInvalid': {
        return next(`${issue.file} is invalid`, 'gitgator doctor shows which line');
      }
      case 'homeUnexpected': {
        return next(`${issue.home} is not the expected gateway home`, 'gitgator install 4');
      }
      case 'tokenRequired': {
        return next('The first write PAT registration needs one pasted', 'gitgator install 5');
      }
      case 'headerUnreadable': {
        return next(
          'The registered write PAT header cannot be read',
          'register again with gitgator rotate',
        );
      }
      case 'configWriteFailed': {
        return next(
          `Writing the new canary back to ${issue.file} failed`,
          'fix the permissions, then gitgator install 5 (the repo already created is reused)',
        );
      }
      case 'canaryPushFailed': {
        return next(
          `Writing to ${issue.canary} through the gateway failed: ${issue.output}`,
          'act on the output, then gitgator install 5',
        );
      }
    }
  },

  stepSixIssue(issue: StepSixIssue): string {
    switch (issue.code) {
      case 'stageFiveMissing': {
        return next('Finish step 5 first', 'gitgator install 5');
      }
      case 'probeAllowMissing': {
        return next('Run the positive control before revoking', 'gitgator probe allow');
      }
      case 'readRouteOff': {
        return next(
          'The read-only token and pull config are not installed yet',
          'gitgator read-token',
        );
      }
      case 'canaryMissing': {
        return next(`config has no canary for ${issue.owner}`, 'gitgator install 5');
      }
      case 'canaryPushFailed': {
        return next(
          `After revoking, writing to ${issue.canary} through the gateway failed (gateway credential revoked by mistake?): ${issue.detail}`,
          'swap in a new write PAT with gitgator rotate',
        );
      }
    }
  },

  stepSevenIssue(issue: StepSevenIssue): string {
    switch (issue.code) {
      case 'stageSixMissing': {
        return next('Finish step 6 first', 'gitgator install 6');
      }
      case 'probeDenyMissing': {
        return next('Run the negative check after revoking first', 'gitgator probe deny');
      }
      case 'configUnreadable': {
        return next(`Cannot read ${CONFIG_FILE}`, 'fix it, then gitgator install 7');
      }
      case 'loginCanaryMissing': {
        return next('config has no canary for the login account', 'gitgator install 5');
      }
      case 'foreignHelperLink': {
        return next(
          `${issue.path} exists and is not gitGator's link`,
          'check who owns it, deal with it, then gitgator install 7',
        );
      }
      case 'backupFailed': {
        return next(
          `Backing up gitconfig failed; nothing changed: ${issue.detail}`,
          'fix it, then gitgator install 7',
        );
      }
      case 'routeNotOn': {
        return next(
          'The global pushInsteadOf reads back different from what was written',
          'check ~/.gitconfig, then gitgator install 7',
        );
      }
      case 'gateFailed': {
        const what = {
          clone: 'cloning the canary fresh failed',
          push: 'pushing a clean commit directly did not succeed',
          secretAccepted: 'pushing a fake secret succeeded',
          scanMarkMissing: 'pushing a fake secret was rejected, but not by the gateway scanner',
        }[issue.step];
        return next(
          `Fresh-clone gate: ${what}: ${issue.detail}`,
          'act on the output, then gitgator install 7',
        );
      }
    }
  },

  rotateIssue(issue: RotateIssue): string {
    switch (issue.code) {
      case 'tokenFormat':
      case 'tokenRejected': {
        return tokenIssue(issue);
      }
      case 'configUnreadable': {
        return next(`Cannot read ${issue.file}`, 'fix it, then gitgator rotate');
      }
      case 'configInvalid': {
        return next(`${issue.file} is invalid`, 'gitgator doctor shows which line');
      }
      case 'noCanaryState': {
        return next('No canary registered by step 5', 'gitgator install 5');
      }
      case 'homeUnexpected': {
        return next(`${issue.home} is not the expected gateway home`, 'gitgator install 4');
      }
      case 'canaryNotOwnPrivate': {
        return next(
          `The registered canary ${issue.canary} is no longer a private repo of the login account; nothing replaced`,
          'make the canary private again, or rerun gitgator install 5',
        );
      }
      case 'directPushFailed': {
        return next(
          `The new PAT could not write canary ${issue.canary}; nothing replaced: ${issue.output}`,
          'try another PAT with gitgator rotate',
        );
      }
      case 'switchFailed': {
        return next(
          `Swapping credentials stopped at step ${issue.step}`,
          'check the gateway with gitgator doctor, then gitgator rotate',
        );
      }
    }
  },

  ghReadIssue(issue: GhReadIssue): string {
    switch (issue.code) {
      case 'ghr.ownerValueMissing': {
        return next('--owner must be followed by an owner', 'gh-read --owner <owner> <command…>');
      }
      case 'ghr.apiWriteFlag': {
        return next(
          `gh-read api allows only GET, not ${issue.flag}`,
          `drop ${issue.flag} and run it again; writes do not go through gh-read`,
        );
      }
      case 'ghr.notReadOnly': {
        return next(
          `Not in the read-only list: ${issue.command} ${issue.subcommand}`.trimEnd(),
          `gh-read only takes ${GH_READ_COMMANDS}`,
        );
      }
      case 'ghr.noOrigin': {
        return next(
          'The current directory has no origin, so the owner is unknown',
          'gh-read --owner <owner> <command…>',
        );
      }
      case 'ghr.originNotGithub': {
        return next(
          'origin is not a GitHub repository, so the owner is unknown',
          'gh-read --owner <owner> <command…>',
        );
      }
      case 'ghr.configUnreadable': {
        return next(`Cannot read ${issue.config}`, 'gitgator doctor');
      }
      case 'ghr.ownerNotConfigured': {
        return next(
          `${issue.owner} is not in the owners of ${issue.config}`,
          `add ${issue.owner} to owners in ${issue.config}, then run gitgator read-token`,
        );
      }
      case 'ghr.tokenMissing': {
        return next(
          `Keychain has no read-only token for ${issue.owner} (gitgator-gh-read/${issue.owner})`,
          'gitgator read-token',
        );
      }
      case 'ghr.ghMissing': {
        return next('The gh command was not found', 'brew install gh');
      }
    }
  },

  readTokenIssue(issue: ReadTokenIssue): string {
    switch (issue.code) {
      case 'stageFiveMissing': {
        return next('Finish step 5 first (it creates the private canary)', 'gitgator install 5');
      }
      case 'readRouteFailed': {
        return next(
          'The pull config written to ~/.gitconfig reads back different',
          'check ~/.gitconfig, then gitgator read-token',
        );
      }
      case 'tokenNotGiven': {
        return next(`No read-only token pasted for ${issue.owner}`, 'gitgator read-token');
      }
      case 'badTokenFormat': {
        return next(
          `The read-only token for ${issue.owner} is not fine-grained (must start with github_pat_)`,
          'reissue it on the page that opens, then gitgator read-token',
        );
      }
      case 'readGateFailed': {
        return ADMIN_EN.readGate(issue.owner, issue.verdict);
      }
      case 'keychainWriteFailed': {
        return next(
          `Saving the read-only token for ${issue.owner} to Keychain failed`,
          'unlock the keychain, then gitgator read-token',
        );
      }
      case 'keychainMismatch': {
        return next(
          `The read-only token for ${issue.owner} reads back from Keychain different`,
          'gitgator read-token',
        );
      }
    }
  },

  probeIssue(issue: ProbeIssue): string {
    switch (issue.code) {
      case 'canaryMissing': {
        return next(`config has no canary for ${issue.owner}`, 'gitgator install 5');
      }
      case 'probeFailed': {
        const lines = issue.results.map((result) => `  ${probeOutcome(result)}`).join('\n');
        return `probe did not pass; handle each line below, then rerun the same probe:\n${lines}`;
      }
      case 'readGateFailed': {
        return ADMIN_EN.readGate(issue.owner, issue.verdict);
      }
      case 'canaryPushFailed': {
        return next(
          `Negative check failed: writing to ${issue.canary} through the gateway failed: ${issue.detail}`,
          'gitgator doctor',
        );
      }
    }
  },

  updateIssue(issue: UpdateIssue): string {
    switch (issue.code) {
      case 'keywordsEmpty': {
        return next(
          'keywords has no rules at all',
          'edit ~/.config/gitgator/keywords, then gitgator update',
        );
      }
      case 'keywordWordEmpty': {
        return next(
          `keywords line ${String(issue.line)} has nothing after word:`,
          'fix it, then gitgator update',
        );
      }
      case 'badRevision': {
        return next(
          `${issue.revision} is not a commit of this repo`,
          'give an existing commit or branch',
        );
      }
      case 'archiveFailed': {
        return next(
          `Exporting this repo's code failed: ${issue.detail}`,
          'make sure the repo is complete, then gitgator update',
        );
      }
      case 'configMissing': {
        return next(
          `Missing config ${issue.path}`,
          "write one from this repo's examples/config, then gitgator update",
        );
      }
      case 'configInvalid': {
        return next(
          issue.issues.map((each) => EN.configIssue(each)).join('; '),
          'fix it, then gitgator update',
        );
      }
      case 'policyFileMissing': {
        return next(
          `Missing rule file ${issue.path}`,
          "add it from this repo's examples, then gitgator update",
        );
      }
      case 'nodeChecksum': {
        return next(
          `The downloaded node does not match the pinned checksum: ${issue.url}`,
          'switch networks, then gitgator update',
        );
      }
      case 'packageInfoInvalid': {
        return next(
          `${issue.path} is missing or is not valid release information`,
          'reinstall with npm i -g gitgator, then gitgator update',
        );
      }
      case 'packageNotPublished': {
        return next(
          `gitgator ${issue.version} is not on npm`,
          'npm i -g gitgator, then gitgator update',
        );
      }
      case 'packageRegistry': {
        return next(
          `Cannot fetch the gitgator package from npm: ${issue.detail}`,
          'switch networks, then gitgator update',
        );
      }
      case 'packageIntegrity': {
        return next(
          `The downloaded gitgator ${issue.version} does not match the integrity npm records; nothing was exported`,
          'switch networks, then gitgator update; if it still differs, do not install and open an issue',
        );
      }
    }
  },

  activateIssue(issue: ActivateIssue): string {
    switch (issue.code) {
      case 'rulesOnlyCodeChanged': {
        return next(
          `A rule change may only touch policy/, but these code files changed too: ${issue.paths.join(', ')}`,
          'upgrade code with gitgator update',
        );
      }
      case 'rulesOnlyNothingInstalled': {
        return next(
          `No gateway is installed at ${issue.entry}, so there is no installed version to compare against`,
          'gitgator install',
        );
      }
      case 'badCommit': {
        return next(`${issue.commit} is not a full commit SHA`, 'rerun gitgator update');
      }
      case 'badHash': {
        return next(`${issue.hash} is not a 16-character manifest hash`, 'rerun gitgator update');
      }
      case 'stagingNotAbsolute': {
        return next(
          `The staging directory ${issue.staging} is not an absolute path`,
          'rerun gitgator update',
        );
      }
      case 'stagingUnreadable': {
        return next(`Cannot read the staging directory ${issue.staging}`, 'rerun gitgator update');
      }
      case 'stagingIrregular': {
        return next(
          `${issue.path} in the staging directory is a link or special file; rejected`,
          'rerun gitgator update',
        );
      }
      case 'hashMismatch': {
        return next(
          `The staged manifest hash ${issue.actual} differs from the ${issue.expected} you confirmed: it changed after you confirmed`,
          'rerun gitgator update',
        );
      }
      case 'nodeChecksum': {
        return next(
          'The staged node archive does not match the pinned checksum',
          'rerun gitgator update',
        );
      }
      case 'nodeExtractFailed': {
        return next(`Extracting node failed: ${issue.detail}`, 'rerun gitgator update');
      }
      case 'candidateRejected': {
        return next(
          `The new version failed the execution-chain check: ${issue.lines.join('; ')}`,
          'the entry is unchanged; act on it, then rerun gitgator update',
        );
      }
      case 'entryIsFile': {
        return next(
          `${issue.entry} is a plain file, not a directory or link`,
          'check who owns it, deal with it, then rerun',
        );
      }
    }
  },

  readGate(owner: string, verdict: FailedReadGate): string {
    switch (verdict.reason) {
      case 'noCanary': {
        return next(`config has no canary for ${owner}`, 'gitgator install 5');
      }
      case 'noToken': {
        return next(`Keychain has no read-only token for ${owner}`, 'gitgator read-token');
      }
      case 'notFineGrained': {
        return next(
          `The read-only token for ${owner} is not fine-grained (must start with github_pat_)`,
          'delete it on the web and reissue with gitgator read-token',
        );
      }
      case 'readFailed': {
        return next(
          `The read-only token for ${owner} cannot read the private canary (${status(verdict.status)}): issue it with Repository access = All repositories and Contents = Read-only`,
          'gitgator read-token',
        );
      }
      case 'notPrivate': {
        return next(
          `The canary for ${owner} is not private, so it cannot prove the token reads private repos`,
          'make the canary private again, then gitgator read-token',
        );
      }
      case 'expiryBad': {
        return next(
          `The expiry header of the read-only token for ${owner} is unrecognized; treated as failed`,
          'reissue with gitgator read-token',
        );
      }
      case 'expired': {
        return next(
          `The read-only token for ${owner} has expired`,
          'renew with gitgator read-token',
        );
      }
      case 'apiWritable': {
        return next(
          `An API write to the canary with the read-only token for ${owner} got ${status(verdict.status)}, not 403`,
          'delete it on the web and reissue (Contents = Read-only only)',
        );
      }
      case 'gitWritable': {
        return next(
          `The read-only token for ${owner} can git-write the canary`,
          'delete it on the web and reissue with gitgator read-token',
        );
      }
      case 'gitUnexpected': {
        return next(
          `The rejection of a git write to the canary with the read-only token for ${owner} does not look like a permission denial`,
          'check the network, then gitgator read-token',
        );
      }
    }
  },

  checkRecord(record: CheckRecord): string {
    const seconds = shownSeconds(record);
    return seconds === undefined ? checkSubject(record) : `${checkSubject(record)} (${seconds}s)`;
  },

  doctorFinding(finding: DoctorFinding): string {
    switch (finding.id) {
      case 'gatewayCheck': {
        return next(
          `The gateway self-check failed: ${detail(finding, 'output')}`,
          'act on it; for execution-chain problems reinstall with gitgator update',
        );
      }
      case 'legacyInstall': {
        return next(
          `${detail(finding, 'entry')} is still the legacy (bash) install, not migrated to this version`,
          'gitgator update',
        );
      }
      case 'legacySnapshots': {
        return next(
          `Repos added by the legacy version remain (snapshots in ${detail(finding, 'path')})`,
          "restore each repo's origin with the legacy uninstall, then gitgator install",
        );
      }
      case 'installStep': {
        const step = detail(finding, 'step');
        return next(
          `Install step ${step} is not done yet; the install is incomplete`,
          `gitgator install ${step}`,
        );
      }
      case 'pushRoute': {
        return next(
          'The global pushInsteadOf is incomplete: pushes to other hosts no longer go through gitGator',
          'gitgator doctor --fix',
        );
      }
      case 'helperLink': {
        return finding.detail.state === 'foreign'
          ? next(
              `${detail(finding, 'link')} is taken by something else (it does not point to ${detail(finding, 'entry')})`,
              'look at it, move it away, then run gitgator doctor --fix',
            )
          : next(
              `${detail(finding, 'link')} is missing or does not point to ${detail(finding, 'entry')}`,
              'gitgator doctor --fix',
            );
      }
      case 'readRoute': {
        return next(
          'The pull config is incomplete (credential helper / SSH rewritten to HTTPS)',
          'gitgator read-token',
        );
      }
      case 'readGate': {
        return next(
          `The read-only token for ${detail(finding, 'owner')} failed the recheck: ${detail(finding, 'error')}`,
          'gitgator read-token',
        );
      }
      case 'readTokenExpiring': {
        return next(
          `The read-only token for ${detail(finding, 'owner')} expires on ${detail(finding, 'date')}`,
          'renew with gitgator read-token',
        );
      }
      case 'probeDeny': {
        return next(
          `This machine can still write GitHub directly, or the gateway cannot write: ${detail(finding, 'output')}`,
          'act on it, then gitgator probe deny',
        );
      }
      case 'remoteRoute': {
        return remoteRoute(finding);
      }
      case 'scanRoot': {
        return next(
          `Cannot scan local repos: ${detail(finding, 'path')}`,
          `change scan_root in ${CONFIG_FILE}`,
        );
      }
      case 'gatewayUnlogged': {
        return next(
          `Pushes went through the gateway in the last 7 days, yet the gateway log ${detail(finding, 'log')} has none: the pushes did not reach the gateway, or it did not log them`,
          'check the gateway self-check in gitgator doctor',
        );
      }
      case 'identity': {
        return next(
          `The commit identity of ${detail(finding, 'repository')} is ${detail(finding, 'got')}; the gateway requires ${detail(finding, 'want')}`,
          `set git config user.name / user.email in that repo to the required values, or change identity in ${CONFIG_FILE}`,
        );
      }
    }
  },

  doctorFix(fix: DoctorFix): string {
    switch (fix) {
      case 'install7': {
        return 'Restore the global push rewrite and PATH links (gitgator install 7, needs your password)?';
      }
      case 'install5': {
        return 'Recreate the missing canary repos on GitHub and test-push through the gateway (gitgator install 5, needs your password)?';
      }
      case 'readToken': {
        return 'Reissue the read-only token and restore the pull config (gitgator read-token, opens the issue page)?';
      }
    }
  },

  uninstallRow(row: UninstallReportRow): string {
    return `${ACTIONS[row.action]} ${row.target}: ${uninstallReason(row)}`;
  },

  cliFailure(failure: CliFailure): string {
    switch (failure.code) {
      case 'rootEntryNotInstalled': {
        return next(
          `${failure.entry} is not yet an installed release of this version (not installed, or still the legacy bash install); root commands other than activate do not run this repo's code`,
          'gitgator update',
        );
      }
      case 'rootEntryBroken': {
        return next(
          `${failure.entry} exists but its runtime or entry file is missing: the install is broken, and this repo's code is not used as a fallback`,
          'gitgator doctor',
        );
      }
      case 'rootAuthFailed': {
        return next(
          'sudo did not accept the password; nothing ran as root',
          'rerun the same command',
        );
      }
      case 'adminProtocol': {
        return next(
          `The root entry's output does not follow the protocol: ${failure.detail}`,
          'please report a bug',
        );
      }
      case 'promptUnavailable': {
        return next(
          `There is no terminal to ask "${failure.prompt}"`,
          'rerun in an interactive terminal',
        );
      }
    }
  },

  entryIssue(issue: EntryIssue): string {
    switch (issue.code) {
      case 'notRoot': {
        return next(
          'The root entry did not run as root',
          'run it through a gitgator command; it calls sudo itself',
        );
      }
      case 'noSuchAccount': {
        return next(
          `${issue.invoker} is not an account on this Mac`,
          'run gitgator as yourself, without sudo',
        );
      }
      case 'notOwnName': {
        return next(
          `${issue.invoker} is not your own account name`,
          'run gitgator as yourself, without sudo',
        );
      }
    }
  },

  cliIssue(issue: CliIssue): string {
    switch (issue.code) {
      case 'notSourceCheckout': {
        const source =
          issue.source === undefined
            ? ''
            : `; ${issue.source} is not a directory reached without links, or is neither a git repository nor the gitgator npm package`;
        return next(
          `This is the installed version (${issue.launcher}) and no source checkout or npm package was found${source}`,
          `npm i -g gitgator, then gitgator update; or add source = <absolute path of the checkout or package> to ${issue.config}`,
        );
      }
      case 'revisionNotSupported': {
        return next(
          `Updating from the npm package installs that package's own version; it takes no revision ${issue.revision}`,
          'npm i -g gitgator@<version>, then gitgator update',
        );
      }
      case 'dryRunNeedsInit': {
        const missing = {
          config: `A dry run needs an existing ${issue.file}`,
          keywords: `A dry run needs an existing ${issue.file} that is not the example and has no format errors`,
          passHosts: `A dry run needs pass_hosts in ${issue.file}`,
        };
        return next(
          missing[issue.missing],
          'run gitgator install without --dry-run and answer the questions first',
        );
      }
      case 'installedCommitMissing': {
        return next(
          'The installed commit is unknown, so the rules alone cannot be rebuilt',
          'gitgator update',
        );
      }
      case 'repositoryUnknown': {
        return next(
          `Not a recognizable GitHub repository: ${issue.value}`,
          'gitgator visibility <owner/repo>, or run it inside a GitHub repository',
        );
      }
      case 'visibilityFailed': {
        return next(
          `Asking the gateway for the visibility of ${issue.slug} failed: ${issue.detail}`,
          'gitgator doctor',
        );
      }
      case 'writeTokenNotGiven': {
        return next('No new write PAT was pasted', 'gitgator rotate');
      }
      case 'configMissing': {
        return next(`Config ${issue.path} is missing`, 'gitgator install');
      }
      case 'configInvalid': {
        return next(
          issue.issues.map((each) => EN.configIssue(each)).join('; '),
          `fix ${CONFIG_FILE} and rerun the same command`,
        );
      }
      case 'allowRepositoryInvalid': {
        return next(
          `Not github.com/<owner>/<repo>: ${issue.value}`,
          'gitgator allow add github.com/<owner>/<repo> <path-glob> <kw:word|secret:kind>',
        );
      }
      case 'allowPathInvalid': {
        return next(
          `The path glob must not contain whitespace or #: ${issue.value}`,
          'fix it and rerun gitgator allow add',
        );
      }
      case 'allowRuleInvalid': {
        return next(
          `The rule must be kw:<word> or secret:<kind>: ${issue.value}`,
          'fix it and rerun gitgator allow add',
        );
      }
      case 'noteInvalid': {
        return next(
          'The -m note must not contain a newline',
          'fix it and rerun gitgator allow add',
        );
      }
      case 'keywordInvalid': {
        return next(
          `A keyword must not be empty, start with # or contain a newline, and word: needs a word after it: ${issue.value}`,
          'fix it and rerun gitgator keywords add',
        );
      }
      case 'passHostInvalid': {
        return next(
          `A pass entry must be a host or *.domain, without a path: ${issue.value}`,
          'fix it and rerun gitgator pass add',
        );
      }
      case 'passHostMatchesGithub': {
        return next(
          `GitHub cannot be passed: ${issue.value}`,
          'use another host and rerun gitgator pass add',
        );
      }
    }
  },

  unknownRefusal(code: string): string {
    return next(
      `The root entry refused (${code}), but this CLI does not know that reason`,
      'gitgator update so the CLI matches the installed version',
    );
  },

  rootUsage(usage: string): string {
    return next(
      `The CLI passed wrong arguments to the root entry (usage: ${usage})`,
      'please report a bug',
    );
  },

  rootError(message: string): string {
    return next(`The root entry failed unexpectedly: ${message}`, 'gitgator doctor');
  },

  adminDone(done: AdminDone): string {
    switch (done.source) {
      case 'install4': {
        return `Step 4 done: the gateway account gitgator ${done.isAccountCreated === true ? 'was created' : 'already exists'} (UID ${String(done.uniqueId ?? '?')})`;
      }
      case 'install5': {
        return withNotes(
          `Step 5 done: canary ${list(done.canaries)}${when(done.isTokenRegistered, ', write PAT registered') ?? ''}`,
          [
            when(hasItems(done.created), `created: ${list(done.created)}`),
            when(
              hasItems(done.branchesLeft),
              `probe branches not deleted (they became the default branch; handle them on the web): ${list(done.branchesLeft)}`,
            ),
          ],
        );
      }
      case 'install6': {
        return done.kind === 'done'
          ? 'Step 6 done: local write credentials are revoked and the gateway can still write'
          : withNotes('Ready to revoke', [
              when(
                done.isInternetPasswordFound,
                'Note: Keychain still holds an internet password for github.com; delete it too if it can write',
              ),
            ]);
      }
      case 'install7': {
        return withNotes('Step 7 done: the global push rewrite is on', [
          when(done.isLinkCreated, 'PATH links created'),
          when(done.isBackupTaken, 'gitconfig backed up'),
          when(
            hasItems(done.leftBranches),
            `probe branches not deleted: ${list(done.leftBranches)}`,
          ),
        ]);
      }
      case 'rotate': {
        return withNotes(
          `Write PAT replaced; writing ${done.canary ?? '?'} through the gateway passed`,
          [
            done.retiredHeader === undefined
              ? undefined
              : `delete the old PAT at ${TOKENS_PAGE} (its header is kept in ${done.retiredHeader})`,
            when(
              done.isBranchLeft,
              `the probe branch on ${done.canary ?? '?'} was not deleted; handle it on the web`,
            ),
          ],
        );
      }
      case 'activate': {
        return withNotes(`Activated ${done.release ?? '?'}`, [
          when(
            hasItems(done.left),
            `old versions not deleted (the entry is unaffected): ${list(done.left)}`,
          ),
          when(
            done.isCommitRecorded === false,
            'the installed commit was not recorded: run gitgator update before the next rule change',
          ),
        ]);
      }
      case 'uninstall': {
        return (done.rows ?? []).map((row) => ADMIN_EN.uninstallRow(row)).join('\n');
      }
      case 'probe': {
        return (done.results ?? []).map((result) => probeOutcome(result)).join('\n');
      }
      case 'readToken': {
        return `Read-only tokens: kept ${list(done.kept)}, issued ${list(done.issued)}`;
      }
    }
  },

  usage(usage: string): string {
    return `usage: gitgator ${usage}`;
  },

  probeResult(result: ProbeChannelResult): string {
    return probeOutcome(result);
  },

  installMessage(message: InstallMessage): string {
    switch (message.key) {
      case 'init.lang': {
        return '语言 / Language';
      }
      case 'init.login': {
        return '[1/3] GitHub login (the gateway write token and the canary repositories live under this account)';
      }
      case 'init.loginInvalid': {
        return `A login may only contain letters, digits and -: "${message.value}", enter it again`;
      }
      case 'init.owners': {
        return '[2/3] Accounts / organizations whose repositories are checked by the gateway (space separated; pushes to any other GitHub repository are refused)';
      }
      case 'init.ownersInvalid': {
        return `Only space separated account names: "${message.value}", enter them again`;
      }
      case 'init.ownersMissingLogin': {
        return `The login ${message.login} must be in the list too, enter it again`;
      }
      case 'init.identity': {
        return '[3/3] Commit identity (author and committer of every commit pushed through the gateway must match it)';
      }
      case 'init.configWritten': {
        return `Wrote ${message.file}`;
      }
      case 'init.configInvalid': {
        return `${message.issues.map((each) => EN.configIssue(each)).join('; ')}, enter it again`;
      }
      case 'init.scanError': {
        return `Listing local repositories failed (suggestions and pass list may be incomplete): ${message.detail}`;
      }
      case 'init.keywordsEdit': {
        return `Opened ${message.file}: replace the examples with your own words (company names, internal domains, customer names) and save`;
      }
      case 'init.keywordsInvalid': {
        return message.issue.code === 'keywordsEmpty'
          ? 'The keyword list has no valid line (only comments or blank lines); write at least one word'
          : `Keyword line ${String(message.issue.line)} has nothing after word:; fix it and save again`;
      }
      case 'init.keywordsStillExample': {
        return 'The keyword list is still the example: [e] edit again / [c] continue as is';
      }
      case 'init.passHosts': {
        return 'Local repositories push to these non-GitHub hosts: checked ones pass as they are (no scan, your own credentials), unchecked ones will be refused';
      }
      case 'init.passHostsChosen': {
        return `Pass: ${message.hosts.length > 0 ? message.hosts.join(' ') : '(none)'}`;
      }
      case 'init.passHostsRefused': {
        return `Pushes will be refused (host not passed and not GitHub): ${message.repository} ${message.host}`;
      }
      case 'init.passHostsConfirm': {
        return 'Write it? (otherwise choose again)';
      }
      case 'init.passHostsExtra': {
        return 'Extra pass entries (space separated, Enter to skip): code.example.com matches only that host; *.example.com matches any subdomain below it; GitHub cannot be passed';
      }
      case 'init.passHostInvalid': {
        return message.issue === 'matchesGithub'
          ? `GitHub cannot be passed: ${message.pattern}, enter the whole line again`
          : `Not a host or *.domain: ${message.pattern}, enter the whole line again`;
      }
      case 'flow.stepStart':
      case 'flow.stepDone':
      case 'flow.stepSkipped':
      case 'flow.confirm':
      case 'flow.cancelled':
      case 'flow.writeToken':
      case 'flow.tokenNotGiven':
      case 'flow.revoked':
      case 'flow.retryProbeDeny':
      case 'dryRun.planned':
      case 'dryRun.unseen':
      case 'dryRun.undecidable': {
        return flowMessage(message);
      }
      case 'plan.4': {
        return `Step 4: create the system user ${message.account} (first free UID in 400–499, no login shell), write ${message.sudoers} (your account may only call the gateway without a password), create the log directory ${message.logDirectory}`;
      }
      case 'plan.5': {
        return `Step 5: register the gateway write PAT (scopes exactly repo, workflow) in ${message.home}, create or check the private canaries, test the secret gate and the workflow gate through the gateway`;
      }
      case 'plan.6': {
        return `Step 6: revoke local write credentials (log out gh, open the revoke pages), write the read-only pull setup into ${message.gitconfig}, then push to the canaries through the gateway again`;
      }
      case 'plan.7': {
        return `Step 7: write the global pushInsteadOf into ${message.gitconfig} (backed up first), create the links ${list(message.links)} on PATH, test the gateway gate on a fresh canary clone`;
      }
      case 'desktop.waitEnter': {
        return 'Save your edits, then press Enter to continue';
      }
    }
  },

  cliMessage(message: CliMessage): string {
    switch (message.key) {
      case 'unknownCommand': {
        return next(`No such command: ${message.name}`, 'gitgator help');
      }
      case 'exporting': {
        return `export ${message.revision}`;
      }
      case 'exportingPackage': {
        return 'download and verify the gitgator package from npm';
      }
      case 'exportingInstalled': {
        return 'copy the installed code and apply the new rules';
      }
      case 'installedCodeKept': {
        return '(installed code kept, rules only)';
      }
      case 'confirmActivate': {
        return 'Activate this commit?';
      }
      case 'rootTip': {
        return `Next: ${message.action} as root. Enter your sudo password; progress shows until it finishes`;
      }
      case 'rootRunning': {
        return `Running ${message.action} as root…`;
      }
      case 'rootDone': {
        return `${message.action} as root finished`;
      }
      case 'notActivated': {
        return 'Not activated';
      }
      case 'alreadyActive': {
        return `Already active: ${message.entry}`;
      }
      case 'saved': {
        return `Wrote ${message.file}: ${message.entry}`;
      }
      case 'inactiveEntries': {
        return next('Entries marked ✗ are not active yet', 'gitgator update');
      }
      case 'askWriteToken': {
        return 'New write PAT (paste, then Enter; not echoed)';
      }
      case 'askReadToken': {
        return `Read-only token for ${message.owner} (paste, then Enter; not echoed)`;
      }
      case 'revokeWriteTokenFirst': {
        return 'First delete the write PATs named gitgator on the opened page (including old ones left by rotate)';
      }
      case 'confirmUninstall': {
        return 'Uninstall now?';
      }
      case 'notUninstalled': {
        return 'Not uninstalled';
      }
      case 'logFiles': {
        return `Logs: ${message.pushLog}  ${message.routeLog}`;
      }
      case 'doctorClean': {
        return message.remoteCount === undefined
          ? 'All checks passed'
          : `All checks passed (${String(message.remoteCount)} push destinations checked)`;
      }
      case 'runAsYourself': {
        return 'Run gitgator as your own account, not root (the root steps start themselves through sudo)';
      }
      case 'status.stepDone': {
        return `Install step ${String(message.step)} done`;
      }
      case 'status.stepMissing': {
        return `Install step ${String(message.step)} not done yet`;
      }
      case 'status.releaseMissing': {
        return 'No installed version';
      }
      case 'status.legacyInstall': {
        return 'The legacy (bash) version is installed, not migrated to this version yet';
      }
      case 'status.release': {
        return message.commit === undefined
          ? `Installed version ${message.hash}, commit not recorded (gitgator update records it)`
          : `Installed version ${message.hash}, commit ${message.commit}`;
      }
    }
  },
};
