import {
  isPreReceiveNotice,
  type GatewayNotice,
  type PreReceiveNotice,
  type ScanVerdict,
  type ServeNotice,
} from '../domain/gateway-notice.ts';
import type { GitlabRuleIssue } from '../domain/gitlab.ts';
import type { LeaseIssue } from '../domain/receive.ts';
import type { TargetIssue } from '../domain/gateway-target.ts';

import { renderScanVerdict, type ScanVerdictWords } from './scan-verdict.ts';

const SCAN_WORDS: ScanVerdictWords = {
  summary: (repository, count) => `拦截：推往 ${repository} 的内容命中 ${String(count)} 处敏感规则`,
  visibility: {
    private: '仓可见性：私有（只查密钥格式）',
    public: '仓可见性：公开',
    unknown:
      '仓可见性：未能确认（GitHub API 重试 3 次仍失败），按公开处理。网络恢复后重推会重新查询。',
  },
  lfsUnreadable: (sha256) => `本地没有 LFS 对象 ${sha256}，无法检查`,
  more: (count) => `…另有 ${String(count)} 处`,
  allowHint:
    '确认是误报：在你的仓里跑下面的命令登记（会显示差异并给出 activate 命令），或改内容后重推',
  noAllowHint: '命中在提交说明、文件名或 ref 名里，allow 放不了：改掉后重推',
};

export function renderGatewayNoticeZh(notice: GatewayNotice): string {
  return isPreReceiveNotice(notice) ? renderPreReceiveZh(notice) : renderServeZh(notice);
}

function renderServeZh(notice: ServeNotice): string {
  switch (notice.code) {
    case 'usageCheck': {
      return 'check 不收参数';
    }
    case 'usageRepository': {
      return `${notice.mode} 只收一个仓标识`;
    }
    case 'unknownMode': {
      return `未知模式 ${notice.mode}（网关只认 receive / check / visibility）`;
    }
    case 'target': {
      return renderTarget(notice.issue);
    }
    case 'chainFailed': {
      return '执行链校验未过（跑 gitgator doctor 看明细）';
    }
    case 'partMissing': {
      return `网关部件缺失或为空：${notice.part}`;
    }
    case 'cacheRootIsLink': {
      return `网关缓存根 ${notice.path} 是链接，未推送`;
    }
    case 'cacheUnavailable': {
      return '网关缓存目录不可用';
    }
    case 'cachePathUnexpected': {
      return `缓存仓路径不是预期位置（链接或解析到别处）：${notice.raw}`;
    }
    case 'cacheInitFailed': {
      return `建网关缓存仓 ${notice.slug} 失败`;
    }
    case 'hooksNotPinned': {
      return `${notice.repository} 的 core.hooksPath 未钉到 ${notice.hooks}`;
    }
    case 'refreshFailed': {
      return `从 ${notice.upstream} 刷新 ${notice.slug} 的缓存失败（网络？仓不存在？令牌无权？），未推送`;
    }
    case 'gitlabTokenMissing': {
      return `网关凭据文件 ${notice.file} 里没有 ${notice.host} 的写令牌：按 manual「GitLab」节放好令牌后再推`;
    }
    case 'upstreamClearFailed': {
      return `清 ${notice.slug} 的 refs/upstream 失败，未推送`;
    }
    case 'forkLookupFailed': {
      return `查 ${notice.slug} 是否 fork 没拿到 200（${notice.status}）：本次不豁免上游提交的身份校验`;
    }
    case 'forkFetchFailed': {
      return `取 fork 上游 ${notice.parent} 失败：本次不豁免上游提交的身份校验`;
    }
  }
}

function renderPreReceiveZh(notice: PreReceiveNotice): string {
  switch (notice.code) {
    case 'slugMissing': {
      return '没拿到网关入口传下的仓标识：只经网关入口推送';
    }
    case 'wrongRepository': {
      return `当前仓不是 ${notice.slug} 的网关缓存仓`;
    }
    case 'receiveInputInvalid': {
      return 'receive 输入格式异常';
    }
    case 'snapshotFailed': {
      return `读不到 ${notice.upstream} 上 ${notice.slug} 的 refs，未转推`;
    }
    case 'lease': {
      return renderLease(notice.issue, notice.upstream);
    }
    case 'gitlabRule': {
      return renderGitlabRule(notice.issue);
    }
    case 'identityLogFailed': {
      return `查 ${notice.ref} 的新提交失败，未推送`;
    }
    case 'identityMismatch': {
      return `${notice.ref} 有提交的 author / committer 不是 ${notice.wanted}：\n${notice.lines.join('\n')}\n  修正：git config user.name / user.email 设好后 git rebase -r --exec "git commit --amend --no-edit --reset-author" <基点>`;
    }
    case 'policyUnreadable': {
      return `读不到网关规则文件 ${notice.file}`;
    }
    case 'keywordEmpty': {
      return `关键字表第 ${String(notice.line)} 行：word: 后面是空的，写成 word:<词>`;
    }
    case 'allowColumns': {
      return `allow 第 ${String(notice.line)} 行要三列：<仓> <路径通配> <规则通配>`;
    }
    case 'unexpectedError': {
      return `网关内部出错，按拦截处理：${notice.detail}`;
    }
    case 'scanBlocked': {
      return renderScan(notice.verdict);
    }
    case 'upstreamRejected': {
      return `${notice.upstream} 拒收，${notice.upstream} 与网关都未更新：\n${notice.output}`;
    }
    case 'readbackFailed': {
      return '转推结果未知（读回也失败）：稍后 git fetch 核对，不要直接重推';
    }
    case 'forwardUnknown': {
      return `转推结果未知（${notice.upstream} 当前与目标不一致，原请求可能稍后生效）：稍后 git fetch 核对，不要直接重推\n${notice.output}`;
    }
  }
}

function renderTarget(issue: TargetIssue): string {
  switch (issue.code) {
    case 'unrecognized': {
      return `认不出的仓标识：${issue.raw}`;
    }
    case 'ownerNotAllowed': {
      return `${issue.owner} 不在 owners：网关按已激活的策略判（来自 ~/.config/gitgator/config 的 owners）；加上它后跑 gitgator update 生效`;
    }
  }
}

function renderGitlabRule(issue: GitlabRuleIssue): string {
  switch (issue.code) {
    case 'tagRefused': {
      return `${issue.project} 在 deny_tags 里，网关不推 tag（${issue.ref}）：tag 在 GitLab 页面上建，或经你自己的凭据推`;
    }
    case 'autoMergeRefused': {
      return `${issue.project} 不在 allow_auto_merge 里，不接受 push option ${issue.option.trim()}：去掉它再推，合并在 GitLab 页面上点`;
    }
  }
}

function renderLease(issue: LeaseIssue, upstream: string): string {
  switch (issue.code) {
    case 'refAlreadyExists': {
      return `${issue.ref} 在 ${upstream} 上已存在（${issue.current.slice(0, 8)}），网关缓存落后：先停下当前操作，git pull --rebase 后再推`;
    }
    case 'staleBase': {
      return `${issue.ref} 在 ${upstream} 上是 ${issue.current ?? '（不存在）'}，不是你基于的 ${issue.base.slice(0, 8)}：先停下当前操作，git pull --rebase 后再推`;
    }
  }
}

function renderScan(verdict: ScanVerdict): string {
  return renderScanVerdict(verdict, SCAN_WORDS);
}
