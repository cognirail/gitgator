// 只读令牌存在 macOS Keychain：通用密码，服务名固定，账号 = owner。令牌只从 security 的 stdout 读，不进 argv。
import type { ProcessRunner } from '../port/process-runner.ts';
import type { ReadTokenStore } from '../port/read-token-store.ts';

export const READ_TOKEN_SERVICE = 'gitgator-gh-read';
const TIMEOUT_MS = 10_000;

export class KeychainReadTokenStore implements ReadTokenStore {
  private readonly security: string;
  private readonly runner: ProcessRunner;

  constructor(security: string, runner: ProcessRunner) {
    this.security = security;
    this.runner = runner;
  }

  async find(owner: string): Promise<string | undefined> {
    const result = await this.runner.run(
      this.security,
      ['find-generic-password', '-s', READ_TOKEN_SERVICE, '-a', owner, '-w'],
      { timeoutMs: TIMEOUT_MS },
    );
    if (result.exitCode !== 0) {
      return undefined;
    }
    const token = result.stdout.replace(/\n$/, '');
    return token === '' ? undefined : token;
  }
}
