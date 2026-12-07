import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  compareEntryPaths,
  FileNotFoundError,
  type DirectoryEntry,
  type EntryKind,
  type FileSystem,
} from '../port/file-system.ts';

export class NodeFileSystem implements FileSystem {
  async readText(filePath: string): Promise<string> {
    return new TextDecoder().decode(await this.readBytes(filePath));
  }

  async readBytes(filePath: string): Promise<Uint8Array> {
    try {
      return await readFile(filePath);
    } catch (error) {
      throw isNotFound(error) ? new FileNotFoundError(filePath, { cause: error }) : error;
    }
  }

  async walk(directory: string): Promise<readonly DirectoryEntry[]> {
    let names: string[];
    try {
      names = await readdir(directory, { recursive: true });
    } catch (error) {
      throw isNotFound(error) ? new FileNotFoundError(directory, { cause: error }) : error;
    }
    const entries = await Promise.all(
      names.map(async (name) => ({
        path: name.split(path.sep).join('/'),
        kind: kindOf(await lstat(path.join(directory, name))),
      })),
    );
    return entries.toSorted(compareEntryPaths);
  }
}

function kindOf(stats: Awaited<ReturnType<typeof lstat>>): EntryKind {
  if (stats.isSymbolicLink()) {
    return 'symlink';
  }
  if (stats.isFile()) {
    return 'file';
  }
  return stats.isDirectory() ? 'directory' : 'other';
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
