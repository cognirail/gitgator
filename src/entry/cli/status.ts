// gitgator status（也是不带参数时的首屏）：装机第 4–7 步做到哪、已装版本目录与提交。只读本机文件，不联网、不 sudo，
// 所以敲 gitgator 立刻有结果；只读令牌到期要调 GitHub（read gate 还会试推），留在 doctor 里查。
import path from 'node:path';

import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { INSTALL_STEPS, type InstallStep } from '../../app/install-flow.ts';
import { parseInstalledCommit } from '../../app/policy-edit.ts';
import type { CheckRow } from '../../domain/check-row.ts';
import {
  LEGACY_RELEASE,
  PRODUCTION_LAYOUT,
  type InstallLayout,
} from '../../domain/install-layout.ts';
import { RELEASE_STATE_FILE } from '../../domain/release.ts';
import type { AdminCatalog } from '../../i18n/admin-catalog.ts';
import type { FileSystem } from '../../port/file-system.ts';
import type { PathInspector } from '../../port/path-inspector.ts';
import type { CliCommand } from './context.ts';
import { adminCatalog, readOrEmpty, usageError } from './daily-ports.ts';
import { renderCheckRows } from './render-check-rows.ts';

const HASH_SHOWN = 12;

export interface StatusFacts {
  readonly doneSteps: readonly InstallStep[];
  /** 固定入口指向的版本目录名（<清单哈希>-<后缀>；旧版装的真目录为 legacy）；没装为 undefined */
  readonly release: string | undefined;
  /** <state>/release 记下的提交；旧版迁移后还没 activate 过为 undefined */
  readonly commit: string | undefined;
}

export async function collectStatus(
  layout: InstallLayout,
  inspector: PathInspector,
  fileSystem: FileSystem,
): Promise<StatusFacts> {
  const doneSteps: InstallStep[] = [];
  for (const step of INSTALL_STEPS) {
    if ((await inspector.status(path.join(layout.state, `stage${String(step)}`))) !== undefined) {
      doneSteps.push(step);
    }
  }
  return {
    doneSteps,
    release: await releaseName(layout.entry, inspector),
    commit: parseInstalledCommit(
      await readOrEmpty(fileSystem, path.join(layout.state, RELEASE_STATE_FILE)),
    ),
  };
}

/** 新布局下入口是链接，取它指向的版本目录名；旧版装的入口是真目录，记为 legacy */
async function releaseName(entry: string, inspector: PathInspector): Promise<string | undefined> {
  const status = await inspector.status(entry);
  if (status?.kind !== 'symlink') {
    return status === undefined ? undefined : LEGACY_RELEASE;
  }
  const target = await inspector.realPath(entry);
  return target === undefined ? undefined : path.basename(target);
}

/** 做完的步各一行 ✓；第一个没做的步 ✗ 并给续装命令，其后的步不列（必须按顺序做） */
export function statusRows(facts: StatusFacts, catalog: AdminCatalog): CheckRow[] {
  const rows: CheckRow[] = [];
  for (const step of INSTALL_STEPS) {
    const id = `stage${String(step)}`;
    if (!facts.doneSteps.includes(step)) {
      rows.push({
        id,
        status: 'fail',
        text: catalog.cliMessage({ key: 'status.stepMissing', step }),
        next: `gitgator install ${String(step)}`,
      });
      break;
    }
    rows.push({ id, status: 'ok', text: catalog.cliMessage({ key: 'status.stepDone', step }) });
  }
  if (facts.release === undefined) {
    rows.push({
      id: 'release',
      status: 'fail',
      text: catalog.cliMessage({ key: 'status.releaseMissing' }),
      next: 'gitgator update',
    });
    return rows;
  }
  if (facts.release === LEGACY_RELEASE) {
    rows.push({
      id: 'release',
      status: 'warn',
      text: catalog.cliMessage({ key: 'status.legacyInstall' }),
      next: 'gitgator update',
    });
    return rows;
  }
  const [hash = facts.release] = facts.release.split('-', 1);
  const text = catalog.cliMessage({
    key: 'status.release',
    hash: hash.slice(0, HASH_SHOWN),
    commit: facts.commit,
  });
  rows.push(
    facts.commit === undefined
      ? { id: 'release', status: 'warn', text, next: 'gitgator update' }
      : { id: 'release', status: 'ok', text },
  );
  return rows;
}

function collectProductionStatus(): Promise<StatusFacts> {
  return collectStatus(PRODUCTION_LAYOUT, new NodePathInspector(), new NodeFileSystem());
}

export const statusCommand: CliCommand = async (context, args) =>
  args.length > 0
    ? usageError(context, 'status')
    : renderCheckRows(
        context.write,
        statusRows(await collectProductionStatus(), adminCatalog(context)),
      );
