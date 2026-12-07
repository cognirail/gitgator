// update 与 activate 算清单哈希用同一个函数：一边以你的账号算给你确认，一边 root 对拷进 root 区的副本重算。
import { computeManifestHash, type ManifestEntry } from '../domain/manifest.ts';
import type { DirectoryEntry, FileSystem } from '../port/file-system.ts';
import type { ReleaseStore } from '../port/release-store.ts';

/** 目录里出现普通文件与目录以外的条目（链接、设备、fifo）就返回它，不算哈希 */
export function findIrregular(entries: readonly DirectoryEntry[]): DirectoryEntry | undefined {
  return entries.find((entry) => entry.kind !== 'file' && entry.kind !== 'directory');
}

export async function hashDirectory(
  fileSystem: FileSystem,
  store: ReleaseStore,
  directory: string,
): Promise<string | DirectoryEntry> {
  const entries = await fileSystem.walk(directory);
  const irregular = findIrregular(entries);
  if (irregular !== undefined) {
    return irregular;
  }
  const files: ManifestEntry[] = [];
  for (const entry of entries) {
    if (entry.kind === 'file') {
      files.push({
        path: entry.path,
        content: await store.readRegularFile(`${directory}/${entry.path}`),
      });
    }
  }
  return computeManifestHash(files);
}
