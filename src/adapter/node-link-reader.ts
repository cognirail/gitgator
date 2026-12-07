import { readlink } from 'node:fs/promises';

import type { LinkReader } from '../port/link-reader.ts';

const NOT_A_LINK = new Set(['ENOENT', 'EINVAL']);

export class NodeLinkReader implements LinkReader {
  async readLink(target: string): Promise<string | undefined> {
    try {
      return await readlink(target);
    } catch (error) {
      if (error instanceof Error && 'code' in error && NOT_A_LINK.has(String(error.code))) {
        return undefined;
      }
      throw new Error(`cannot read link ${target}`, { cause: error });
    }
  }
}
