// admin 面中文文案：每条 = 原因 + 下一步（可复制的 gitgator 命令）。措辞移植旧版 bash 实现的中文文案。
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
import { ZH } from './zh.ts';

const CONFIG_FILE = '~/.config/gitgator/config';
const GH_READ_COMMANDS =
  'api（只 GET）、search、repo view|list、issue list|view、pr list|view|diff|checks、release list|view';
const TOKENS_PAGE = 'https://github.com/settings/tokens';

function next(text: string, command: string): string {
  return `${text}。下一步：${command}`;
}

function status(value: number | 'network'): string {
  return value === 'network' ? '网络不通' : `HTTP ${String(value)}`;
}

function tokenIssue(issue: TokenIssue): string {
  if (issue.code === 'tokenFormat') {
    return next('粘贴的不是 GitHub classic PAT 格式', '重新签发后重跑同一条命令');
  }
  const { verdict } = issue;
  switch (verdict.reason) {
    case 'status': {
      return next(
        `这枚 PAT 认证失败（GET /user ${status(verdict.status)}）`,
        '换一枚有效的 PAT 重跑',
      );
    }
    case 'scopes': {
      return next(
        `scope 不是恰好 repo, workflow（实际：${verdict.scopes ?? '无'}）`,
        `到 ${TOKENS_PAGE} 重签，只勾这两项`,
      );
    }
    case 'login': {
      return next(
        `这枚 PAT 属于 ${verdict.login ?? '未知账号'}，不是 config 里的 login`,
        '用 login 本人的账号签发',
      );
    }
  }
}

function canaryIssue(issue: CanaryIssue): string {
  switch (issue.code) {
    case 'canaryNotPrivate': {
      return next(
        `canary ${issue.canary} 是公开仓：canary 必须私有`,
        `在 ${CONFIG_FILE} 改用私有仓，或删掉 canary 行让安装新建`,
      );
    }
    case 'canaryLookupFailed': {
      return next(
        `查 canary ${issue.canary} 失败（${status(issue.status)}）`,
        '网络恢复后 gitgator install 5',
      );
    }
    case 'canaryCreateFailed': {
      return next(
        `建私有 canary ${issue.canary} 失败（${status(issue.status)}）`,
        '确认 PAT 对这个 owner 有建仓权限后 gitgator install 5',
      );
    }
    case 'canaryNamesExhausted': {
      return next(
        `${issue.owner} 下 gitgator-canary 系列的名字都被占了`,
        `在 ${CONFIG_FILE} 手动写一个 canary`,
      );
    }
  }
}

function gateIssue(issue: GateIssue): string {
  switch (issue.code) {
    case 'gateSecretPassed': {
      return next(
        `密钥门：经网关推 ${issue.canary} 的假密钥被放行了`,
        '网关扫描没生效，先跑 gitgator doctor',
      );
    }
    case 'gateSecretNotScanned': {
      return next(
        `密钥门：推 ${issue.canary} 被拒，但不是网关扫描器拒的：${issue.output}`,
        '按输出处理后 gitgator install 5',
      );
    }
    case 'gateWorkflowFailed': {
      return next(
        `workflow 门：workflow 文件转推 ${issue.canary} 失败（PAT 缺 workflow scope？）：${issue.output}`,
        '重签带 workflow 的 PAT 后 gitgator rotate',
      );
    }
  }
}

function probeOutcome(result: ProbeChannelResult): string {
  const channel = result.channel.toUpperCase();
  switch (result.outcome) {
    case 'ok': {
      return `${result.owner} ${channel}：能写`;
    }
    case 'no': {
      return `${result.owner} ${channel}：被拒`;
    }
    case 'info': {
      return `${result.owner} ${channel}：没有可试的凭据`;
    }
    case 'other': {
      return `${result.owner} ${channel}：结果认不出`;
    }
    case 'ratelimit': {
      return `${result.owner} ${channel}：API 限流，没判出来`;
    }
  }
}

function detailedSubject(subject: DetailedCheckSubject): string {
  switch (subject.key) {
    case 'previousStage': {
      return `第 ${String(subject.stage)} 步已完成`;
    }
    case 'stageMarker': {
      return `写第 ${String(subject.stage)} 步完成标记`;
    }
    case 'canaryPush': {
      return `经网关推送 canary ${subject.canary}`;
    }
    case 'gateSecretBlocked': {
      return `闸门：含密钥的推送被网关扫描器拦下（${subject.canary}）`;
    }
    case 'invokerName': {
      return `账号短名 ${subject.user} 可写进 sudoers`;
    }
    case 'entryInstalled': {
      return `固定入口已就位：${subject.entry}`;
    }
    case 'gatewayHome': {
      return `网关账号家目录归属正确：${subject.home}`;
    }
    case 'sudoers': {
      return `sudoers 规则写入并通过 visudo 校验：${subject.file}`;
    }
    case 'logDirectory': {
      return `推送日志目录就绪：${subject.path}`;
    }
    case 'userConfig': {
      return `配置可读且有效：${subject.file}`;
    }
    case 'gateWorkflowPushed': {
      return `闸门：workflow 文件能推上去（写令牌带 workflow 权限，${subject.canary}）`;
    }
    case 'probeMarker': {
      return `探测标记存在：${subject.marker}`;
    }
    case 'gitconfigBackup': {
      return `备份 gitconfig（只首次）：${subject.file}`;
    }
    case 'gateClone': {
      return `闸门：全新克隆 canary ${subject.canary}`;
    }
    case 'gatePush': {
      return `闸门：全新克隆不加参数的正常推送经网关成功（${subject.canary}）`;
    }
    case 'readGate': {
      return `只读令牌能读 ${subject.owner} 的 canary`;
    }
    case 'localRepositories': {
      return `扫描本地仓：找到 ${String(subject.count)} 个`;
    }
    case 'remoteRoutes': {
      return `推送目的地都经网关：核了 ${String(subject.count)} 条`;
    }
    case 'scanRoot': {
      return `扫描根目录存在：${subject.path}`;
    }
    case 'commitIdentity': {
      return `有 GitHub remote 的仓提交身份等于网关身份：核了 ${String(subject.count)} 个仓`;
    }
  }
}

