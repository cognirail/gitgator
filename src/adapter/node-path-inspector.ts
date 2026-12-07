import { constants } from 'node:fs';
import { access, lstat, readdir, realpath } from 'node:fs/promises';

import type { EntryKind } from '../port/file-system.ts';
import type { PathInspector, PathStatus } from '../port/path-inspector.ts';

const PERMISSION_BITS = 0o7777;

export class NodePathInspector implements PathInspector {
  async status(path: string): Promise<PathStatus | undefined> {
    try {
      const stats = await lstat(path);
      return {
        kind: kindOf(stats),
        uid: stats.uid,
        gid: stats.gid,
        mode: stats.mode & PERMISSION_BITS,
      };
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  async realPath(path: string): Promise<string | undefined> {
    try {
      return await realpath(path);
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  async list(directory: string): Promise<readonly string[]> {
    try {
      const names = await readdir(directory);
      return names.toSorted((left, right) => (left < right ? -1 : Number(left > right)));
    } catch (error) {
      if (isNotFound(error)) {
        return [];
      }
      throw error;
    }
  }

  async isExecutable(path: string): Promise<boolean> {
    try {
      await access(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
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
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}
