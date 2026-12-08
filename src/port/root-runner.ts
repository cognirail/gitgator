// 以 root 跑一个 admin 入口：sudo -k /usr/bin/env -i <可信 node> --disable-sigusr1 <可信入口> <参数>。
// 可信 = 固定入口下 root 所有的 runtime 与代码；固定入口不存在（首装 / 旧版迁移）才用本仓（信任根同旧版）；
// 入口是链接但部件缺失 → 抛 RootEntryBrokenError，不退回本仓（不存在或旧版真目录才用本仓）。令牌等秘密只经 stdin，不进 argv / env。

import type { AdminLine } from '../domain/admin-protocol.ts';
import type { CheckRecord } from '../domain/check-record.ts';

export interface RootRun {
  /** src/entry/admin/ 下的文件名，如 'rotate.ts' */
  readonly entry: string;
  readonly args: readonly string[];
  readonly stdin?: string;
  /** sudo -k（要新密码）还是复用上一步的凭据 */
  readonly isFreshPassword: boolean;
  /** 入口以 root 启动（sudo 已验过密码）时回调一次，CLI 据此开始转圈；不提权（测试）时启动前直接回调 */
  readonly onAuthenticated?: () => void;
  /** root 侧 stderr（进度、sudo 的报错）；不给就写到本进程 stderr */
  readonly onStderr?: (text: string) => void;
  /** root 侧每项验证的记录（stderr 里的记录行解析出来的）；不给就把那一行当普通 stderr 文字 */
  readonly onCheck?: (record: CheckRecord) => void;
}

export interface RootRunner {
  /** 子进程 stdout 必须恰好一行 JSON；不是就抛 AdminProtocolError。stderr 透传给人看 */
  run(request: RootRun): Promise<{ readonly exitCode: number; readonly line: AdminLine }>;
  /** 结束时 sudo -k，丢掉缓存的凭据 */
  forget(): Promise<void>;
}

/** 固定入口不存在或是旧版真目录时，只有 activate（首装 / 迁移）可以用本仓代码；其余 root 命令要先装好当前版本 */
export class RootEntryNotInstalledError extends Error {
  readonly entry: string;
  readonly adminEntry: string;

  constructor(entry: string, adminEntry: string) {
    super(`${entry} is not a release of this version; ${adminEntry} needs gitgator update first`);
    this.name = 'RootEntryNotInstalledError';
    this.entry = entry;
    this.adminEntry = adminEntry;
  }
}

/** 退出时入口一直没报启动：sudo 没验过密码（输错三次、Ctrl-C），或入口没能启动 */
export class RootAuthenticationError extends Error {
  readonly exitCode: number;

  constructor(exitCode: number) {
    super(`sudo authentication failed (exit ${String(exitCode)}); nothing ran as root`);
    this.name = 'RootAuthenticationError';
    this.exitCode = exitCode;
  }
}

export class RootEntryBrokenError extends Error {
  readonly entry: string;

  constructor(entry: string) {
    super(`${entry} exists but its runtime or entry file is missing`);
    this.name = 'RootEntryBrokenError';
    this.entry = entry;
  }
}
