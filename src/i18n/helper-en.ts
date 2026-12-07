import type { HelperMessage } from '../domain/remote-helper.ts';

export function renderHelperMessageEn(message: HelperMessage): string {
  switch (message.code) {
    case 'passed': {
      return `${message.host} is in pass_hosts (${message.pattern}): pushed as is, not scanned`;
    }
    case 'serviceRefused': {
      return message.isPass
        ? `the pass branch only accepts pushes (git-receive-pack), not ${message.service}`
        : `gitGator only handles pushes, not ${message.service}`;
    }
    case 'defaultSshSource': {
      return 'default ssh';
    }
  }
}
