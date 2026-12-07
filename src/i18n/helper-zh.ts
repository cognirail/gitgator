import type { HelperMessage } from '../domain/remote-helper.ts';

export function renderHelperMessageZh(message: HelperMessage): string {
  switch (message.code) {
    case 'passed': {
      return `${message.host} 在放行名单 pass_hosts（${message.pattern}），原样推送、不扫描`;
    }
    case 'serviceRefused': {
      return message.isPass
        ? `放行分支只接推送（git-receive-pack），不接 ${message.service}`
        : `gitGator 只管推送，不接 ${message.service}`;
    }
    case 'defaultSshSource': {
      return '默认 ssh';
    }
  }
}
