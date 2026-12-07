// 只读令牌写进 Keychain：security -i 从 stdin 读命令，令牌不进 argv（同旧版 T.6d）。
// 拼命令前 owner 与令牌都过格式校验（无空白、无引号），拼出来就是一条确定的命令。
import { isGithubOwner } from '../domain/github.ts';
import { isReadTokenFormat } from '../domain/read-token.ts';
import type { ProcessRunner } from '../port/process-runner.ts';
import type { ReadTokenKeychain } from '../port/read-token-keychain.ts';

import { READ_TOKEN_SERVICE } from './keychain-read-token-store.ts';

const TIMEOUT_MS = 30_000;

export class KeychainReadTokenWriter implements ReadTokenKeychain {
  private readonly security: string;
  private readonly runner: ProcessRunner;

  constructor(security: string, runner: ProcessRunner) {
    this.security = security;
    this.runner = runner;
  }

  async save(owner: string, token: string): Promise<boolean> {
    if (!isGithubOwner(owner) || !isReadTokenFormat(token)) {
      throw new Error('refusing to build a security command from an invalid owner or token');
    }
    const command = [
      'add-generic-password',
      '-U',
      '-s',
      READ_TOKEN_SERVICE,
      '-a',
      owner,
      '-w',
      token,
    ];
    const result = await this.runner.run(this.security, ['-i'], {
      stdin: `${command.join(' ')}\n`,
      timeoutMs: TIMEOUT_MS,
    });
    return result.exitCode === 0;
  }
}
