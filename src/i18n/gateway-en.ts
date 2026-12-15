import {
  isPreReceiveNotice,
  type GatewayNotice,
  type PreReceiveNotice,
  type ServeNotice,
} from '../domain/gateway-notice.ts';
import type { GitlabRuleIssue } from '../domain/gitlab.ts';
import type { LeaseIssue } from '../domain/receive.ts';
import type { TargetIssue } from '../domain/gateway-target.ts';

import { renderScanVerdict, type ScanVerdictWords } from './scan-verdict.ts';

const SCAN_WORDS: ScanVerdictWords = {
  summary: (repository, count) =>
    `blocked: content pushed to ${repository} matched ${String(count)} sensitive rules`,
  visibility: {
    private: 'repo visibility: private (secret formats only)',
    public: 'repo visibility: public',
    unknown:
      'repo visibility: unconfirmed (GitHub API still failing after 3 retries), treated as public. Push again once the network is back to re-check.',
  },
  lfsUnreadable: (sha256) => `LFS object ${sha256} is not available locally, cannot check it`,
  more: (count) => `…and ${String(count)} more`,
  allowHint:
    'If this is a false positive: run the command below in your gitgator checkout (it shows the diff and the activate command); or change the content and push again',
  noAllowHint:
    'The hits are in commit messages, file names or ref names, which allow cannot exempt: change them and push again',
};

export function renderGatewayNoticeEn(notice: GatewayNotice): string {
  return isPreReceiveNotice(notice) ? renderPreReceiveEn(notice) : renderServeEn(notice);
}

function renderServeEn(notice: ServeNotice): string {
  switch (notice.code) {
    case 'usageCheck': {
      return 'check takes no arguments';
    }
    case 'usageRepository': {
      return `${notice.mode} takes exactly one repo identifier`;
    }
    case 'unknownMode': {
      return `unknown mode ${notice.mode} (the gateway accepts only receive / check / visibility)`;
    }
    case 'target': {
      return renderTarget(notice.issue);
    }
    case 'chainFailed': {
      return 'execution chain check failed (run gitgator doctor for details)';
    }
    case 'partMissing': {
      return `gateway part missing or empty: ${notice.part}`;
    }
    case 'cacheRootIsLink': {
      return `gateway cache root ${notice.path} is a link, not pushed`;
    }
    case 'cacheUnavailable': {
      return 'gateway cache directory unavailable';
    }
    case 'cachePathUnexpected': {
      return `cache repo path is not where expected (a link or resolves elsewhere): ${notice.raw}`;
    }
    case 'cacheInitFailed': {
      return `creating gateway cache repo ${notice.slug} failed`;
    }
    case 'hooksNotPinned': {
      return `core.hooksPath of ${notice.repository} is not pinned to ${notice.hooks}`;
    }
    case 'refreshFailed': {
      return `refreshing the cache of ${notice.slug} from ${notice.upstream} failed (network? repo missing? token lacks access?), not pushed`;
    }
    case 'gitlabTokenMissing': {
      return `the gateway credentials file ${notice.file} has no write token for ${notice.host}: put the token in place as described in the manual's GitLab section, then push again`;
    }
    case 'upstreamClearFailed': {
      return `clearing refs/upstream of ${notice.slug} failed, not pushed`;
    }
    case 'forkLookupFailed': {
      return `checking whether ${notice.slug} is a fork did not get 200 (${notice.status}): upstream commits are not exempt from the identity check this time`;
    }
    case 'forkFetchFailed': {
      return `fetching fork upstream ${notice.parent} failed: upstream commits are not exempt from the identity check this time`;
    }
  }
}

function renderPreReceiveEn(notice: PreReceiveNotice): string {
  switch (notice.code) {
    case 'slugMissing': {
      return 'no repo identifier from the gateway entry: push only through the gateway entry';
    }
    case 'wrongRepository': {
      return `the current repo is not the gateway cache repo of ${notice.slug}`;
    }
    case 'receiveInputInvalid': {
      return 'malformed receive input';
    }
    case 'snapshotFailed': {
      return `cannot read refs of ${notice.slug} on ${notice.upstream}, not forwarded`;
    }
    case 'lease': {
      return renderLease(notice.issue, notice.upstream);
    }
    case 'gitlabRule': {
      return renderGitlabRule(notice.issue);
    }
    case 'identityLogFailed': {
      return `checking new commits of ${notice.ref} failed, not pushed`;
    }
    case 'identityMismatch': {
      return `${notice.ref} has commits whose author / committer is not ${notice.wanted}:\n${notice.lines.join('\n')}\n  fix: set git config user.name / user.email, then git rebase -r --exec "git commit --amend --no-edit --reset-author" <base>`;
    }
    case 'policyUnreadable': {
      return `cannot read gateway rule file ${notice.file}`;
    }
    case 'keywordEmpty': {
      return `keyword list line ${String(notice.line)}: nothing after word:, write it as word:<word>`;
    }
    case 'allowColumns': {
      return `allow line ${String(notice.line)} needs three columns: <repo> <path glob> <rule glob>`;
    }
    case 'unexpectedError': {
      return `gateway internal error, treated as blocked: ${notice.detail}`;
    }
    case 'scanBlocked': {
      return renderScanVerdict(notice.verdict, SCAN_WORDS);
    }
    case 'upstreamRejected': {
      return `${notice.upstream} refused; neither ${notice.upstream} nor the gateway was updated:\n${notice.output}`;
    }
    case 'readbackFailed': {
      return 'forward result unknown (reading back also failed): git fetch later to check, do not push again right away';
    }
    case 'forwardUnknown': {
      return `forward result unknown (${notice.upstream} currently differs from the target; the original request may take effect later): git fetch later to check, do not push again right away\n${notice.output}`;
    }
  }
}

function renderTarget(issue: TargetIssue): string {
  switch (issue.code) {
    case 'unrecognized': {
      return `unrecognized repo identifier: ${issue.raw}`;
    }
    case 'ownerNotAllowed': {
      return `${issue.owner} is not in owners: the gateway judges by the activated policy (owners from ~/.config/gitgator/config); add it there, then run gitgator update`;
    }
  }
}

function renderGitlabRule(issue: GitlabRuleIssue): string {
  switch (issue.code) {
    case 'tagRefused': {
      return `${issue.project} is in deny_tags, the gateway does not push tags (${issue.ref}): create the tag on the GitLab page, or push it with your own credentials`;
    }
    case 'autoMergeRefused': {
      return `the gateway does not accept merge-when-pipeline-succeeds (push option ${issue.option.trim()} for ${issue.project}): drop it and push again, merge on the GitLab page`;
    }
  }
}

function renderLease(issue: LeaseIssue, upstream: string): string {
  switch (issue.code) {
    case 'refAlreadyExists': {
      return `${issue.ref} already exists on ${upstream} (${issue.current.slice(0, 8)}), the gateway cache is behind: stop what you are doing, git pull --rebase, then push again`;
    }
    case 'staleBase': {
      return `${issue.ref} on ${upstream} is ${issue.current ?? '(does not exist)'}, not the ${issue.base.slice(0, 8)} you based on: stop what you are doing, git pull --rebase, then push again`;
    }
  }
}
