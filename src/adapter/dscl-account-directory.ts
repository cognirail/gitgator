import type { AccountDirectory, AccountLookup } from '../port/account-directory.ts';
import type { ProcessRunner } from '../port/process-runner.ts';

const DSCL = '/usr/bin/dscl';
const TIMEOUT_MS = 30_000;
const RECORD_NOT_FOUND = 'eDSRecordNotFound';
const NO_SUCH_KEY = 'No such key';

export class DsclAccountDirectory implements AccountDirectory {
  private readonly runner: ProcessRunner;

  constructor(runner: ProcessRunner) {
    this.runner = runner;
  }

  private async dscl(args: readonly string[]): Promise<{ ok: boolean; out: string; err: string }> {
    const result = await this.runner.run(DSCL, ['.', ...args], {
      env: { PATH: '/usr/bin:/bin' },
      timeoutMs: TIMEOUT_MS,
      stdin: '',
    });
    return { ok: result.exitCode === 0, out: result.stdout, err: result.stderr };
  }

  async read(name: string, keys: readonly string[]): Promise<AccountLookup> {
    const result = await this.dscl(['-read', `/Users/${name}`, ...keys]);
    const output = result.out + result.err;
    if (output.includes(RECORD_NOT_FOUND)) {
      return { kind: 'absent' };
    }
    // 缺个别键时 dscl 非 0 退出但仍输出其余键：按存在处理，由属性判定是否本工具建的
    if (!result.ok && !output.includes(NO_SUCH_KEY)) {
      throw new Error(`dscl -read /Users/${name} failed: ${result.err.trim()}`);
    }
    return { kind: 'present', text: result.out };
  }

  async usedUniqueIds(): Promise<ReadonlySet<number>> {
    const result = await this.dscl(['-list', '/Users', 'UniqueID']);
    if (!result.ok) {
      throw new Error(`dscl -list /Users UniqueID failed: ${result.err.trim()}`);
    }
    const ids = result.out
      .split('\n')
      .map((line) => line.trim().split(/\s+/).at(-1) ?? '')
      .filter((value) => /^-?\d+$/.test(value))
      .map(Number);
    return new Set(ids);
  }

  async create(name: string): Promise<void> {
    const result = await this.dscl(['-create', `/Users/${name}`]);
    if (!result.ok) {
      throw new Error(`dscl -create /Users/${name} failed: ${result.err.trim()}`);
    }
  }

  async set(name: string, key: string, value: string): Promise<void> {
    const result = await this.dscl(['-create', `/Users/${name}`, key, value]);
    if (!result.ok) {
      throw new Error(`dscl -create /Users/${name} ${key} failed: ${result.err.trim()}`);
    }
  }
}
