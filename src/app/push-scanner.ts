// 扫描一次推送新增的全部对象：提交（说明与身份）、树（文件名）、blob（内容，含二进制）、附注 tag，外加 ref 名。
// 目的地已有的提交排除；blob 与树只报边界提交上同路径旧版本里没有的行；同一对象在每条路径各判一次（allow 与旧版本按路径不同）。
import { allowedRulesFor, type AllowEntry } from '../domain/scan/allow-list.ts';
import { toByteText, utf8ToByteText } from '../domain/scan/byte-text.ts';
import { readLfsPointer, readTreeNames, type GitObject } from '../domain/scan/git-object.ts';
import type { Rule } from '../domain/scan/rules.ts';
import { scanText, type Hit } from '../domain/scan/scan-text.ts';
import { isZeroOid, type RefUpdate } from '../domain/receive.ts';
import type { ObjectPath, ObjectSource } from '../port/object-source.ts';

/** 路径带空白时加引号（JSON 转义），命中位置才看得出路径在哪结束 */
function quotePath(filePath: string): string {
  return /\s/.test(filePath) ? JSON.stringify(filePath) : filePath;
}

export interface ScanPolicy {
  readonly rules: readonly Rule[];
  /** 已按本仓筛过的 allow 条目 */
  readonly allowEntries: readonly AllowEntry[];
}

export interface ContentHit extends Hit {
  /** blob 内容命中时的文件路径：allow 只能放过这一类 */
  readonly filePath: string | undefined;
}

export interface ScanReport {
  readonly hits: readonly ContentHit[];
  /** LFS 指针指向的真实内容本地没有：读不到就拦 */
  readonly unreadableLfs: readonly { readonly location: string; readonly sha256: string }[];
}

const SHORT_OID = 8;

export class PushScanner {
  private readonly source: ObjectSource;

  constructor(source: ObjectSource) {
    this.source = source;
  }

  /** ref 名本身也扫；每个更新列出目的地没有的对象，多个 ref 合并去重 */
  private async collect(
    updates: readonly RefUpdate[],
    knownOids: readonly string[],
    rules: readonly Rule[],
    hits: ContentHit[],
  ): Promise<ObjectCollector> {
    const known = await this.source.filterExistingCommits(knownOids);
    const listing = new ObjectCollector();
    for (const update of updates) {
      if (isZeroOid(update.newOid)) {
        continue;
      }
      const refText = utf8ToByteText(update.ref);
      const refHits = scanText({ location: `ref ${update.ref}`, text: refText, rules });
      hits.push(...withoutFile(refHits));
      const exclude = known.filter((oid) => oid !== update.newOid);
      if (!isZeroOid(update.oldOid)) {
        exclude.push(...(await this.source.filterExistingCommits([update.oldOid])));
      }
      listing.add(await this.source.listNewObjects(update.newOid, exclude));
    }
    return listing;
  }

  /** 一个对象在一条路径上：内容按旧版本减掉已有行；LFS 指针再扫真实内容，读不到记下来 */
  private async scanObject(
    target: ObjectPath,
    object: GitObject,
    context: ObjectScanContext,
  ): Promise<void> {
    const shortOid = object.oid.slice(0, SHORT_OID);
    const location =
      target.path === '' ? `${object.type} ${shortOid}` : `${quotePath(target.path)} (${shortOid})`;
    const isFileContent = object.type === 'blob' && target.path !== '';
    const allowedRules = isFileContent
      ? allowedRulesFor(context.policy.allowEntries, utf8ToByteText(target.path))
      : [];
    const filePath = isFileContent ? target.path : undefined;
    const { rules } = context.policy;
    const text =
      object.type === 'tree' ? readTreeNames(object.body, object.oid.length) : object.body;
    const oldLines = context.oldLines.get(oldKey(object.type, target.path));
    const found = scanText({ location, text, rules, oldLines, allowedRules });
    context.hits.push(...found.map((hit) => ({ ...hit, filePath })));
    const lfs = object.type === 'blob' ? readLfsPointer(object.body) : undefined;
    if (lfs === undefined) {
      return;
    }
    const real = await this.source.readLfsObject(lfs);
    if (real === undefined) {
      context.unreadableLfs.push({ location, sha256: lfs });
      return;
    }
    const lfsHits = scanText({
      location: `${location} [LFS]`,
      text: toByteText(real),
      rules,
      allowedRules,
    });
    context.hits.push(...lfsHits.map((hit) => ({ ...hit, filePath })));
  }

