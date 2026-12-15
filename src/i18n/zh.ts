import type { ConfigIssue } from '../domain/config.ts';
import type { RefuseReason } from '../domain/routing.ts';

import type { Catalog } from './catalog.ts';
import { renderChainIssueZh, renderGatewayCheckZh } from './gateway-check-zh.ts';
import { renderGatewayNoticeZh } from './gateway-zh.ts';
import { renderHelperMessageZh } from './helper-zh.ts';

const CONFIG_FILE = '~/.config/gitgator/config';
const refusalZh = (text: string): string => `\n[gitgator] 拒绝：${text}\n\n`;

export const ZH: Catalog = {
  gatewayNotice: renderGatewayNoticeZh,
  refusal: (notice) => refusalZh(renderGatewayNoticeZh(notice)),
  refusalText: (text) => refusalZh(text),
  warning: (notice) => `[gitgator] ${renderGatewayNoticeZh(notice)}\n`,
  chainIssue: renderChainIssueZh,
  gatewayCheck: renderGatewayCheckZh,
  helperMessage: renderHelperMessageZh,
  sudoersNote: (user) =>
    `${user} 只能免密调用网关的推送入口、只读自检与可见性查询（gitgator install 生成）`,

  configIssue(issue: ConfigIssue): string {
    switch (issue.code) {
      case 'malformedLine': {
        return `${CONFIG_FILE} 第 ${issue.line} 行不是 key = value：${issue.text}`;
      }
      case 'unknownKey': {
        return `${CONFIG_FILE} 第 ${issue.line} 行的键 ${issue.key} 不认识`;
      }
      case 'invalidValue': {
        return `${CONFIG_FILE} 第 ${issue.line} 行 ${issue.key} 的值不合格：${issue.value}`;
      }
      case 'missingRequired': {
        return `${CONFIG_FILE} 缺必填键：${issue.keys.join('、')}`;
      }
      case 'loginNotOwner': {
        return `login ${issue.login} 不在 owners 里`;
      }
      case 'passHostMatchesGithub': {
        return `pass_hosts 的 ${issue.pattern} 会匹配 github.com：GitHub 只能经网关`;
      }
      case 'canaryOwnerNotListed': {
        return `canary ${issue.canary} 的 owner 不在 owners 里`;
      }
      case 'duplicateCanaryOwner': {
        return `owner ${issue.owner} 配了不止一个 canary`;
      }
      case 'gitlabHostUnknown': {
        return `${issue.key} 里的 ${issue.pattern}：主机不在 gitlab_hosts 里，这条规则永远不会生效`;
      }
    }
  },

  refuseReason(reason: RefuseReason): string {
    switch (reason.code) {
      case 'unparseable': {
        return `认不出的推送地址：${reason.url}`;
      }
      case 'invalidGithubPath': {
        return `认不出的 GitHub 仓：${reason.url}`;
      }
      case 'invalidGitlabPath': {
        return `认不出的 GitLab 项目：${reason.url}`;
      }
      case 'siblingRemoteRefused': {
        return `本仓还有 ${reason.host} 的 remote（${reason.remote}），按 refuse_remote_hosts 拒推 GitHub；确需推送就删掉那个 remote，或从 ${CONFIG_FILE} 的 refuse_remote_hosts 去掉 ${reason.host}`;
      }
      case 'ownerNotAllowed': {
        return `${reason.owner} 不在 owners：gitGator 只经网关写 owners 里的 GitHub 仓；要写它的仓就在 ${CONFIG_FILE} 的 owners 加上它`;
      }
      case 'sshCommandUnsafe': {
        return `${reason.source} 的 SSH 命令带引号或 shell 元字符：核不了 ${reason.host} 的实际目的地，不放行`;
      }
      case 'sshCommandNotSsh': {
        return `${reason.source} 的 SSH 命令不是 ssh，核不了 ${reason.host} 的实际目的地，不放行`;
      }
      case 'sshUnresolved': {
        return `ssh -G 解析不出 ${reason.host} 的实际目的地，不放行`;
      }
      case 'sshAliasToGithub': {
        return `${reason.host} 经 SSH 配置实际连到 ${reason.destination}：GitHub 只经网关，不能走放行分支`;
      }
      case 'sshAliasToGitlab': {
        return `${reason.host} 经 SSH 配置实际连到 ${reason.destination}：gitlab_hosts 里的主机只经网关，不能走放行分支`;
      }
      case 'hostNotAllowed': {
        return `${reason.host} 不在放行名单：要放行就在 ${CONFIG_FILE} 的 pass_hosts 加上它`;
      }
    }
  },
};
