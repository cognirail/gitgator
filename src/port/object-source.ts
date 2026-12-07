// 扫描器读 git 对象的接口：网关在缓存裸仓里读，客户端预检在工作仓里读，扫描判据只认这个接口。
import type { GitObject } from '../domain/scan/git-object.ts';

export interface ObjectPath {
  readonly oid: string;
  /** 提交、附注 tag、根树为空串 */
  readonly path: string;
}

export interface ObjectListing {
  /** 本次新增对象，同一对象出现在几条路径就有几条 */
  readonly objects: readonly ObjectPath[];
  /** 新提交的父提交里已被排除的那些：它们上的同路径对象就是目的地旧版本 */
  readonly boundary: readonly string[];
}

export interface ObjectSource {
  /** 只留本地确有的提交，保持顺序、去重 */
  filterExistingCommits(oids: readonly string[]): Promise<readonly string[]>;
  /** tip 可达、exclude 不可达的全部对象 */
  listNewObjects(tip: string, exclude: readonly string[]): Promise<ObjectListing>;
  /** 每个查询是 oid 或 <提交>:<路径>；查不到的位置为 undefined */
  readObjects(queries: readonly string[]): Promise<readonly (GitObject | undefined)[]>;
  /** 本地 LFS 存储里的真实内容，没有返回 undefined */
  readLfsObject(sha256: string): Promise<Uint8Array | undefined>;
}
