// LocalFiles 的 node:fs 实现。
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, open, rename, rm } from 'node:fs/promises';

import type { LocalFiles } from '../port/local-files.ts';

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

export class NodeLocalFiles implements LocalFiles {
  async exists(path: string): Promise<boolean> {
    try {
      await lstat(path);
      return true;
    } catch (error) {
      if (isMissing(error)) {
        return false;
      }
      throw error;
    }
  }

  async writeText(path: string, text: string, mode: number): Promise<void> {
    const temporary = `${path}.gitgator-new`;
    await rm(temporary, { force: true });
    const handle = await open(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      mode,
    );
    try {
      await handle.writeFile(text);
      await handle.chmod(mode);
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  }

  async copyOnce(from: string, to: string, mode: number): Promise<boolean> {
    if (await this.exists(to)) {
      return true;
    }
    try {
      await copyFile(from, to, constants.COPYFILE_EXCL);
    } catch (error) {
      if (isMissing(error)) {
        return false;
      }
      throw error;
    }
    await chmod(to, mode);
    return true;
  }
}