const PLAIN_SUBJECTS: Readonly<Record<PlainCheckKey, string>> = {
  gatewayAccount: '网关账号 gitgator 就绪',
  credentialHelper: '网关账号的 git 凭据助手已配置',
  writeToken: '写令牌已登记并可用',
  canaries: '各 owner 的 canary 仓就绪',
  readRoute: '全局只读路由已开',
  canaryPerOwner: '每个 owner 都配了 canary',
  ghLogout: '退出 gh 登录（尽力而为）',
  loginCanary: '配置里有 login 名下的 canary',
  helperLinks: 'PATH 上的命令链接就绪',
  pushRoute: '全局 pushInsteadOf 四条齐全（读回核对）',
  gatewaySelfCheck: '网关自检',
  installSteps: '安装第 4–7 步都做完',
  legacyInstall: '固定入口不是旧版安装',
  legacySnapshots: '没有旧版 add 接入的仓',
  probeDeny: 'deny 探测：直连 GitHub 的写被拒',
  gatewayLog: '近 7 天的推送都有网关日志',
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
      `本地仓枚举出错（不按空结果算通过）：${repository} ${error}`.trim(),
      '修好后 gitgator doctor',
    );
  }
  return next(
    `未经 gitGator：${repository}（${detail(finding, 'remote')} → ${detail(finding, 'url')}，分流 ${detail(finding, 'route')}）`,
    `把推送地址改成普通 url（不写显式 pushurl），或把 host 加进 ${CONFIG_FILE} 的 pass_hosts`,
  );
}

const UNINSTALL_REASONS: Readonly<Record<string, string>> = {
  absent: '不在',
  own: '是 gitGator 的',
  foreign: '不是 gitGator 建的，不碰',
  foreignAccount: '同名账号不是 gitGator 建的，不碰',
  foreignEntries: '里面有不是 gitGator 的东西，留着',
  unreadable: '读不到，需 root 才能确认',
  notOwnHelper: 'credential helper 不是本工具，不动',
  unchanged: '已是安装前的值',
  userChanged: '安装后你改过，不动（安装前的值记在快照里）',
  snapshotUnreadable: '快照里认不出这个键，不还原，快照留着',
  originallyAbsent: '安装前没有，删掉',
  noSnapshots: '没有拉取三键的记录',
  readRouteKept: '有键安装后你改过、没还原：快照留着自己对照',
  readRouteSnapshots: '拉取三键的记录，还原完删掉',
  dryRun: 'dry-run 不吊销；真跑时先提示你到网页删、再逐个核 401',
  notRevoked: `写 PAT 仍有效或核不了，什么都没删：到 ${TOKENS_PAGE} 删掉名为 gitgator 的 PAT 后重跑 gitgator uninstall`,
  none: '本机没有它的认证头，无从核对：到网页确认名为 gitgator 的 PAT 已删',
  revoked: 'GitHub 上已吊销（401）',
  createdByInstall: '安装前没有这个文件，去掉 gitGator 的键后已空',
  notEmptyOrPreexisting: '安装前就有，或里面有你另加的内容，留着',
  gitconfigPresent: '安装前没有 gitconfig，现在有你另加的内容，标记留着',
  gitconfigAbsent: 'gitconfig 已不在，标记删掉',
  matchesGitconfig: '与恢复后的 gitconfig 一致',
  gitconfigChanged: '与恢复后的 gitconfig 不同（安装后你另有改动），留着自己对照',
  neededForRerun: '有项没删成，留着供重跑 gitgator uninstall',
  legacyLayout: '旧版安装目录',
  legacySnapshots: '还有旧版 add 的仓快照，整个状态目录留给旧版卸载处理',
  remainOnGithub: 'GitHub 上的 canary 仓不自动删，要删自己去网页删',
  notADirectory: '不是目录，不经它删',
  accountNotDeleted: '账号没删掉，家目录留着',
  purge: '--purge：删掉',
  noPurge: '你的配置留着（要删加 --purge）',
};

const ACTIONS: Readonly<Record<UninstallReportRow['action'], string>> = {
  delete: '删除',
  restore: '还原',
  keep: '保留',
  skip: '跳过',
  fail: '失败',
};

function uninstallReason(row: UninstallReportRow): string {
  const known = UNINSTALL_REASONS[row.reason];
  if (known !== undefined) {
    return known;
  }
  const count = /^(own|original):(\d+)$/.exec(row.reason);
  if (count !== null) {
    return count[1] === 'own'
      ? `删 gitGator 写的 ${count[2] ?? ''} 条值`
      : `还原成安装前的 ${count[2] ?? ''} 条值`;
  }
  // 失败行的原因是错误信息原文；其余认不出的原因是代码漏了文案
  return row.action === 'fail' ? row.reason : `${row.reason}（未收录的原因，请报 bug）`;
}

function hasItems(items: readonly unknown[] | undefined): items is readonly unknown[] {
  return items !== undefined && items.length > 0;
}

function list(items: readonly string[] | undefined): string {
  return hasItems(items) ? items.join('、') : '无';
}

function when(isShown: boolean | undefined, text: string): string | undefined {
  return isShown === true ? text : undefined;
}

/** 首行 + 缩进的附注（undefined 的附注不出现） */
function withNotes(head: string, notes: readonly (string | undefined)[]): string {
  const shown = notes.filter((note) => note !== undefined).map((note) => `  ${note}`);
  return [head, ...shown].join('\n');
}

type FlowMessage = Extract<InstallMessage, { key: `flow.${string}` | `dryRun.${string}` }>;

function position(at: InstallPosition): string {
  return `[${String(at.index)}/${String(at.total)}]`;
}

