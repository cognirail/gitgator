import type { ConfigIssue } from '../domain/config.ts';
import type { RefuseReason } from '../domain/routing.ts';

import type { Catalog } from './catalog.ts';
import { renderChainIssueEn, renderGatewayCheckEn } from './gateway-check-en.ts';
import { renderGatewayNoticeEn } from './gateway-en.ts';

const CONFIG_FILE = '~/.config/gitgator/config';

export const EN: Catalog = {
  gatewayNotice: renderGatewayNoticeEn,
  refusal: (notice) => `\n[gitgator] refused: ${renderGatewayNoticeEn(notice)}\n\n`,
  warning: (notice) => `[gitgator] ${renderGatewayNoticeEn(notice)}\n`,
  chainIssue: renderChainIssueEn,
  gatewayCheck: renderGatewayCheckEn,

  configIssue(issue: ConfigIssue): string {
    switch (issue.code) {
      case 'malformedLine': {
        return `${CONFIG_FILE} line ${issue.line} is not key = value: ${issue.text}`;
      }
      case 'unknownKey': {
        return `${CONFIG_FILE} line ${issue.line}: unknown key ${issue.key}`;
      }
      case 'invalidValue': {
        return `${CONFIG_FILE} line ${issue.line}: invalid value for ${issue.key}: ${issue.value}`;
      }
      case 'missingRequired': {
        return `${CONFIG_FILE} is missing required keys: ${issue.keys.join(', ')}`;
      }
      case 'loginNotOwner': {
        return `login ${issue.login} is not in owners`;
      }
      case 'passHostMatchesGithub': {
        return `pass_hosts entry ${issue.pattern} matches github.com: GitHub goes only through the gateway`;
      }
      case 'canaryOwnerNotListed': {
        return `the owner of canary ${issue.canary} is not in owners`;
      }
      case 'duplicateCanaryOwner': {
        return `owner ${issue.owner} has more than one canary`;
      }
    }
  },

  refuseReason(reason: RefuseReason): string {
    switch (reason.code) {
      case 'unparseable': {
        return `unrecognized push URL: ${reason.url}`;
      }
      case 'invalidGithubPath': {
        return `unrecognized GitHub repo: ${reason.url}`;
      }
      case 'siblingRemoteRefused': {
        return `this repo also has a remote for ${reason.host}; pushing to GitHub is refused per refuse_remote_hosts`;
      }
      case 'ownerNotAllowed': {
        return `${reason.owner} is not in owners: gitGator writes via the gateway only to GitHub repos in owners`;
      }
      case 'sshCommandUnsafe': {
        return `SSH command from ${reason.source} has quotes or shell metacharacters; cannot check the real destination of ${reason.host}, not let through`;
      }
      case 'sshCommandNotSsh': {
        return `SSH command from ${reason.source} is not ssh; cannot check the real destination of ${reason.host}, not let through`;
      }
      case 'sshUnresolved': {
        return `ssh -G cannot resolve the real destination of ${reason.host}, not let through`;
      }
      case 'sshAliasToGithub': {
        return `${reason.host} actually connects to ${reason.destination} via SSH config: GitHub goes only through the gateway, cannot take the pass route`;
      }
      case 'hostNotAllowed': {
        return `${reason.host} is not in pass_hosts: to pass it, add it to pass_hosts in ${CONFIG_FILE}`;
      }
    }
  },
};
