// install --dry-run 用：ReleaseStore 的写与改属主只记成 planned，内容留在内存里供同一进程后续读到（旧版 DRY_MARKS）。
// 读照常走真文件；只有 root 读得到的路径（EACCES / EPERM）记成 unseen：kind 当不存在，list 当空，读文件照样抛。
import type { RecordDryRun } from '../domain/dry-run-record.ts';
import type { EntryKind } from '../port/file-system.ts';
import type { ReleaseStore } from '../port/release-store.ts';

function mode(value: number): string {
  return `(${value.toString(8)})`;
}

export function isAccessDenied(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error.code === 'EACCES' || error.code === 'EPERM')
  );
}

function isInside(path: string, tree: string): boolean {
  return path === tree || path.startsWith(`${tree}/`);
}

export class RecordingReleaseStore implements ReleaseStore {
  private readonly store: ReleaseStore;
  private readonly record: RecordDryRun;
  private readonly entries = new Map<string, { kind: EntryKind; content?: Uint8Array }>();
  private readonly removed = new Set<string>();
  private temporaryCount = 0;

  constructor(store: ReleaseStore, record: RecordDryRun) {
    this.store = store;
    this.record = record;
  }

  private planned(...words: string[]): void {
    this.record({ kind: 'planned', words });
  }

  private unseen(path: string): void {
    this.record({ kind: 'unseen', words: [path] });
  }

  private put(path: string, kind: EntryKind, content?: Uint8Array): void {
    for (const tree of this.removed) {
      if (isInside(path, tree)) {
        this.removed.delete(tree);
      }
    }
    this.entries.set(path, content === undefined ? { kind } : { kind, content });
  }

  private isRemoved(path: string): boolean {
    return [...this.removed].some((tree) => isInside(path, tree));
  }

  makeTemporaryDirectory(parent: string, prefix: string): Promise<string> {
    this.temporaryCount += 1;
    const directory = `${parent}/${prefix}dry-run-${String(this.temporaryCount)}`;
    this.planned('mktemp', '-d', directory);
    this.put(directory, 'directory');
    return Promise.resolve(directory);
  }

  makeDirectory(path: string, mode: number): Promise<void> {
    this.planned('mkdir', '-p', '-m', mode.toString(8), path);
    this.put(path, 'directory');
    return Promise.resolve();
  }

  writeFile(path: string, content: Uint8Array | string, fileMode: number): Promise<void> {
    this.planned('write', path, mode(fileMode));
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    this.put(path, 'file', bytes);
    return Promise.resolve();
  }

  async createExclusive(path: string, content: string, fileMode: number): Promise<void> {
    if ((await this.kind(path)) !== undefined) {
      throw new Error(`${path} already exists`);
    }
    // 凭据文件：只记路径，不记内容
    this.planned('create', path, mode(fileMode));
    this.put(path, 'file', new TextEncoder().encode(content));
  }

  async readRegularFile(path: string): Promise<Uint8Array> {
    const entry = this.entries.get(path);
    if (entry?.content !== undefined) {
      return entry.content;
    }
    if (this.isRemoved(path)) {
      throw new Error(`${path} removed (dry-run)`);
    }
    try {
      return await this.store.readRegularFile(path);
    } catch (error) {
      if (isAccessDenied(error)) {
        this.unseen(path);
      }
      throw error;
    }
  }

  async rename(from: string, to: string): Promise<void> {
    this.planned('mv', from, to);
    const entry = this.entries.get(from);
    const kind = entry?.kind ?? (await this.kind(from)) ?? 'file';
    this.put(to, kind, entry?.content);
    this.entries.delete(from);
    this.removed.add(from);
  }

  async makeSymlink(target: string, path: string): Promise<void> {
    if ((await this.kind(path)) !== undefined) {
      throw new Error(`${path} already exists`);
    }
    this.planned('ln', '-s', target, path);
    this.put(path, 'symlink');
  }

  removeTree(path: string): Promise<void> {
    this.planned('rm', '-rf', path);
    for (const entry of this.entries.keys()) {
      if (isInside(entry, path)) {
        this.entries.delete(entry);
      }
    }
    this.removed.add(path);
    return Promise.resolve();
  }

  async list(directory: string): Promise<readonly string[]> {
    let names: readonly string[] = [];
    if (!this.isRemoved(directory)) {
      try {
        names = await this.store.list(directory);
      } catch (error) {
        if (!isAccessDenied(error)) {
          throw error;
        }
        this.unseen(directory);
      }
    }
    const visible = names.filter((name) => !this.isRemoved(`${directory}/${name}`));
    const added = this.entries
      .keys()
      .filter(
        (path) =>
          path.startsWith(`${directory}/`) && !path.slice(directory.length + 1).includes('/'),
      )
      .map((path) => path.slice(directory.length + 1))
      .toArray();
    return [...new Set([...visible, ...added])];
  }

  async kind(path: string): Promise<EntryKind | undefined> {
    const entry = this.entries.get(path);
    if (entry !== undefined) {
      return entry.kind;
    }
    if (this.isRemoved(path)) {
      return undefined;
    }
    try {
      return await this.store.kind(path);
    } catch (error) {
      if (!isAccessDenied(error)) {
        throw error;
      }
      this.unseen(path);
      return undefined;
    }
  }

  setRootOwner(path: string): Promise<void> {
    this.planned('chown', 'root:wheel', path);
    return Promise.resolve();
  }

  setOwner(path: string, uid: number, gid: number): Promise<void> {
    this.planned('chown', `${String(uid)}:${String(gid)}`, path);
    return Promise.resolve();
  }
}
