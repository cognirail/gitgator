// install --dry-run 用：建账号、设属性只记成 planned；记下的账号与属性按 dscl . -read 的格式读回，后续判定接得上。
import type { RecordDryRun } from '../domain/dry-run-record.ts';
import type { AccountDirectory, AccountLookup } from '../port/account-directory.ts';

export class RecordingAccountDirectory implements AccountDirectory {
  private readonly directory: AccountDirectory;
  private readonly record: RecordDryRun;
  private readonly created = new Map<string, Map<string, string>>();

  constructor(directory: AccountDirectory, record: RecordDryRun) {
    this.directory = directory;
    this.record = record;
  }

  read(name: string, keys: readonly string[]): Promise<AccountLookup> {
    const values = this.created.get(name);
    if (values === undefined) {
      return this.directory.read(name, keys);
    }
    const text = keys
      .filter((key) => values.has(key))
      .map((key) => `${key}: ${values.get(key) ?? ''}\n`)
      .join('');
    return Promise.resolve({ kind: 'present', text });
  }

  async usedUniqueIds(): Promise<ReadonlySet<number>> {
    const used = new Set(await this.directory.usedUniqueIds());
    for (const values of this.created.values()) {
      const id = Number(values.get('UniqueID'));
      if (Number.isInteger(id)) {
        used.add(id);
      }
    }
    return used;
  }

  create(name: string): Promise<void> {
    this.record({ kind: 'planned', words: ['dscl', '.', '-create', `/Users/${name}`] });
    this.created.set(name, new Map());
    return Promise.resolve();
  }

  set(name: string, key: string, value: string): Promise<void> {
    this.record({ kind: 'planned', words: ['dscl', '.', '-create', `/Users/${name}`, key, value] });
    this.created.get(name)?.set(key, value);
    return Promise.resolve();
  }
}
