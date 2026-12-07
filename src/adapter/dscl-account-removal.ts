import type { AccountRemoval } from '../port/account-removal.ts';
import type { ProcessRunner } from '../port/process-runner.ts';

const DSCL = '/usr/bin/dscl';
const TIMEOUT_MS = 30_000;

export class DsclAccountRemoval implements AccountRemoval {
  private readonly runner: ProcessRunner;

  constructor(runner: ProcessRunner) {
    this.runner = runner;
  }

  async delete(name: string): Promise<void> {
    const result = await this.runner.run(DSCL, ['.', '-delete', `/Users/${name}`], {
      env: { PATH: '/usr/bin:/bin' },
      timeoutMs: TIMEOUT_MS,
      stdin: '',
    });
    if (result.exitCode !== 0) {
      throw new Error(`dscl -delete /Users/${name} failed: ${result.stderr.trim()}`);
    }
  }
}
