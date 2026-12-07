// 网关文件集的清单哈希：update 导出后显示，activate 时 root 对拷进 root 区的同一批文件重算比对。
import { createHash } from 'node:crypto';

export interface ManifestEntry {
  /** 相对网关目录的路径 */
  readonly path: string;
  readonly content: Uint8Array;
}

const HASH_LENGTH = 16;

/** 每个文件一行 JSON [路径, 内容 sha256]：路径里的空白、换行都不会让两个文件集算出同一个值 */
export function computeManifestHash(entries: readonly ManifestEntry[]): string {
  const lines = entries
    .map((entry) => JSON.stringify([entry.path, sha256(entry.content)]))
    .toSorted((left, right) => (left < right ? -1 : Number(left > right)));
  return sha256(lines.join('\n')).slice(0, HASH_LENGTH);
}

function sha256(content: Uint8Array | string): string {
  return createHash('sha256').update(content).digest('hex');
}