  /** 边界提交 × 新对象路径：取同路径旧版本的行集（空路径即 `<提交>:`，取根树）；带换行的路径不查（会把 cat-file 的一行查询拆成两行），按全新内容扫 */
  private async readOldVersions(
    boundary: readonly string[],
    objects: readonly ObjectPath[],
  ): Promise<Map<string, Set<string>>> {
    const old = new Map<string, Set<string>>();
    const paths = [...new Set(objects.map((object) => object.path))].filter(
      (path) => !path.includes('\n'),
    );
    const queries = boundary.flatMap((commit) =>
      paths.map((path) => ({ path, query: `${commit}:${path}` })),
    );
    const found = await this.source.readObjects(queries.map((query) => query.query));
    for (const [index, object] of found.entries()) {
      const query = queries[index];
      if (
        object === undefined ||
        query === undefined ||
        (object.type !== 'blob' && object.type !== 'tree')
      ) {
        continue;
      }
      const key = oldKey(object.type, query.path);
      const lines = old.get(key) ?? new Set<string>();
      const text =
        object.type === 'tree' ? readTreeNames(object.body, object.oid.length) : object.body;
      for (const line of text.split('\n')) {
        lines.add(line);
      }
      old.set(key, lines);
    }
    return old;
  }

  private async readContents(objects: readonly ObjectPath[]): Promise<Map<string, GitObject>> {
    const oids = [...new Set(objects.map((object) => object.oid))];
    const found = await this.source.readObjects(oids);
    const contents = new Map<string, GitObject>();
    for (const object of found) {
      if (object !== undefined) {
        contents.set(object.oid, object);
      }
    }
    return contents;
  }

  /** knownOids：目的地当前已有的对象（GitHub refs 快照里的 oid） */
  async scan(
    updates: readonly RefUpdate[],
    knownOids: readonly string[],
    policy: ScanPolicy,
  ): Promise<ScanReport> {
    const hits: ContentHit[] = [];
    const listing = await this.collect(updates, knownOids, policy.rules, hits);
    const context: ObjectScanContext = {
      policy,
      oldLines: await this.readOldVersions(listing.boundary, listing.objects),
      hits,
      unreadableLfs: [],
    };
    const contents = await this.readContents(listing.objects);
    for (const target of listing.objects) {
      const object = contents.get(target.oid);
      if (object === undefined) {
        throw new Error(`object ${target.oid} is missing`);
      }
      await this.scanObject(target, object, context);
    }
    return { hits, unreadableLfs: context.unreadableLfs };
  }
}

interface ObjectScanContext {
  readonly policy: ScanPolicy;
  readonly oldLines: ReadonlyMap<string, ReadonlySet<string>>;
  readonly hits: ContentHit[];
  readonly unreadableLfs: { location: string; sha256: string }[];
}

/** 多个 ref 的对象合并去重：(对象, 路径) 一样只留一条 */
class ObjectCollector {
  private readonly seenObjects = new Set<string>();
  private readonly seenBoundary = new Set<string>();
  readonly objects: ObjectPath[] = [];
  readonly boundary: string[] = [];

  add(listing: {
    readonly objects: readonly ObjectPath[];
    readonly boundary: readonly string[];
  }): void {
    for (const object of listing.objects) {
      const key = `${object.oid}\0${object.path}`;
      if (!this.seenObjects.has(key)) {
        this.seenObjects.add(key);
        this.objects.push(object);
      }
    }
    for (const commit of listing.boundary) {
      if (!this.seenBoundary.has(commit)) {
        this.seenBoundary.add(commit);
        this.boundary.push(commit);
      }
    }
  }
}

function oldKey(type: string, path: string): string {
  return `${type}\0${path}`;
}

function withoutFile(hits: readonly Hit[]): ContentHit[] {
  return hits.map((hit) => ({ ...hit, filePath: undefined }));
}
