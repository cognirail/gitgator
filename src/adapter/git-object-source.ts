// 用 git 命令行实现 ObjectSource：rev-list / diff-tree 列对象，cat-file --batch 读内容。任何 git 失败都抛错，由扫描器按拦截处理。
import path from 'node:path';

import { toByteText } from '../domain/scan/byte-text.ts';
import type { GitObject, GitObjectType } from '../domain/scan/git-object.ts';
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';
import type { ObjectListing, ObjectPath, ObjectSource } from '../port/object-source.ts';
import type { ProcessRunner, RunResult } from '../port/process-runner.ts';

export interface GitContext {
  readonly git: string;
  readonly repository: string;
  readonly env: Readonly<Record<string, string>>;
}

const GIT_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_GIT_OUTPUT_BYTES = 1024 * 1024 * 1024;
const OBJECT_TYPES = ['blob', 'tree', 'commit', 'tag'] as const satisfies readonly GitObjectType[];
const NEWLINE = 0x0a;
const MISSING_SUFFIX = ' missing';
/** 只认提交：同 oid 的树或 blob 不算目的地已有的提交 */
const COMMIT_PEEL = '^{commit}';

export class GitObjectSource implements ObjectSource {
  private readonly context: GitContext;
  private readonly runner: ProcessRunner;
  private readonly fileSystem: FileSystem;

  constructor(context: GitContext, runner: ProcessRunner, fileSystem: FileSystem) {
    this.context = context;
    this.runner = runner;
    this.fileSystem = fileSystem;
  }

  private async git(args: readonly string[], stdin: string): Promise<RunResult> {
    const result = await this.runner.run(this.context.git, args, {
      cwd: this.context.repository,
      env: this.context.env,
      stdin,
      timeoutMs: GIT_TIMEOUT_MS,
      maxOutputBytes: MAX_GIT_OUTPUT_BYTES,
    });
    if (result.exitCode !== 0) {
      throw new Error(
        `git ${args.join(' ')} failed (exit ${String(result.exitCode)}): ${result.stderr.trim()}`,
      );
    }
    return result;
  }
  async filterExistingCommits(oids: readonly string[]): Promise<readonly string[]> {
    const unique = [...new Set(oids)];
    if (unique.length === 0) {
      return [];
    }
    const result = await this.git(
      ['cat-file', '--batch-check'],
      unique.map((oid) => `${oid}${COMMIT_PEEL}\n`).join(''),
    );
    const lines = result.stdout.split('\n');
    return unique.filter((_, index) => lines[index]?.endsWith(MISSING_SUFFIX) === false);
  }

  async listNewObjects(tip: string, exclude: readonly string[]): Promise<ObjectListing> {
    const revisions = [tip, ...exclude.map((oid) => `^${oid}`)].map((line) => `${line}\n`).join('');
    const listed = await this.git(['rev-list', '--objects', '--boundary', '--stdin'], revisions);
    const boundary: string[] = [];
    const objects: ObjectPath[] = [];
    const newOids = new Set<string>();
    for (const line of listed.stdout.split('\n')) {
      if (line.startsWith('-')) {
        boundary.push(line.slice(1));
      } else if (line !== '') {
        const space = line.indexOf(' ');
        const oid = space === -1 ? line : line.slice(0, space);
        newOids.add(oid);
        objects.push({ oid, path: space === -1 ? '' : line.slice(space + 1) });
      }
    }
    // rev-list 同一对象只报第一次见到的路径：逐个新提交与父提交比，补全它出现的每条路径
    const commits = await this.git(['rev-list', '--stdin'], revisions);
    const changes = await this.git(
      ['diff-tree', '--stdin', '-r', '-t', '-m', '--root', '--no-renames', '--no-commit-id', '-z'],
      commits.stdout,
    );
    const fields = changes.stdout.split('\0');
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const oid = fields[index]?.split(' ', 4)[3];
      const changedPath = fields[index + 1];
      if (oid !== undefined && changedPath !== undefined && newOids.has(oid)) {
        objects.push({ oid, path: changedPath });
      }
    }
    return { objects, boundary };
  }

  async readObjects(queries: readonly string[]): Promise<readonly (GitObject | undefined)[]> {
    if (queries.length === 0) {
      return [];
    }
    const result = await this.git(
      ['cat-file', '--batch'],
      queries.map((query) => `${query}\n`).join(''),
    );
    return parseBatch(result.stdoutBytes, queries.length);
  }

  async readLfsObject(sha256: string): Promise<Uint8Array | undefined> {
    const common = await this.git(['rev-parse', '--git-common-dir'], '');
    const base = path.resolve(this.context.repository, common.stdout.trim());
    const file = path.join(base, 'lfs', 'objects', sha256.slice(0, 2), sha256.slice(2, 4), sha256);
    try {
      return await this.fileSystem.readBytes(file);
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        return undefined;
      }
      throw error;
    }
  }
}

/** cat-file --batch：每条是「<oid> <类型> <大小>\n<内容>\n」，查不到是「<查询> missing\n」 */
function parseBatch(output: Uint8Array, count: number): (GitObject | undefined)[] {
  const objects: (GitObject | undefined)[] = [];
  let position = 0;
  for (let index = 0; index < count; index++) {
    const lineEnd = output.indexOf(NEWLINE, position);
    if (lineEnd === -1) {
      throw new Error('git cat-file --batch ended early');
    }
    const headerText = toByteText(output.subarray(position, lineEnd));
    position = lineEnd + 1;
    // 查询本身可能带空格（路径），先按结尾认 missing，再按三个字段认对象
    if (headerText.endsWith(MISSING_SUFFIX)) {
      objects.push(undefined);
      continue;
    }
    const header = headerText.split(' ');
    const [oid, typeName, sizeText] = header;
    const type = OBJECT_TYPES.find((candidate) => candidate === typeName);
    if (oid === undefined || type === undefined || sizeText === undefined || header.length !== 3) {
      throw new Error(`git cat-file --batch: unexpected header ${headerText}`);
    }
    const size = Number(sizeText);
    const bodyEnd = position + size;
    if (!Number.isSafeInteger(size) || output[bodyEnd] !== NEWLINE) {
      throw new Error(`git cat-file --batch: object ${oid} is truncated`);
    }
    objects.push({ oid, type, body: toByteText(output.subarray(position, bodyEnd)) });
    position = bodyEnd + 1;
  }
  return objects;
}
