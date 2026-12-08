// uninstall 的读路由三键（同旧版 un_read_route，X.17 / X.18 / X.20）：作用在 uninstall 给的 gitconfig 上（dry-run 时是副本）。
// 有改写前后两份快照：逐键只还原「现值仍等于我们写的」那几个键，你改过的不动并留下快照；
// 没有快照（写到一半或更早装的）：只有 helper 里还挂着本工具时，才按值精确删掉我们写的那几个值。
// 报告只给键名与条数，不给值：原值里可能有 URL 的 userinfo。
import { exactValuePattern } from '../domain/push-route.ts';
import {
  formatKeySnapshot,
  keySnapshot,
  parseKeySnapshot,
  READ_HELPER,
  READ_INSTEAD_OF,
  READ_ROUTE_KEYS,
  READ_USE_HTTP_PATH,
  ROUTE_ORIGINAL_SUFFIX,
  ROUTE_WROTE_SUFFIX,
  SCP_GITHUB,
  type ReadRouteKey,
} from '../domain/read-route.ts';
import type { UninstallDecision, UninstallItem } from '../domain/uninstall-plan.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';

import type { UserShell } from './canary-user.ts';

export interface ReadRouteUninstallOptions {
  /** 真 ~/.gitconfig（快照接在它后面）；改动作用在收到的 gitConfig 上 */
  readonly gitconfig: string;
  /** 本工具的 credential helper：<固定入口>/git-credential-gitgator */
  readonly credentialHelper: string;
  readonly shell: UserShell;
  /** dry-run：快照文件是真文件，不删 */
  readonly isDryRun: boolean;
}

interface Snapshots {
  readonly original: string;
  readonly wrote: string;
}

function decision(
  action: UninstallDecision['action'],
  target: string,
  reason: string,
): UninstallDecision {
  return { action, target, reason };
}

/** 同旧版 kv_restore：原来没有就整键删（节空了连节删），原来有就换回原值（多值按序） */
async function restore(
  gitConfig: UserGitConfig,
  key: ReadRouteKey,
  values: readonly string[],
): Promise<void> {
  await gitConfig.drop(key, '.*');
  for (const value of values) {
    await gitConfig.add(key, value);
  }
}

export function readRouteUninstallItems(
  options: ReadRouteUninstallOptions,
): (gitConfig: UserGitConfig) => readonly UninstallItem[] {
  const { gitconfig, credentialHelper, shell, isDryRun } = options;
  const snapshotFiles = [ROUTE_ORIGINAL_SUFFIX, ROUTE_WROTE_SUFFIX].map(
    (suffix) => `${gitconfig}${suffix}`,
  );
  /** 清单里这一行的对象：两个快照文件，不是 gitconfig 本身 */
  const snapshotTarget = snapshotFiles.join(' ');
  /** 我们写的值：没有快照时按它删 */
  const owned: Readonly<Record<ReadRouteKey, readonly string[]>> = {
    [READ_INSTEAD_OF]: [SCP_GITHUB],
    [READ_HELPER]: [credentialHelper, ''],
    [READ_USE_HTTP_PATH]: ['true'],
  };

  return (gitConfig) => {
    let loading: Promise<Snapshots | undefined> | undefined;
    /** 有键没还原（你改过、读不了、还原失败）：快照留着 */
    let isKept = false;

    const loadSnapshots = async (): Promise<Snapshots | undefined> => {
      const [original, wrote] = await Promise.all(
        snapshotFiles.map((file) => shell.readText(file)),
      );
      return original === undefined || wrote === undefined ? undefined : { original, wrote };
    };
    const snapshots = (): Promise<Snapshots | undefined> => {
      loading ??= loadSnapshots();
      return loading;
    };

    // 删动作开始前判一次：逐键判的话，helper 键先删掉后，后面的键就认不出是我们的了
    let ownHelper: Promise<boolean> | undefined;
    const hasOwnHelper = async (): Promise<boolean> => {
      const helpers = await gitConfig.getAll(READ_HELPER);
      return helpers?.includes(credentialHelper) === true;
    };
    const isOwnHelper = (): Promise<boolean> => {
      ownHelper ??= hasOwnHelper();
      return ownHelper;
    };

    /** 没有快照：只在 helper 里还挂着本工具时删我们写的值 */
    const decideOwned = async (key: ReadRouteKey): Promise<UninstallDecision> => {
      if (!(await isOwnHelper())) {
        return decision('skip', key, 'notOwnHelper');
      }
      const values = (await gitConfig.getAll(key)) ?? [];
      const count = values.filter((value) => owned[key].includes(value)).length;
      return count === 0
        ? decision('skip', key, 'absent')
        : decision('delete', key, `own:${String(count)}`);
    };

    const decideRestore = async (
      key: ReadRouteKey,
      saved: Snapshots,
    ): Promise<UninstallDecision> => {
      let current: string;
      try {
        current = formatKeySnapshot(key, (await gitConfig.getAll(key)) ?? []);
      } catch (error) {
        isKept = true;
        throw error;
      }
      const original = keySnapshot(saved.original, key);
      if (current === original) {
        return decision('skip', key, 'unchanged');
      }
      const values = parseKeySnapshot(original, key);
      if (values === undefined || current !== keySnapshot(saved.wrote, key)) {
        isKept = true;
        return decision('keep', key, values === undefined ? 'snapshotUnreadable' : 'userChanged');
      }
      return decision(
        'restore',
        key,
        values.length === 0 ? 'originallyAbsent' : `original:${String(values.length)}`,
      );
    };

    const keyItem = (key: ReadRouteKey): UninstallItem => ({
      id: `readRoute:${key}`,
      decide: async (): Promise<UninstallDecision> => {
        const saved = await snapshots();
        return saved === undefined ? decideOwned(key) : decideRestore(key, saved);
      },
      apply: async (): Promise<void> => {
        const saved = await snapshots();
        if (saved === undefined) {
          const ours = owned[key];
          for (const value of ours) {
            await gitConfig.drop(key, exactValuePattern(value));
          }
          return;
        }
        try {
          await restore(
            gitConfig,
            key,
            parseKeySnapshot(keySnapshot(saved.original, key), key) ?? [],
          );
        } catch (error) {
          isKept = true;
          throw error;
        }
      },
    });

    const snapshotItem: UninstallItem = {
      id: 'readRouteSnapshots',
      decide: async () => {
        if ((await snapshots()) === undefined) {
          return decision('skip', snapshotTarget, 'noSnapshots');
        }
        return isKept
          ? decision('keep', snapshotTarget, 'readRouteKept')
          : decision('delete', snapshotTarget, 'readRouteSnapshots');
      },
      apply: async () => {
        // 这一组在 dry-run 里也执行（副本上的比对要用）；快照是真文件，只在真跑时删
        if (isDryRun) {
          return;
        }
        const result = await shell.run('/bin/rm', ['-f', '--', ...snapshotFiles]);
        if (result.exitCode !== 0) {
          throw new Error(`/bin/rm failed: ${result.stderr.trim()}`);
        }
      },
    };

    return [...READ_ROUTE_KEYS.map((key) => keyItem(key)), snapshotItem];
  };
}