/** install 编排自己的进度、确认与停下原因（从 installMessage 分出，单个 switch 不超 30 支） */
function flowMessage(message: FlowMessage): string {
  switch (message.key) {
    case 'flow.stepStart': {
      return `${position(message)} 第 ${String(message.step)} 步`;
    }
    case 'flow.stepDone': {
      return `${position(message)} 第 ${String(message.step)} 步完成`;
    }
    case 'flow.stepSkipped': {
      return `${position(message)} 第 ${String(message.step)} 步之前已完成，跳过（要重跑：gitgator install ${String(message.step)}）`;
    }
    case 'flow.confirm': {
      return `执行第 ${String(message.step)} 步？`;
    }
    case 'flow.cancelled': {
      return next(
        `第 ${String(message.step)} 步没执行（你选了不继续）`,
        `gitgator install ${String(message.step)}`,
      );
    }
    case 'flow.writeToken': {
      return '粘贴刚生成的写令牌（输入不显示，粘贴后剪贴板会清空）';
    }
    case 'flow.tokenNotGiven': {
      return next('没有收到写令牌，第 5 步没执行', 'gitgator install 5');
    }
    case 'flow.revoked': {
      return '上面打开的页面里，旧的写凭据都撤完了？';
    }
    case 'flow.retryProbeDeny': {
      return '撤完后重新检查一次（gitgator probe deny）？';
    }
    case 'dryRun.planned': {
      return `将执行 ${message.words.join(' ')}`;
    }
    case 'dryRun.unseen': {
      const detail = message.detail === undefined ? '' : `：${message.detail}`;
      return `看不到（只有 root 或网关账号读得到）${message.words.join(' ')}${detail}`;
    }
    case 'dryRun.undecidable': {
      const detail = message.detail === undefined ? '' : `（预演里的结果：${message.detail}）`;
      return `判不了（结论取决于预演里只记没做的动作，要真跑才知道）${message.words.join(' ')}${detail}`;
    }
  }
}

