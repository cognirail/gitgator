import { constants } from 'node:fs';
import {
  chmod,
  lchown,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import type { EntryKind } from '../port/file-system.ts';
import type { ReleaseStore } from '../port/release-store.ts';

const ROOT_UID = 0;
const WHEEL_GID = 0;

export class NodeReleaseStore implements ReleaseStore {
  private readonly isOwnerChanged: boolean;

  /** isOwnerChanged：root 装机为 true；测试以普通账号跑为 false */
  constructor(isOwnerChanged: boolean) {
    this.isOwnerChanged = isOwnerChanged;
  }

  makeTemporaryDirectory(parent: string, prefix: string): Promise<string> {
    return mkdtemp(path.join(parent, prefix));
  }

  async makeDirectory(directory: string, mode: number): Promise<void> {
    await mkdir(directory, { recursive: true });
    await chmod(directory, mode);
  }

  async writeFile(file: string, content: Uint8Array | string, mode: number): Promise<void> {
    await writeFile(file, content, { mode });
    await chmod(file, mode);
  }

  async createExclusive(file: string, content: string, mode: number): Promise<void> {
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
    const handle = await open(file, flags, mode);
    try {
      await handle.writeFile(content);
      await handle.chmod(mode);
    } finally {
      await handle.close();
    }
  }

  async readRegularFile(file: string): Promise<Uint8Array> {
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) {
        throw new Error(`not a regular file: ${file}`);
      }
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  rename(from: string, to: string): Promise<void> {
    return rename(from, to);
  }

  makeSymlink(target: string, link: string): Promise<void> {
    return symlink(target, link);
  }

  removeTree(target: string): Promise<void> {
    return rm(target, { recursive: true, force: true });
  }

  async list(directory: string): Promise<readonly string[]> {
    try {
      return await readdir(directory);
    } catch (error) {
      if (isNotFound(error)) {
        return [];
      }
      throw error;
    }
  }

  async kind(target: string): Promise<EntryKind | undefined> {
    try {
      const stats = await lstat(target);
      if (stats.isSymbolicLink()) {
        return 'symlink';
      }
      if (stats.isFile()) {
        return 'file';
      }
      return stats.isDirectory() ? 'directory' : 'other';
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
  }

  setRootOwner(target: string): Promise<void> {
    return this.setOwner(target, ROOT_UID, WHEEL_GID);
  }

  async setOwner(target: string, uid: number, gid: number): Promise<void> {
    if (this.isOwnerChanged) {
      await lchown(target, uid, gid);
    }
  }
}

function isNotFound(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
