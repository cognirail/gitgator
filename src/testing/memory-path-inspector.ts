// 内存版 PathInspector：键是绝对路径；链接写 target（绝对路径）。未列出的祖先目录默认 root:wheel 0755。
import path from 'node:path';

import type { PathInspector, PathStatus } from '../port/path-inspector.ts';

export interface MemoryPathEntry extends Partial<PathStatus> {
  /** kind 为 symlink 时指向的绝对路径 */
  readonly target?: string;
}

const ROOT_DIRECTORY: PathStatus = { kind: 'directory', uid: 0, gid: 0, mode: 0o755 };
const MAX_LINK_DEPTH = 40;
const OTHER_EXECUTE = 0o001;

export class MemoryPathInspector implements PathInspector {
  private readonly entries: ReadonlyMap<string, MemoryPathEntry>;

  constructor(entries: Readonly<Record<string, MemoryPathEntry>>) {
    this.entries = new Map(Object.entries(entries));
  }

  private statusOf(target: string): PathStatus | undefined {
    const entry = this.entries.get(target);
    if (entry !== undefined) {
      return { ...ROOT_DIRECTORY, kind: 'file', ...entry };
    }
    const isAncestor = this.entries
      .keys()
      .some((key) => key.startsWith(target === '/' ? '/' : `${target}/`));
    return isAncestor ? ROOT_DIRECTORY : undefined;
  }

  private resolve(target: string, depth: number): string | undefined {
    if (depth > MAX_LINK_DEPTH) {
      return undefined;
    }
    const parts = target.split('/').filter((part) => part !== '');
    let current = '/';
    for (const part of parts) {
      current = path.join(current, part);
      const entry = this.entries.get(current);
      if (entry?.kind === 'symlink' && entry.target !== undefined) {
        const resolved = this.resolve(entry.target, depth + 1);
        if (resolved === undefined) {
          return undefined;
        }
        current = resolved;
      } else if (this.statusOf(current) === undefined) {
        return undefined;
      }
    }
    return current;
  }

  status(target: string): Promise<PathStatus | undefined> {
    return Promise.resolve(this.statusOf(target));
  }

  realPath(target: string): Promise<string | undefined> {
    return Promise.resolve(this.resolve(target, 0));
  }

  /** 替身没有进程身份：按「其他人」的执行位判，测试要模拟「只有属主能执行」时把 other 位清掉 */
  isExecutable(target: string): Promise<boolean> {
    const status = this.statusOf(target);
    return Promise.resolve(status?.kind === 'file' && (status.mode & OTHER_EXECUTE) !== 0);
  }

  list(directory: string): Promise<readonly string[]> {
    const prefix = directory.endsWith('/') ? directory : `${directory}/`;
    const names = new Set<string>();
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        const [name] = key.slice(prefix.length).split('/', 1);
        if (name !== undefined && name !== '') {
          names.add(name);
        }
      }
    }
    return Promise.resolve(
      names
        .values()
        .toArray()
        .toSorted((left, right) => (left < right ? -1 : Number(left > right))),
    );
  }
}
