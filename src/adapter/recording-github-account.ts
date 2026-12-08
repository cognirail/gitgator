// install --dry-run 用：核令牌、查仓照常调 GitHub；建私有 canary 仓只记成 planned 并当作建成（201）。
import type { RecordDryRun } from '../domain/dry-run-record.ts';
import type { GithubAccount, UserProbe } from '../port/github-account.ts';

const CREATED = 201;

export class RecordingGithubAccount implements GithubAccount {
  private readonly account: GithubAccount;
  private readonly record: RecordDryRun;

  constructor(account: GithubAccount, record: RecordDryRun) {
    this.account = account;
    this.record = record;
  }

  getUser(): Promise<UserProbe> {
    return this.account.getUser();
  }

  repositoryStatus(slug: string): Promise<number | 'network'> {
    return this.account.repositoryStatus(slug);
  }

  createPrivateRepository(owner: string, name: string): Promise<number | 'network'> {
    this.record({
      kind: 'planned',
      words: ['GitHub', 'POST', 'repos', `${owner}/${name}`, 'private=true'],
    });
    return Promise.resolve(CREATED);
  }
}
