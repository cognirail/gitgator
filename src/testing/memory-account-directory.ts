// 内存版账号目录：read 按 dscl 的输出格式回写（RealName 折到下一行，IsHidden 带 dsAttrTypeNative: 前缀）。
import type { AccountDirectory, AccountLookup } from '../port/account-directory.ts';

const FOLDED = new Set(['RealName']);
const NATIVE = new Set(['IsHidden']);

export class MemoryAccountDirectory implements AccountDirectory {
  readonly accounts = new Map<string, Map<string, string>>();
  readonly used: Set<number>;
  /** set 写入时改写值，模拟读回不一致 */
  corrupt: ((key: string, value: string) => string) | undefined;

  constructor(used: Iterable<number> = []) {
    this.used = new Set(used);
  }

  read(name: string, keys: readonly string[]): Promise<AccountLookup> {
    const record = this.accounts.get(name);
    if (record === undefined) {
      return Promise.resolve({ kind: 'absent' });
    }
    const lines = keys
      .filter((key) => record.has(key))
      .map((key) => {
        const value = record.get(key) ?? '';
        const label = NATIVE.has(key) ? `dsAttrTypeNative:${key}` : key;
        return FOLDED.has(key) ? `${label}:\n ${value}` : `${label}: ${value}`;
      });
    return Promise.resolve({ kind: 'present', text: `${lines.join('\n')}\n` });
  }

  usedUniqueIds(): Promise<ReadonlySet<number>> {
    return Promise.resolve(this.used);
  }

  create(name: string): Promise<void> {
    this.accounts.set(name, new Map());
    return Promise.resolve();
  }

  set(name: string, key: string, value: string): Promise<void> {
    const record = this.accounts.get(name);
    if (record === undefined) {
      return Promise.reject(new Error(`no account ${name}`));
    }
    record.set(key, this.corrupt === undefined ? value : this.corrupt(key, value));
    return Promise.resolve();
  }
}
