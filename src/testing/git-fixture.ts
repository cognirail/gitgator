// 测试用临时 git 仓：真 git、隔离的 HOME 与全局配置，用完整个目录删掉。
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** 与网关一致用固定路径的 git，不从 PATH 找 */
export const GIT = '/usr/bin/git';

export class GitFixture {
  readonly root: string;
  readonly repository: string;
  readonly env: Readonly<Record<string, string>>;

  constructor() {
    this.root = mkdtempSync(path.join(tmpdir(), 'gitgator-git-'));
    this.repository = path.join(this.root, 'repo');
    this.env = {
      PATH: '/usr/bin:/bin',
      HOME: this.root,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: path.join(this.root, 'gitconfig'),
    };
    writeFileSync(this.env.GIT_CONFIG_GLOBAL ?? '', '[init]\n\tdefaultBranch = main\n');
    execFileSync(GIT, ['init', '-q', this.repository], { cwd: this.root, env: this.env });
  }

  git(...args: string[]): string {
    return execFileSync(GIT, args, {
      cwd: this.repository,
      env: this.env,
      encoding: 'utf8',
    }).trim();
  }

  write(file: string, content: string | Uint8Array): void {
    this.writeUntracked(file, content);
    this.git('add', '--', file);
  }

  writeUntracked(file: string, content: string | Uint8Array): void {
    const target = path.join(this.repository, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  /** 返回新提交的 oid；email 默认 t@example.com */
  commit(message: string, email = 't@example.com'): string {
    this.git(
      '-c',
      `user.email=${email}`,
      '-c',
      'user.name=t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      message,
    );
    return this.git('rev-parse', 'HEAD');
  }

  remove(): void {
    rmSync(this.root, { recursive: true, force: true });
  }
}
