// 本地仓的推送目的地（以你的账号，旧版 local_repos + push_targets）：scanRoot 下往下 5 层的每个仓、每个 remote 的
// 全部推送地址（git remote get-url --push --all）。install 据此推荐 owners、列 pass_hosts 候选；认不出的地址（本地路径等）跳过。
import { parseRemoteUrl } from '../domain/remote-url.ts';
import type { ProcessRunner, RunResult } from '../port/process-runner.ts';

const TIMEOUT_MS = 60_000;
const IGNORED_FIND_ERRORS = [': Permission denied', ': Operation not permitted'];
const GIT_SUFFIX = '/.git';

export interface PushTarget {
  /** 小写主机名 */
  readonly host: string;
  /** 主机之后的部分，如 owner/repo.git */
  readonly path: string;
  readonly repository: string;
}

export interface PushTargetScan {
  readonly targets: readonly PushTarget[];
  /** find 报的、不是权限类的错误行（原样） */
  readonly errors: readonly string[];
}

export interface PushTargetSource {
  readonly runner: ProcessRunner;
  readonly git: string;
  readonly scanRoot: string;
  readonly env: Readonly<Record<string, string>>;
}

function lines(text: string): string[] {
  return text.split('\n').filter((line) => line !== '');
}

function run(
  source: PushTargetSource,
  command: string,
  args: readonly string[],
): Promise<RunResult> {
  return source.runner.run(command, args, { env: source.env, timeoutMs: TIMEOUT_MS, stdin: '' });
}

export async function scanPushTargets(source: PushTargetSource): Promise<PushTargetScan> {
  const found = await run(source, '/usr/bin/find', [
    source.scanRoot,
    '-maxdepth',
    '5',
    '-name',
    '.git',
    '(',
    '-type',
    'd',
    '-o',
    '-type',
    'f',
    ')',
    '-not',
    '-path',
    '*/.tmp/*',
    '-not',
    '-path',
    '*/node_modules/*',
  ]);
  const repositories = [
    ...new Set(
      lines(found.stdout)
        .filter((line) => line.endsWith(GIT_SUFFIX))
        .map((line) => line.slice(0, -GIT_SUFFIX.length)),
    ),
  ].toSorted((left, right) => left.localeCompare(right));
  const errors = lines(found.stderr).filter((line) =>
    IGNORED_FIND_ERRORS.every((suffix) => !line.endsWith(suffix)),
  );
  const targets = new Map<string, PushTarget>();
  for (const repository of repositories) {
    const found = await repositoryTargets(source, repository);
    for (const target of found) {
      targets.set(`${target.host}\t${target.path}\t${repository}`, target);
    }
  }
  return { targets: targets.values().toArray(), errors };
}

/** 失败的 git 调用（remote 删了一半等）当作没有地址 */
async function gitLines(source: PushTargetSource, args: readonly string[]): Promise<string[]> {
  const result = await run(source, source.git, args);
  return result.exitCode === 0 ? lines(result.stdout) : [];
}

async function repositoryTargets(
  source: PushTargetSource,
  repository: string,
): Promise<PushTarget[]> {
  const targets: PushTarget[] = [];
  const remotes = await gitLines(source, ['-C', repository, 'remote']);
  for (const remote of remotes) {
    const urls = await gitLines(source, [
      '-C',
      repository,
      'remote',
      'get-url',
      '--push',
      '--all',
      remote,
    ]);
    for (const url of urls) {
      const parsed = parseRemoteUrl(url.replace(/^gitgator::/, ''));
      if (parsed !== undefined) {
        targets.push({ host: parsed.host, path: parsed.path, repository });
      }
    }
  }
  return targets;
}
