// update 从哪导出代码：git 提交、npm 包、或已装版本（只改规则时）。每个来源把版本目录要的代码（src、启动器、package.json）
// 放进暂存目录，并报出这份代码是谁；policy 与 node 下载包由 ReleaseUpdate 统一配上。
import path from 'node:path';

import type { UpdateIssue } from '../domain/admin-issue.ts';
import { LAUNCHERS, PACKAGE_JSON, PACKAGE_JSON_FILE } from '../domain/release.ts';
import type { ReleaseStore } from '../port/release-store.ts';

export const PRIVATE_FILE = 0o600;
export const PRIVATE_DIRECTORY = 0o700;

/** 导出的代码是谁：激活前给人看的就是这些 */
export interface SourceIdentity {
  readonly commit: string;
  /** 提交说明首行；只改规则（沿用已装代码）时没有 */
  readonly subject?: string;
  /** npm 包的版本号 */
  readonly version?: string;
}

export interface ReleaseSource {
  /** 失败带拒因的抛 UpdateRefusal；其余错误原样抛 */
  export(staging: string): Promise<SourceIdentity>;
}

/** 导出或组装中的失败带出拒因：到 ReleaseUpdate.run 的边界统一删暂存目录 */
export class UpdateRefusal extends Error {
  readonly issue: UpdateIssue;

  constructor(issue: UpdateIssue) {
    super(issue.code);
    this.issue = issue;
  }
}

/** 暂存目录里已有 src 与 launcher/（仓里的布局）：把启动器挪到版本目录里的位置，删 launcher/，写 package.json */
export async function placeLaunchers(store: ReleaseStore, staging: string): Promise<void> {
  for (const [from, to] of LAUNCHERS) {
    if ((await store.kind(path.join(staging, from))) !== 'file') {
      throw new UpdateRefusal({ code: 'archiveFailed', detail: `missing ${from}` });
    }
    await store.makeDirectory(path.dirname(path.join(staging, to)), PRIVATE_DIRECTORY);
    await store.rename(path.join(staging, from), path.join(staging, to));
  }
  await store.removeTree(path.join(staging, 'launcher'));
  await store.writeFile(path.join(staging, PACKAGE_JSON_FILE), PACKAGE_JSON, PRIVATE_FILE);
}
