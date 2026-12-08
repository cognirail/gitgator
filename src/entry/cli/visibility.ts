// gitgator visibility [owner/repo]：问网关（以 gitgator 身份、sudo -n）这个仓是 private / public / unknown。
// 不给参数取当前目录仓的 remote.origin.url（同旧版 cmd_visibility 的 slug_of）。
import { GITHUB_HOST, parseGithubRepository } from '../../domain/github.ts';
import { parseRemoteUrl } from '../../domain/remote-url.ts';

import type { CliCommand, CliContext } from './context.ts';
import { refuse, usageError, type DailyPorts } from './daily-ports.ts';
import { productionPorts } from './daily-wiring.ts';

function originSlug(url: string | undefined): string | undefined {
  const remote = url === undefined ? undefined : parseRemoteUrl(url);
  return remote?.host === GITHUB_HOST ? parseGithubRepository(remote.path)?.slug : undefined;
}

export async function runVisibility(
  context: CliContext,
  ports: DailyPorts,
  args: readonly string[],
): Promise<number> {
  const [reference] = args;
  if (args.length > 1) {
    return usageError(context, 'visibility [owner/repo]');
  }
  const slug =
    reference === undefined
      ? originSlug(await ports.originUrl())
      : parseGithubRepository(reference)?.slug;
  if (slug === undefined) {
    return refuse(context, { code: 'repositoryUnknown', value: reference ?? 'remote.origin.url' });
  }
  const result = await ports.visibility(slug);
  const word = result.stdout.trim();
  if (word === '' || result.exitCode !== 0) {
    return refuse(context, { code: 'visibilityFailed', slug, detail: result.stderr.trim() });
  }
  context.write(`${slug}  ${word}\n`);
  return 0;
}

export const visibilityCommand: CliCommand = (context, args) =>
  runVisibility(context, productionPorts(context), args);
