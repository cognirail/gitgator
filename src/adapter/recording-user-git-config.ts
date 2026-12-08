// install --dry-run 用：~/.gitconfig 的改写只记成 planned，改后的值留在内存里，同一进程后续 getAll 读到的是改后的值。
import type { RecordDryRun } from '../domain/dry-run-record.ts';
import type { UserGitConfig } from '../port/user-git-config.ts';

export class RecordingUserGitConfig implements UserGitConfig {
  private readonly config: UserGitConfig;
  private readonly record: RecordDryRun;
  private readonly changed = new Map<string, readonly string[] | undefined>();

  constructor(config: UserGitConfig, record: RecordDryRun) {
    this.config = config;
    this.record = record;
  }

  getAll(key: string): Promise<readonly string[] | undefined> {
    return this.changed.has(key) ? Promise.resolve(this.changed.get(key)) : this.config.getAll(key);
  }

  replaceAll(key: string, value: string): Promise<void> {
    this.record({ kind: 'planned', words: ['git', 'config', '--replace-all', key, value] });
    this.changed.set(key, [value]);
    return Promise.resolve();
  }

  async add(key: string, value: string): Promise<void> {
    this.record({ kind: 'planned', words: ['git', 'config', '--add', key, value] });
    this.changed.set(key, [...((await this.getAll(key)) ?? []), value]);
  }

  async drop(key: string, valuePattern: string): Promise<void> {
    this.record({ kind: 'planned', words: ['git', 'config', '--unset-all', key, valuePattern] });
    const pattern = new RegExp(valuePattern);
    const kept = ((await this.getAll(key)) ?? []).filter((value) => !pattern.test(value));
    this.changed.set(key, kept.length > 0 ? kept : undefined);
  }
}
