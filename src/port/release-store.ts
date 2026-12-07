// 组装版本目录要的文件操作（update 以你的账号、activate 以 root）：FileSystem 只读，写与换链接在这里。
import type { EntryKind } from './file-system.ts';

export interface ReleaseStore {
  /** 在 parent 下新建只有本账号能进的目录（名字不可预测） */
  makeTemporaryDirectory(parent: string, prefix: string): Promise<string>;
  /** mkdir -p，新建的最后一层设为 mode */
  makeDirectory(path: string, mode: number): Promise<void>;
  /** 新建或覆盖，写完设为 mode */
  writeFile(path: string, content: Uint8Array | string, mode: number): Promise<void>;
  /** 排他新建（O_CREAT|O_EXCL|O_NOFOLLOW）：path 已存在（含链接）就抛，写完设为 mode；写凭据用 */
  createExclusive(path: string, content: string, mode: number): Promise<void>;
  /** 不跟随链接读普通文件：最后一层是链接或不是普通文件就抛 */
  readRegularFile(path: string): Promise<Uint8Array>;
  rename(from: string, to: string): Promise<void>;
  /** 新建链接；path 已存在就抛 */
  makeSymlink(target: string, path: string): Promise<void>;
  /** rm -rf；不存在不报错 */
  removeTree(path: string): Promise<void>;
  /** 目录下的名字；目录不存在返回空 */
  list(directory: string): Promise<readonly string[]>;
  /** 不跟随链接；不存在返回 undefined */
  kind(path: string): Promise<EntryKind | undefined>;
  /** 属主改为 root:wheel（链接改链接自身）；以非 root 跑测试时的实现不改 */
  setRootOwner(path: string): Promise<void>;
  /** 属主改为 uid:gid（链接改链接自身）；以非 root 跑测试时的实现不改 */
  setOwner(path: string, uid: number, gid: number): Promise<void>;
}
