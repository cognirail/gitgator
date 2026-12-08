// install --dry-run 用：读 canary 照常调 GitHub；试写 contents 只记成 planned 并当作写成（201）。令牌不进记录。
import type { RecordDryRun } from '../domain/dry-run-record.ts';
import type { CanaryRead } from '../domain/read-token.ts';
import type { ContentsWrite, GithubContents } from '../port/github-contents.ts';

const CREATED = 201;

export class RecordingGithubContents implements GithubContents {
  private readonly contents: GithubContents;
  private readonly record: RecordDryRun;

  constructor(contents: GithubContents, record: RecordDryRun) {
    this.contents = contents;
    this.record = record;
  }

  readCanary(slug: string): Promise<CanaryRead> {
    return this.contents.readCanary(slug);
  }

  writeFile(slug: string, path: string): Promise<ContentsWrite> {
    this.record({ kind: 'planned', words: ['GitHub', 'PUT', `/repos/${slug}/contents/${path}`] });
    return Promise.resolve({ status: CREATED, isRateLimited: false });
  }
}
