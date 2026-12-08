// 以 root 跑一个 admin 入口：sudo -k /usr/bin/env -i <可信 node> --disable-sigusr1 <可信入口> <参数>。
// 可信 = 固定入口下 root 所有的 runtime 与代码；固定入口不存在（首装 / 旧版迁移）才用本仓（信任根同旧版）；
// 入口是链接但部件缺失 → 抛 RootEntryBrokenError，不退回本仓（不存在或旧版真目录才用本仓）。令牌等秘密只经 stdin，不进 argv / env。

import type { AdminLine } from '../domain/admin-protocol.ts';

export interface RootRun {
  /** src/entry/admin/ 下的文件名，如 'rotate.ts' */
  readonly entry: string;
  readonly args: readonly string[];
  readonly stdin?: string;
  /** sudo -k（要新密码）还是复用上一步的凭据 */
  readonly isFreshPassword: boolean;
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

export class RootEntryBrokenError extends Error {
  readonly entry: string;

  constructor(entry: string) {
    super(`${entry} exists but its runtime or entry file is missing`);
    this.name = 'RootEntryBrokenError';
    this.entry = entry;
  }
}
