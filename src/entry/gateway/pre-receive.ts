// 缓存仓的 pre-receive（git receive-pack 以 gitgator 身份调用）：判决、转推、写推送日志。退出码非 0 即拒收。
import path from 'node:path';
import { text } from 'node:stream/consumers';

import { FetchGithubApi } from '../../adapter/fetch-github-api.ts';
import { FetchGitlabApi } from '../../adapter/fetch-gitlab-api.ts';
import { GitObjectSource } from '../../adapter/git-object-source.ts';
import { JsonlPushLog } from '../../adapter/jsonl-push-log.ts';
import { ProcessGatewayGit } from '../../adapter/process-gateway-git.ts';
import { AUTH_HEADER_FILE } from '../../app/gateway-check.ts';
import { readPushOptions, resolveHookContext } from '../../app/hook-context.ts';
import { PreReceive } from '../../app/pre-receive.ts';
import { PushScanner } from '../../app/push-scanner.ts';
import { GITLAB_CREDENTIALS } from '../../domain/gitlab.ts';

import { loadInstallation } from './installation.ts';

/** receive-pack 给的环境原样传给 git（GIT_DIR、对象目录与隔离区变量），值为 undefined 的去掉 */
function inheritedEnv(): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
}

async function main(): Promise<number> {
  const installation = await loadInstallation();
  if (installation === undefined) {
    return 1;
  }
  const { catalog, config, fileSystem, inspector, runner, policy } = installation;
  const gitlabHosts = await policy.loadGitlabHosts();
  if (!gitlabHosts.ok) {
    process.stderr.write(catalog.refusal(gitlabHosts.notice));
    return 1;
  }
  const context = await resolveHookContext(
    {
      slug: process.env.GITGATOR_SLUG,
      name: process.env.GITGATOR_NAME,
      gitlab: process.env.GITGATOR_GITLAB,
      pushOptions: readPushOptions(process.env),
      cwd: process.cwd(),
    },
    config,
    inspector,
    gitlabHosts.value,
  );
  if ('code' in context) {
    process.stderr.write(catalog.refusal(context));
    return 1;
  }
  const github =
    context.gitlab === undefined
      ? new FetchGithubApi(
          config.apiBase,
          path.join(config.home, AUTH_HEADER_FILE),
          fileSystem,
          fetch,
        )
      : new FetchGitlabApi(
          {
            apiBase: config.gitlabApiBase,
            host: context.gitlab.project.host,
            credentialsFile: path.join(config.home, GITLAB_CREDENTIALS),
          },
          fileSystem,
          fetch,
        );
  const env = inheritedEnv();
  const source = new GitObjectSource(
    { git: config.git, repository: process.cwd(), env },
    runner,
    fileSystem,
  );
  const outcome = await new PreReceive({
    git: new ProcessGatewayGit(config.git, env, runner),
    scanner: new PushScanner(source),
    github,
    policy,
    sleep: (milliseconds): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
      }),
    now: (): number => Date.now(),
  }).run({ ...context, input: await text(process.stdin) });
  process.stderr.write(outcome.notices.map((notice) => catalog.refusal(notice)).join(''));
  process.stderr.write(outcome.relay ?? '');
  if (outcome.audit !== undefined) {
    const log = new JsonlPushLog(
      config.log,
      () => new Date(),
      (message) => process.stderr.write(`${message}\n`),
    );
    await log.append(outcome.audit);
  }
  return outcome.isAllowed ? 0 : 1;
}

/** 任何未预期的错误都按拒收退出：失败即关 */
try {
  process.exitCode = await main();
} catch (error) {
  process.stderr.write(
    `\n[gitgator] ${error instanceof Error ? error.message : String(error)}\n\n`,
  );
  process.exitCode = 1;
}
