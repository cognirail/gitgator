// 内存文件系统：键是完整路径，值是文件内容；目录由文件路径推出来。
import {
  compareEntryPaths,
  FileNotFoundError,
  type DirectoryEntry,
  type FileSystem,
} from '../port/file-system.ts';

export class MemoryFileSystem implements FileSystem {
  private readonly files: Map<string, Uint8Array>;
  /** makeDirectory 建过的目录，供断言 */
  readonly createdDirectories = new Set<string>();

  constructor(files: Readonly<Record<string, string | Uint8Array>>) {
    this.files = new Map(
      Object.entries(files).map(([path, content]) => [
        path,
        typeof content === 'string' ? new TextEncoder().encode(content) : content,
      ]),
    );
  }

  hasFile(path: string): boolean {
    return this.files.has(path);
  }

  makeDirectory(path: string): Promise<void> {
    this.createdDirectories.add(path);
    return Promise.resolve();
  }

  removeFile(path: string): Promise<void> {
    this.files.delete(path);
    return Promise.resolve();
  }

  async readText(path: string): Promise<string> {
    return new TextDecoder().decode(await this.readBytes(path));
  }

  readBytes(path: string): Promise<Uint8Array> {
    const content = this.files.get(path);
    return content === undefined
      ? Promise.reject(new FileNotFoundError(path))
      : Promise.resolve(content);
  }

  walk(directory: string): Promise<readonly DirectoryEntry[]> {
    const prefix = directory.endsWith('/') ? directory : `${directory}/`;
    const entries = new Map<string, DirectoryEntry>();
    for (const path of this.files.keys()) {
      if (path.startsWith(prefix)) {
        addWithParents(entries, path.slice(prefix.length));
      }
    }
    // 内存里只有文件，目录由文件推出：前缀下一个文件都没有，就等同目录不存在
    return entries.size === 0
      ? Promise.reject(new FileNotFoundError(directory))
      : Promise.resolve(entries.values().toArray().toSorted(compareEntryPaths));
  }
}

function addWithParents(entries: Map<string, DirectoryEntry>, relative: string): void {
  const parts = relative.split('/');
  for (let depth = 1; depth < parts.length; depth++) {
    const path = parts.slice(0, depth).join('/');
    entries.set(path, { path, kind: 'directory' });
  }
  entries.set(relative, { path: relative, kind: 'file' });
}
