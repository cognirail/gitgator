// 测试用：LocalFiles + FileSystem 的内存覆盖层，写不落盘、记一行，之后同一路径读到写过的内容；没写过的照常读底层。
import { FileNotFoundError, type DirectoryEntry, type FileSystem } from '../port/file-system.ts';
import type { LocalFiles } from '../port/local-files.ts';

export class OverlayFiles implements LocalFiles, FileSystem {
  private readonly files: LocalFiles;
  private readonly fileSystem: FileSystem;
  private readonly written = new Map<string, Uint8Array>();
  private readonly removed = new Set<string>();
  readonly record: (line: string) => void;

  constructor(files: LocalFiles, fileSystem: FileSystem, record: (line: string) => void) {
    this.files = files;
    this.fileSystem = fileSystem;
    this.record = record;
  }

  private remember(path: string, content: Uint8Array): void {
    this.written.set(path, content);
    this.removed.delete(path);
  }

  async exists(path: string): Promise<boolean> {
    return this.written.has(path) || (!this.removed.has(path) && (await this.files.exists(path)));
  }

  writeText(path: string, text: string, mode: number): Promise<void> {
    this.record(`write ${path} (${mode.toString(8)})`);
    this.remember(path, new TextEncoder().encode(text));
    return Promise.resolve();
  }

  async copyOnce(from: string, to: string, mode: number): Promise<boolean> {
    if (await this.exists(to)) {
      return true;
    }
    let content: Uint8Array;
    try {
      content = await this.readBytes(from);
    } catch (error) {
      if (error instanceof FileNotFoundError) {
        return false;
      }
      throw error;
    }
    this.record(`copy ${from} → ${to} (${mode.toString(8)})`);
    this.remember(to, content);
    return true;
  }

  async readText(path: string): Promise<string> {
    return new TextDecoder().decode(await this.readBytes(path));
  }

  readBytes(path: string): Promise<Uint8Array> {
    const content = this.written.get(path);
    if (content !== undefined) {
      return Promise.resolve(content);
    }
    return this.removed.has(path)
      ? Promise.reject(new FileNotFoundError(path))
      : this.fileSystem.readBytes(path);
  }

  walk(directory: string): Promise<readonly DirectoryEntry[]> {
    return this.fileSystem.walk(directory);
  }

  makeDirectory(path: string): Promise<void> {
    this.record(`mkdir -p ${path}`);
    return Promise.resolve();
  }

  removeFile(path: string): Promise<void> {
    this.record(`rm ${path}`);
    this.written.delete(path);
    this.removed.add(path);
    return Promise.resolve();
  }
}