export const ADMIN_ZH: AdminTexts = {
  stepFourIssue(issue: StepFourIssue): string {
    switch (issue.code) {
      case 'badInvoker': {
        return next(`${issue.user} 不是能用的本机账号`, '用你自己的账号跑 gitgator install 4');
      }
      case 'entryMissing': {
        return next(`网关入口 ${issue.entry} 不在`, '先跑 gitgator update 装好网关');
      }
      case 'foreignAccount': {
        return next(
          '已有同名用户 gitgator，但不是本工具建的，不复用',
          '确认归属、自己处理后 gitgator install 4',
        );
      }
      case 'homeExists': {
        return next(
          `家目录 ${issue.home} 已存在，不接管`,
          '确认归属、自己处理后 gitgator install 4',
        );
      }
      case 'noFreeUniqueId': {
        return next('UID 400–499 没有空闲的了', '腾出一个系统 UID 后 gitgator install 4');
      }
      case 'attributeMismatch': {
        return next(
          `建 gitgator 账号后读回 ${issue.key} 与写入的不一致`,
          '检查 dscl 后 gitgator install 4',
        );
      }
      case 'homeUnexpected': {
        return next(
          `${issue.home} 不是 gitgator 所有、权限 700 的真目录`,
          '确认归属、修好后 gitgator install 4',
        );
      }
      case 'foreignSudoers': {
        return next(
          `${issue.file} 首行不是 gitGator 的标记，不是 install 生成的，不覆盖`,
          '确认归属、自己处理后 gitgator install 4',
        );
      }
      case 'sudoersInvalid': {
        return next(`生成的 sudoers 没过 visudo 校验：${issue.detail}`, '请报 bug');
      }
      case 'credentialHelperFailed': {
        return next(
          `给 gitgator 配 credential.helper 失败：${issue.detail}`,
          '修好后 gitgator install 4',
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
        return next('先完成第 4 步', 'gitgator install 4');
      }
      case 'configUnreadable': {
        return next(`读不了 ${issue.file}`, '照本仓 examples/config 写好后 gitgator install 5');
      }
      case 'configInvalid': {
        return next(`${issue.file} 不合格`, 'gitgator doctor 看具体哪一行');
      }
      case 'homeUnexpected': {
        return next(`${issue.home} 不是预期的网关家目录`, 'gitgator install 4');
      }
      case 'tokenRequired': {
        return next('第一次登记写 PAT 要粘贴一枚', 'gitgator install 5');
      }
      case 'headerUnreadable': {
        return next('已登记的写 PAT 认证头读不了', 'gitgator rotate 重新登记');
      }
      case 'configWriteFailed': {
        return next(
          `把新建的 canary 写回 ${issue.file} 失败`,
          '修好权限后 gitgator install 5（已建的仓会复用）',
        );
      }
      case 'canaryPushFailed': {
        return next(
          `经网关写 ${issue.canary} 失败：${issue.output}`,
          '按输出处理后 gitgator install 5',
        );
      }
    }
  },

  stepSixIssue(issue: StepSixIssue): string {
    switch (issue.code) {
      case 'stageFiveMissing': {
        return next('先完成第 5 步', 'gitgator install 5');
      }
      case 'probeAllowMissing': {
        return next('撤权前要先做正控', 'gitgator probe allow');
      }
      case 'readRouteOff': {
        return next('只读令牌与拉取配置还没装', 'gitgator read-token');
      }
      case 'canaryMissing': {
        return next(`config 的 canary 没有 ${issue.owner}`, 'gitgator install 5');
      }
      case 'canaryPushFailed': {
        return next(
          `撤权后经网关写 ${issue.canary} 失败（网关凭据被误撤？）：${issue.detail}`,
          'gitgator rotate 换一枚写 PAT',
        );
      }
    }
  },

  stepSevenIssue(issue: StepSevenIssue): string {
    switch (issue.code) {
      case 'stageSixMissing': {
        return next('先完成第 6 步', 'gitgator install 6');
      }
      case 'probeDenyMissing': {
        return next('撤权后要先做负验收', 'gitgator probe deny');
      }
      case 'configUnreadable': {
        return next(`读不了 ${CONFIG_FILE}`, '修好后 gitgator install 7');
      }
      case 'loginCanaryMissing': {
        return next('config 里没有 login 本人的 canary', 'gitgator install 5');
      }
      case 'foreignHelperLink': {
        return next(
          `${issue.path} 已存在且不是 gitGator 的链接`,
          '确认归属、自己处理后 gitgator install 7',
        );
      }
      case 'backupFailed': {
        return next(`备份 gitconfig 失败，未改：${issue.detail}`, '修好后 gitgator install 7');
      }
      case 'routeNotOn': {
        return next('写全局 pushInsteadOf 后读回不一致', '看 ~/.gitconfig 后 gitgator install 7');
      }
      case 'gateFailed': {
        const what = {
          clone: '新 clone canary 失败',
          push: '直接 push 干净提交没成功',
          secretAccepted: '推假密钥竟然成功了',
          scanMarkMissing: '推假密钥被拒，但不是网关扫描器拒的',
        }[issue.step];
        return next(`新 clone 闸门：${what}：${issue.detail}`, '按输出处理后 gitgator install 7');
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
        return next(`读不了 ${issue.file}`, '修好后 gitgator rotate');
      }
      case 'configInvalid': {
        return next(`${issue.file} 不合格`, 'gitgator doctor 看具体哪一行');
      }
      case 'noCanaryState': {
        return next('没有第 5 步登记的 canary', 'gitgator install 5');
      }
      case 'homeUnexpected': {
        return next(`${issue.home} 不是预期的网关家目录`, 'gitgator install 4');
      }
      case 'canaryNotOwnPrivate': {
        return next(
          `登记的 canary ${issue.canary} 现在不是 login 本人的私有仓，未替换`,
          '把 canary 改回私有或重跑 gitgator install 5',
        );
      }
      case 'directPushFailed': {
        return next(
          `新 PAT 写 canary ${issue.canary} 失败，未替换：${issue.output}`,
          '换一枚 PAT 后 gitgator rotate',
        );
      }
      case 'switchFailed': {
        return next(
          `换凭据停在 ${issue.step} 这一步`,
          'gitgator doctor 看网关状态后再 gitgator rotate',
        );
      }
    }
  },

  ghReadIssue(issue: GhReadIssue): string {
    switch (issue.code) {
      case 'ghr.ownerValueMissing': {
        return next('--owner 后面要跟 owner', 'gh-read --owner <owner> <子命令…>');
      }
      case 'ghr.apiWriteFlag': {
        return next(
          `gh-read 的 api 只允许 GET，不收 ${issue.flag}`,
          `去掉 ${issue.flag} 再跑；写操作不经 gh-read`,
        );
      }
      case 'ghr.notReadOnly': {
        return next(
          `不在只读清单：${issue.command} ${issue.subcommand}`.trimEnd(),
          `gh-read 只收 ${GH_READ_COMMANDS}`,
        );
      }
      case 'ghr.noOrigin': {
        return next('当前目录没有 origin，定不了 owner', 'gh-read --owner <owner> <子命令…>');
      }
      case 'ghr.originNotGithub': {
        return next('origin 不是 GitHub 仓，定不了 owner', 'gh-read --owner <owner> <子命令…>');
      }
      case 'ghr.configUnreadable': {
        return next(`读不出 ${issue.config}`, 'gitgator doctor');
      }
      case 'ghr.ownerNotConfigured': {
        return next(
          `${issue.owner} 不在 ${issue.config} 的 owners 里`,
          `在 ${issue.config} 的 owners 加上 ${issue.owner}，再跑 gitgator read-token`,
        );
      }
      case 'ghr.tokenMissing': {
        return next(
          `Keychain 里没有 ${issue.owner} 的只读令牌（gitgator-gh-read/${issue.owner}）`,
          'gitgator read-token',
        );
      }
      case 'ghr.ghMissing': {
        return next('找不到 gh 命令', 'brew install gh');
      }
    }
  },

  readTokenIssue(issue: ReadTokenIssue): string {
    switch (issue.code) {
      case 'stageFiveMissing': {
        return next('先完成第 5 步（私有 canary 由它建）', 'gitgator install 5');
      }
      case 'readRouteFailed': {
        return next(
          '往 ~/.gitconfig 写拉取配置后读回不一致',
          '看 ~/.gitconfig 后 gitgator read-token',
        );
      }
      case 'tokenNotGiven': {
        return next(`没有粘贴 ${issue.owner} 的只读令牌`, 'gitgator read-token');
      }
      case 'badTokenFormat': {
        return next(
          `${issue.owner} 的只读令牌不是 fine-grained（要 github_pat_ 开头）`,
          '按打开的签发页重签后 gitgator read-token',
        );
      }
      case 'readGateFailed': {
        return ADMIN_ZH.readGate(issue.owner, issue.verdict);
      }
      case 'keychainWriteFailed': {
        return next(
          `把 ${issue.owner} 的只读令牌写进 Keychain 失败`,
          '解锁钥匙串后 gitgator read-token',
        );
      }
      case 'keychainMismatch': {
        return next(`${issue.owner} 的只读令牌写进 Keychain 后读回不一致`, 'gitgator read-token');
      }
    }
  },

  probeIssue(issue: ProbeIssue): string {
    switch (issue.code) {
      case 'canaryMissing': {
        return next(`config 的 canary 没有 ${issue.owner}`, 'gitgator install 5');
      }
      case 'probeFailed': {
        const lines = issue.results.map((result) => `  ${probeOutcome(result)}`).join('\n');
        return `probe 未通过，按下面逐条处理后重跑同一条 probe：\n${lines}`;
      }
      case 'readGateFailed': {
        return ADMIN_ZH.readGate(issue.owner, issue.verdict);
      }
      case 'canaryPushFailed': {
        return next(
          `负验收未过：经网关写 ${issue.canary} 失败：${issue.detail}`,
          'gitgator doctor',
        );
      }
    }
  },

  updateIssue(issue: UpdateIssue): string {
    switch (issue.code) {
      case 'keywordsEmpty': {
        return next(
          'keywords 一条规则都没有',
          '编辑 ~/.config/gitgator/keywords 后 gitgator update',
        );
      }
      case 'keywordWordEmpty': {
        return next(
          `keywords 第 ${String(issue.line)} 行 word: 后面是空的`,
          '改好后 gitgator update',
        );
      }
      case 'badRevision': {
        return next(`${issue.revision} 不是本仓的提交`, '给一个存在的提交或分支');
      }
      case 'archiveFailed': {
        return next(`导出本仓代码失败：${issue.detail}`, '确认本仓完整后 gitgator update');
      }
      case 'configMissing': {
        return next(`缺配置 ${issue.path}`, '照本仓 examples/config 写一份后 gitgator update');
      }
      case 'configInvalid': {
        return next(
          issue.issues.map((each) => ZH.configIssue(each)).join('；'),
          '改好后 gitgator update',
        );
      }
      case 'policyFileMissing': {
        return next(`缺规则文件 ${issue.path}`, '照本仓 examples 补上后 gitgator update');
      }
      case 'nodeChecksum': {
        return next(`下载的 node 与钉死的校验值不符：${issue.url}`, '换个网络后 gitgator update');
      }
      case 'packageInfoInvalid': {
        return next(
          `${issue.path} 缺失或不是合格的发布信息`,
          'npm i -g gitgator 重装后 gitgator update',
        );
      }
      case 'packageNotPublished': {
        return next(`npm 上没有 gitgator ${issue.version}`, 'npm i -g gitgator 后 gitgator update');
      }
      case 'packageRegistry': {
        return next(`取不到 npm 上的 gitgator 包：${issue.detail}`, '换个网络后 gitgator update');
      }
      case 'packageIntegrity': {
        return next(
          `下载的 gitgator ${issue.version} 与 npm 登记的完整性值不符，没有导出`,
          '换个网络后 gitgator update；仍不符就别装，去仓库提 issue',
        );
      }
    }
  },

  activateIssue(issue: ActivateIssue): string {
    switch (issue.code) {
      case 'rulesOnlyCodeChanged': {
        return next(
          `改规则只许变 policy/，但这些代码文件也变了：${issue.paths.join('、')}`,
          '升级代码请用 gitgator update',
        );
      }
      case 'rulesOnlyNothingInstalled': {
        return next(`${issue.entry} 还没装网关，没有可比对的已装版本`, 'gitgator install');
      }
      case 'badCommit': {
        return next(`${issue.commit} 不是完整的提交 SHA`, '重跑 gitgator update');
      }
      case 'badHash': {
        return next(`${issue.hash} 不是 16 位清单哈希`, '重跑 gitgator update');
      }
      case 'stagingNotAbsolute': {
        return next(`暂存目录 ${issue.staging} 不是绝对路径`, '重跑 gitgator update');
      }
      case 'stagingUnreadable': {
        return next(`读不了暂存目录 ${issue.staging}`, '重跑 gitgator update');
      }
      case 'stagingIrregular': {
        return next(`暂存目录里的 ${issue.path} 是链接或特殊文件，拒绝`, '重跑 gitgator update');
      }
      case 'hashMismatch': {
        return next(
          `暂存内容的清单哈希 ${issue.actual} 与你确认的 ${issue.expected} 不同：确认之后被改过`,
          '重跑 gitgator update',
        );
      }
      case 'nodeChecksum': {
        return next('暂存的 node 下载包与钉死的校验值不符', '重跑 gitgator update');
      }
      case 'nodeExtractFailed': {
        return next(`解出 node 失败：${issue.detail}`, '重跑 gitgator update');
      }
      case 'candidateRejected': {
        return next(
          `新版本的执行链校验没过：${issue.lines.join('；')}`,
          '入口没动；按提示处理后重跑 gitgator update',
        );
      }
      case 'entryIsFile': {
        return next(`${issue.entry} 是普通文件，不是目录或链接`, '确认归属、自己处理后重跑');
      }
    }
  },

  readGate(owner: string, verdict: FailedReadGate): string {
    switch (verdict.reason) {
      case 'noCanary': {
        return next(`config 的 canary 没有 ${owner}`, 'gitgator install 5');
      }
      case 'noToken': {
        return next(`Keychain 没有 ${owner} 的只读令牌`, 'gitgator read-token');
      }
      case 'notFineGrained': {
        return next(
          `${owner} 的只读令牌不是 fine-grained（要 github_pat_ 开头）`,
          '到网页删掉这枚，gitgator read-token 重签',
        );
      }
      case 'readFailed': {
        return next(
          `${owner} 的只读令牌读不到私有 canary（${status(verdict.status)}）：签发时 Repository access 要选 All repositories、Contents 给 Read-only`,
          'gitgator read-token',
        );
      }
      case 'notPrivate': {
        return next(
          `${owner} 的 canary 不是私有仓，验不出只读令牌能否读私有仓`,
          '把 canary 改回私有后 gitgator read-token',
        );
      }
      case 'expiryBad': {
        return next(`${owner} 的只读令牌到期头认不出，按未通过处理`, 'gitgator read-token 重签');
      }
      case 'expired': {
        return next(`${owner} 的只读令牌已过期`, 'gitgator read-token 续签');
      }
      case 'apiWritable': {
        return next(
          `${owner} 的只读令牌 API 写 canary 得 ${status(verdict.status)}，不是 403`,
          '到网页删掉这枚重签（Contents 只给 Read-only）',
        );
      }
      case 'gitWritable': {
        return next(
          `${owner} 的只读令牌能 git 写 canary`,
          '到网页删掉这枚，gitgator read-token 重签',
        );
      }
      case 'gitUnexpected': {
        return next(
          `${owner} 的只读令牌 git 写 canary 的拒绝不像权限拒绝`,
          '检查网络后 gitgator read-token',
        );
      }
    }
  },

  checkRecord(record: CheckRecord): string {
    const seconds = shownSeconds(record);
    return seconds === undefined
      ? checkSubject(record)
      : `${checkSubject(record)}（${seconds} 秒）`;
  },

  doctorFinding(finding: DoctorFinding): string {
    switch (finding.id) {
      case 'gatewayCheck': {
        return next(
          `网关自检没过：${detail(finding, 'output')}`,
          '按提示处理；执行链问题用 gitgator update 重装',
        );
      }
      case 'legacyInstall': {
        return next(
          `${detail(finding, 'entry')} 还是旧版（bash）安装，没迁移到当前版本`,
          'gitgator update',
        );
      }
      case 'legacySnapshots': {
        return next(
          `还有旧版 add 接入的仓（快照在 ${detail(finding, 'path')}）`,
          '旧版 uninstall 恢复各仓 origin 后 gitgator install',
        );
      }
      case 'installStep': {
        const step = detail(finding, 'step');
        return next(`安装第 ${step} 步还没做，装机没完成`, `gitgator install ${step}`);
      }
      case 'pushRoute': {
        return next(
          '全局 pushInsteadOf 不全：推其他 host 不再经过 gitGator',
          'gitgator doctor --fix',
        );
      }
      case 'helperLink': {
        return finding.detail.state === 'foreign'
          ? next(
              `${detail(finding, 'link')} 被别的东西占着（不指向 ${detail(finding, 'entry')}）`,
              '看清后移走，再跑 gitgator doctor --fix',
            )
          : next(
              `${detail(finding, 'link')} 不在或不指向 ${detail(finding, 'entry')}`,
              'gitgator doctor --fix',
            );
      }
      case 'readRoute': {
        return next('拉取配置不全（credential helper / SSH 改走 HTTPS）', 'gitgator read-token');
      }
      case 'readGate': {
        return next(
          `${detail(finding, 'owner')} 的只读令牌没过复核：${detail(finding, 'error')}`,
          'gitgator read-token',
        );
      }
      case 'readTokenExpiring': {
        return next(
          `${detail(finding, 'owner')} 的只读令牌 ${detail(finding, 'date')} 到期`,
          'gitgator read-token 续签',
        );
      }
      case 'probeDeny': {
        return next(
          `本机还能直写 GitHub，或网关写不进：${detail(finding, 'output')}`,
          '按提示处理后 gitgator probe deny',
        );
      }
      case 'remoteRoute': {
        return remoteRoute(finding);
      }
      case 'scanRoot': {
        return next(`扫不到本地仓：${detail(finding, 'path')}`, `在 ${CONFIG_FILE} 改 scan_root`);
      }
      case 'gatewayUnlogged': {
        return next(
          `7 天内有经网关的推送，网关日志 ${detail(finding, 'log')} 却一条没有：推送没到网关，或网关没写成日志`,
          'gitgator doctor 看网关自检',
        );
      }
      case 'identity': {
        return next(
          `${detail(finding, 'repository')} 的提交身份是 ${detail(finding, 'got')}，网关要求 ${detail(finding, 'want')}`,
          `在该仓 git config user.name / user.email 改成要求的值，或改 ${CONFIG_FILE} 的 identity`,
        );
      }
    }
  },

  doctorFix(fix: DoctorFix): string {
    switch (fix) {
      case 'install7': {
        return '补全局推送改写与 PATH 链接（gitgator install 7，要密码）？';
      }
      case 'install5': {
        return '重建 GitHub 上缺失的 canary 仓并经网关试推（gitgator install 5，要密码）？';
      }
      case 'readToken': {
        return '重签只读令牌并补拉取配置（gitgator read-token，会打开签发页）？';
      }
    }
  },

  uninstallRow(row: UninstallReportRow): string {
    return `${ACTIONS[row.action]} ${row.target}：${uninstallReason(row)}`;
  },

  cliFailure(failure: CliFailure): string {
    switch (failure.code) {
      case 'rootEntryNotInstalled': {
        return next(
          `${failure.entry} 还不是当前版本的安装（没装，或还是旧版 bash 安装）：除 activate 外的 root 命令不用本仓代码跑`,
          'gitgator update',
        );
      }
      case 'rootEntryBroken': {
        return next(
          `${failure.entry} 在，但里面的 runtime 或入口文件缺了：安装坏了，不退回用本仓代码`,
          'gitgator doctor',
        );
      }
      case 'rootAuthFailed': {
        return next('sudo 密码没验过，root 侧什么都没执行', '重跑同一条命令');
      }
      case 'adminProtocol': {
        return next(`root 入口的输出不合协议：${failure.detail}`, '请报 bug');
      }
      case 'promptUnavailable': {
        return next(`没有终端可以问「${failure.prompt}」`, '在交互终端里重跑');
      }
    }
  },

  entryIssue(issue: EntryIssue): string {
    switch (issue.code) {
      case 'notRoot': {
        return next('root 入口没以 root 身份运行', '用 gitgator 命令跑，它会自己调 sudo');
      }
      case 'noSuchAccount': {
        return next(`${issue.invoker} 不是本机账号`, '用你自己的账号跑 gitgator，不要 sudo');
      }
      case 'notOwnName': {
        return next(`${issue.invoker} 不是你自己的账号名`, '用你自己的账号跑 gitgator，不要 sudo');
      }
    }
  },

  cliIssue(issue: CliIssue): string {
    switch (issue.code) {
      case 'notSourceCheckout': {
        const source =
          issue.source === undefined
            ? ''
            : `；${issue.source} 不是不经链接的目录，或既不是 git 仓也不是 gitgator npm 包`;
        return next(
          `当前运行的是已装版本（${issue.launcher}），找不到源码 checkout 或 npm 包${source}`,
          `npm i -g gitgator 后跑 gitgator update，或在 ${issue.config} 加一行 source = <checkout 或包目录的绝对路径>`,
        );
      }
      case 'revisionNotSupported': {
        return next(
          `从 npm 包更新只装包本身那一版，不收版本参数 ${issue.revision}`,
          'npm i -g gitgator@<版本> 后 gitgator update',
        );
      }
      case 'dryRunNeedsInit': {
        const missing = {
          config: `预演要已有的 ${issue.file}`,
          keywords: `预演要已有的 ${issue.file}，且不是示例、格式无误`,
          passHosts: `预演要 ${issue.file} 里已有 pass_hosts`,
        };
        return next(missing[issue.missing], '先不带 --dry-run 跑 gitgator install 答完问答');
      }
      case 'installedCommitMissing': {
        return next('不知道已装的是哪个提交，没法只重建规则', 'gitgator update');
      }
      case 'repositoryUnknown': {
        return next(
          `认不出 GitHub 仓：${issue.value}`,
          'gitgator visibility <owner/repo>，或在 GitHub 仓目录里跑',
        );
      }
      case 'visibilityFailed': {
        return next(`问网关 ${issue.slug} 的可见性失败：${issue.detail}`, 'gitgator doctor');
      }
      case 'writeTokenNotGiven': {
        return next('没有粘贴新的写 PAT', 'gitgator rotate');
      }
      case 'configMissing': {
        return next(`缺配置 ${issue.path}`, 'gitgator install');
      }
      case 'configInvalid': {
        return next(
          issue.issues.map((each) => ZH.configIssue(each)).join('；'),
          `改好 ${CONFIG_FILE} 后重跑同一条命令`,
        );
      }
      case 'allowRepositoryInvalid': {
        return next(
          `不是 github.com/<owner>/<repo>：${issue.value}`,
          'gitgator allow add github.com/<owner>/<repo> <路径通配> <kw:词|secret:类型>',
        );
      }
      case 'allowPathInvalid': {
        return next(`路径通配不能含空白或 #：${issue.value}`, '改好后重跑 gitgator allow add');
      }
      case 'allowRuleInvalid': {
        return next(
          `规则要写成 kw:<词> 或 secret:<类型>：${issue.value}`,
          '改好后重跑 gitgator allow add',
        );
      }
      case 'noteInvalid': {
        return next('-m 的说明不能含换行', '改好后重跑 gitgator allow add');
      }
      case 'keywordInvalid': {
        return next(
          `关键字不能为空、不能以 # 开头或含换行，word: 后面也不能空：${issue.value}`,
          '改好后重跑 gitgator keywords add',
        );
      }
      case 'passHostInvalid': {
        return next(
          `放行项要写成 host 或 *.域名，不带路径：${issue.value}`,
          '改好后重跑 gitgator pass add',
        );
      }
      case 'passHostMatchesGithub': {
        return next(`GitHub 不能放行：${issue.value}`, '换成别的 host 后 gitgator pass add');
      }
    }
  },

  unknownRefusal(code: string): string {
    return next(
      `root 入口拒绝了（${code}），但这版 CLI 认不出这个原因`,
      'gitgator update 让 CLI 与已装版本一致',
    );
  },

  rootUsage(usage: string): string {
    return next(`CLI 传给 root 入口的参数不对（用法：${usage}）`, '请报 bug');
  },

  rootError(message: string): string {
    return next(`root 入口意外出错：${message}`, 'gitgator doctor');
  },

  adminDone(done: AdminDone): string {
    switch (done.source) {
      case 'install4': {
        return `第 4 步完成：网关账号 gitgator ${done.isAccountCreated === true ? '已建好' : '已在'}（UID ${String(done.uniqueId ?? '?')}）`;
      }
      case 'install5': {
        return withNotes(
          `第 5 步完成：canary ${list(done.canaries)}${when(done.isTokenRegistered, '，写 PAT 已登记') ?? ''}`,
          [
            when(hasItems(done.created), `新建：${list(done.created)}`),
            when(
              hasItems(done.branchesLeft),
              `探针分支没删掉（成了默认分支，可到网页处理）：${list(done.branchesLeft)}`,
            ),
          ],
        );
      }
      case 'install6': {
        return done.kind === 'done'
          ? '第 6 步完成：本机写凭据已撤，网关仍能写'
          : withNotes('撤权准备好了', [
              when(
                done.isInternetPasswordFound,
                '注意：钥匙串里还有 github.com 的 internet password，带写权限的一并删',
              ),
            ]);
      }
      case 'install7': {
        return withNotes('第 7 步完成：全局推送改写已开', [
          when(done.isLinkCreated, 'PATH 链接已建'),
          when(done.isBackupTaken, 'gitconfig 已备份'),
          when(hasItems(done.leftBranches), `探针分支没删掉：${list(done.leftBranches)}`),
        ]);
      }
      case 'rotate': {
        return withNotes(`写 PAT 已换，经网关写 ${done.canary ?? '?'} 通过`, [
          done.retiredHeader === undefined
            ? undefined
            : `旧 PAT 到 ${TOKENS_PAGE} 删掉（旧认证头留在 ${done.retiredHeader}）`,
          when(done.isBranchLeft, `${done.canary ?? '?'} 的探针分支没删掉，可到网页处理`),
        ]);
      }
      case 'activate': {
        return withNotes(`已激活 ${done.release ?? '?'}`, [
          when(hasItems(done.left), `旧版本没删掉（不影响入口）：${list(done.left)}`),
          when(done.isCommitRecorded === false, '没记下已装提交：下次改规则前先跑 gitgator update'),
        ]);
      }
      case 'uninstall': {
        return (done.rows ?? []).map((row) => ADMIN_ZH.uninstallRow(row)).join('\n');
      }
      case 'probe': {
        return (done.results ?? []).map((result) => probeOutcome(result)).join('\n');
      }
      case 'readToken': {
        return `只读令牌：沿用 ${list(done.kept)}，新签 ${list(done.issued)}`;
      }
    }
  },

  usage(usage: string): string {
    return `用法：gitgator ${usage}`;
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
        return '[1/3] GitHub 登录名（网关里的写令牌、canary 测试仓都挂在这个账号下）';
      }
      case 'init.loginInvalid': {
        return `登录名只能是字母、数字和 -：「${message.value}」，重填`;
      }
      case 'init.owners': {
        return '[2/3] 哪些账号 / 组织的仓推送时经网关检查（空格分隔；不在里面的 GitHub 仓一律拒推）';
      }
      case 'init.ownersInvalid': {
        return `只能是空格分隔的账号名：「${message.value}」，重填`;
      }
      case 'init.ownersMissingLogin': {
        return `登录名 ${message.login} 也要在里面，重填`;
      }
      case 'init.identity': {
        return '[3/3] 提交身份（经网关推上去的提交，author 和 committer 都必须是它）';
      }
      case 'init.configWritten': {
        return `已写 ${message.file}`;
      }
      case 'init.configInvalid': {
        return `${message.issues.map((each) => ZH.configIssue(each)).join('；')}，重填`;
      }
      case 'init.scanError': {
        return `枚举本地仓出错（推荐与放行列表可能不全）：${message.detail}`;
      }
      case 'init.keywordsEdit': {
        return `已打开 ${message.file}：把示例换成你自己的词（公司名、内网域名、客户名），保存`;
      }
      case 'init.keywordsInvalid': {
        return message.issue.code === 'keywordsEmpty'
          ? '关键字表没有有效行（全是注释或空行），至少写一个词'
          : `关键字表第 ${String(message.issue.line)} 行 word: 后面是空的，改好再保存`;
      }
      case 'init.keywordsStillExample': {
        return '关键字表还是示例，没改过：[e] 重新编辑 / [c] 就这样继续';
      }
      case 'init.passHosts': {
        return '本地仓推往这些 GitHub 以外的 host：勾选的原样放行（不扫描、用你原有的凭据），没勾的之后推送会被拒';
      }
      case 'init.passHostsChosen': {
        return `放行：${message.hosts.length > 0 ? message.hosts.join(' ') : '（无）'}`;
      }
      case 'init.passHostsRefused': {
        return `之后推送会被拒（host 未放行、也不是 GitHub）：${message.repository} ${message.host}`;
      }
      case 'init.passHostsConfirm': {
        return '写入？（否则回去重选）';
      }
      case 'init.passHostsExtra': {
        return '补充放行项（空格分隔，回车跳过）：code.example.com 只匹配这个 host；*.example.com 匹配它下面任意层子域；GitHub 不能放行';
      }
      case 'init.passHostInvalid': {
        return message.issue === 'matchesGithub'
          ? `GitHub 不能放行：${message.pattern}，整行重填`
          : `不是 host 或 *.域名：${message.pattern}，整行重填`;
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
        return `第 4 步：建系统用户 ${message.account}（UID 400–499 第一个空闲、无登录 shell），写 ${message.sudoers}（你的账号只能免密调网关），建日志目录 ${message.logDirectory}`;
      }
      case 'plan.5': {
        return `第 5 步：签发网关写 PAT（scope 恰为 repo, workflow）存进 ${message.home}，建或核对私有 canary，经网关实测密钥门与 workflow 门`;
      }
      case 'plan.6': {
        return `第 6 步：撤本机写凭据（退出 gh、打开撤权页），只读拉取配置写进 ${message.gitconfig}，撤完经网关再推一次 canary`;
      }
      case 'plan.7': {
        return `第 7 步：在 ${message.gitconfig} 写全局 pushInsteadOf（改前备份），在 PATH 上建链接 ${list(message.links)}，新 clone canary 实测网关闸门`;
      }
      case 'desktop.waitEnter': {
        return '改完保存后回车继续';
      }
    }
  },

  cliMessage(message: CliMessage): string {
    switch (message.key) {
      case 'unknownCommand': {
        return next(`没有这个命令：${message.name}`, 'gitgator help');
      }
      case 'exporting': {
        return `导出 ${message.revision}`;
      }
      case 'exportingPackage': {
        return '从 npm 下载并核对 gitgator 包';
      }
      case 'exportingInstalled': {
        return '照拷已装版本的代码，换上新规则';
      }
      case 'installedCodeKept': {
        return '（代码沿用已装版本，只换规则）';
      }
      case 'confirmActivate': {
        return '激活这个提交？';
      }
      case 'rootTip': {
        return `接下来以 root 执行 ${message.action}：先输 sudo 密码，验过后显示进度直到结束`;
      }
      case 'rootRunning': {
        return `root 执行 ${message.action} 中…`;
      }
      case 'rootDone': {
        return `root 执行 ${message.action} 结束`;
      }
      case 'notActivated': {
        return '没有激活';
      }
      case 'alreadyActive': {
        return `已生效：${message.entry}`;
      }
      case 'saved': {
        return `已写 ${message.file}：${message.entry}`;
      }
      case 'inactiveEntries': {
        return next('标 ✗ 的条目还没生效', 'gitgator update');
      }
      case 'askWriteToken': {
        return '新的写 PAT（粘贴后回车，不回显）';
      }
      case 'askReadToken': {
        return `${message.owner} 的只读令牌（粘贴后回车，不回显）`;
      }
      case 'revokeWriteTokenFirst': {
        return '先在打开的页面删掉名为 gitgator 的写 PAT（含 rotate 留下的旧 PAT）';
      }
      case 'confirmUninstall': {
        return '现在卸载？';
      }
      case 'notUninstalled': {
        return '没有卸载';
      }
      case 'logFiles': {
        return `日志：${message.pushLog}  ${message.routeLog}`;
      }
      case 'doctorClean': {
        return message.remoteCount === undefined
          ? '全部通过'
          : `全部通过（核了 ${String(message.remoteCount)} 条推送目的地）`;
      }
      case 'runAsYourself': {
        return '用你自己的账号跑 gitgator，不要用 root（要 root 的步骤会自己经 sudo 拉起）';
      }
      case 'status.stepDone': {
        return `安装第 ${String(message.step)} 步已完成`;
      }
      case 'status.stepMissing': {
        return `安装第 ${String(message.step)} 步还没做`;
      }
      case 'status.releaseMissing': {
        return '没有已装版本';
      }
      case 'status.legacyInstall': {
        return '装的是旧版（bash），还没迁移到当前版本';
      }
      case 'status.release': {
        return message.commit === undefined
          ? `已装版本 ${message.hash}，提交未记录（gitgator update 后记下）`
          : `已装版本 ${message.hash}，提交 ${message.commit}`;
      }
    }
  },
};
