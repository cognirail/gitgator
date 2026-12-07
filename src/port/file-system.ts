// 文件系统接口：生产用 node:fs 实现，测试用内存实现。只放调用方真正用到的操作。

export type EntryKind = 'file' | 'directory' | 'symlink' | 'other';

export interface DirectoryEntry {
  /** 相对被遍历目录的路径，用 / 分隔 */
  readonly path: string;
  readonly kind: EntryKind;
}

export interface FileSystem {
  /** 文件不存在时抛 FileNotFoundError，其余错误原样抛 */
  readText(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  /** 递归列出目录下所有条目（不跟随链接），按 compareEntryPaths 排序；目录不存在抛 FileNotFoundError */
  walk(directory: string): Promise<readonly DirectoryEntry[]>;
  /** mkdir -p；已存在不报错 */
  makeDirectory(path: string): Promise<void>;
  /** 删文件；不存在不报错 */
  removeFile(path: string): Promise<void>;
}

/** 按 UTF-16 码元比较，不随 locale 变 */
export function compareEntryPaths(left: DirectoryEntry, right: DirectoryEntry): number {
  return left.path < right.path ? -1 : Number(left.path > right.path);
}

export class FileNotFoundError extends Error {
  readonly path: string;

  constructor(path: string, options?: ErrorOptions) {
    super(`file not found: ${path}`, options);
    this.name = 'FileNotFoundError';
    this.path = path;
  }
}
