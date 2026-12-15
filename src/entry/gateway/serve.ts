// gitgator-serve receive|visibility github.com/<owner>/<repo> | check —— 网关协议入口（gitgator 身份，经 sudo 进入）。
import path from 'node:path';

import { FetchGithubApi } from '../../adapter/fetch-github-api.ts';
import { FetchGitlabApi } from '../../adapter/fetch-gitlab-api.ts';
import { runWithInheritedStdio } from '../../adapter/inherited-process.ts';
import { ProcessCacheGit } from '../../adapter/process-cache-git.ts';
import { AUTH_HEADER_FILE, GatewayCheck } from '../../app/gateway-check.ts';
import { Serve } from '../../app/serve.ts';
import { isHealthy } from '../../domain/gateway-check-report.ts';
import { GITLAB_CREDENTIALS, gitlabCredentialConfig } from '../../domain/gitlab.ts';
import type { GitlabTokenSelf } from '../../port/gitlab-api.ts';

import { loadInstallation, type Installation } from './installation.ts';

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

async function check(installation: Installation, args: readonly string[]): Promise<number> {
  const { catalog, config } = installation;
  if (args.length > 0) {
    process.stderr.write(catalog.refusal({ code: 'usageCheck' }));
    return 1;
  }
  const report = await new GatewayCheck({
    config,
    verifyChain: installation.verifyChain,
    inspector: installation.inspector,
    fileSystem: installation.fileSystem,
    git: new ProcessCacheGit(config.git, installation.gitEnv, installation.runner),
    githubWith: (header): FetchGithubApi =>
      new FetchGithubApi(config.apiBase, header, installation.fileSystem, fetch),
    gitlabHosts: async (): Promise<readonly string[]> => {
      const hosts = await installation.policy.loadGitlabHosts();
      if (!hosts.ok) {
        throw new Error(catalog.gatewayNotice(hosts.notice));
      }
      return hosts.value;
    },
    gitlabTokenSelf: (host): Promise<GitlabTokenSelf> =>
      new FetchGitlabApi(
        {
          apiBase: config.gitlabApiBase,
          host,
          credentialsFile: path.join(config.home, GITLAB_CREDENTIALS),
        },
        installation.fileSystem,
        fetch,
      ).getTokenSelf(),
  }).run();
  process.stdout.write(`${catalog.gatewayCheck(report).join('\n')}\n`);
  return isHealthy(report) ? 0 : 1;
}

async function serve(installation: Installation, args: readonly string[]): Promise<number> {
  const { catalog, config } = installation;
  const header = path.join(config.home, AUTH_HEADER_FILE);
  const github = new FetchGithubApi(config.apiBase, header, installation.fileSystem, fetch);
  const gitlabEnv = {
    ...installation.gitEnv,
    ...gitlabCredentialConfig(path.join(config.home, GITLAB_CREDENTIALS)),
  };
  const outcome = await new Serve({
    config,
    verifyChain: installation.verifyChain,
    inspector: installation.inspector,
    fileSystem: installation.fileSystem,
    git: new ProcessCacheGit(config.git, installation.gitEnv, installation.runner),
    gitlabGit: new ProcessCacheGit(config.git, gitlabEnv, installation.runner),
    github,
    policy: installation.policy,
    sleep,
  }).run(args);
  switch (outcome.kind) {
    case 'refuse': {
      process.stderr.write(outcome.notices.map((notice) => catalog.refusal(notice)).join(''));
      return 1;
    }
    case 'visibility': {
      process.stdout.write(`${outcome.visibility}\n`);
      return 0;
    }
    case 'receivePack': {
      process.stderr.write(outcome.notices.map((notice) => catalog.warning(notice)).join(''));
      const configArgs = outcome.receiveConfig.flatMap((entry) => ['-c', entry]);
      return runWithInheritedStdio(
        config.git,
        [...configArgs, 'receive-pack', outcome.repositoryPath],
        { cwd: '/', env: { ...installation.gitEnv, ...outcome.hookEnv } },
      );
    }
  }
}

async function main(args: readonly string[]): Promise<number> {
  const installation = await loadInstallation();
  if (installation === undefined) {
    return 1;
  }
  return args[0] === 'check' ? check(installation, args.slice(1)) : serve(installation, args);
}

/** 任何未预期的错误都按拒绝退出：失败即关 */
try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(
    `\n[gitgator] ${error instanceof Error ? error.message : String(error)}\n\n`,
  );
  process.exitCode = 1;
}
