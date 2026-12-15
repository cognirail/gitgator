// 端到端测试用的安装目录：src 拷贝 + conf + policy + 启动器（解释器是跑测试的 node），不经 sudo、不校验执行链。
// 上游是本地 file:// 裸仓（GitLab 的在 gitlab/<主机>/<项目路径>.git）；GitHub 与 GitLab API 由调用方起一个本机替身，把地址传进来。
import { chmodSync, cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { formatGatewayConfig, GATEWAY_CONFIG_FILE } from '../domain/gateway-config.ts';

import { GIT, type GitFixture } from './git-fixture.ts';

const SOURCE = path.resolve(import.meta.dirname, '..');

export interface InstalledGateway {
  readonly fixture: GitFixture;
  /** 安装目录；git-remote-gitgator 启动器也在这里，加进 PATH 后 git 才找得到 helper */
  readonly library: string;
  readonly upstream: string;
  readonly log: string;
}

export interface InstallOptions {
  readonly apiBase: string;
  readonly passHosts?: string;
  readonly refuseRemoteHosts?: string;
  /** 策略里的 owners，默认 Halo */
  readonly owners?: readonly string[];
  /** 下面三份 GitLab 规则，一行一项；默认都为空 */
  readonly gitlabHosts?: string;
  readonly denyTags?: string;
  readonly allowAutoMerge?: string;
}

/** isEnvCleared：与生产的 gitgator-serve 一样经 env -i 启动解释器 */
function writeLauncher(file: string, entry: string, isEnvCleared = false): void {
  const interpreter = isEnvCleared ? `/usr/bin/env -i ${process.execPath}` : process.execPath;
  writeFileSync(file, `#!${interpreter} --disable-sigusr1\nimport('${entry}');\n`);
  chmodSync(file, 0o755);
}

/** 建安装目录，并把 fixture 当前提交克隆成上游 upstream/halo/demo.git */
export function installGateway(fixture: GitFixture, options: InstallOptions): InstalledGateway {
  const root = realpathSync(fixture.root);
  const library = path.join(root, 'lib');
  cpSync(SOURCE, path.join(library, 'src'), { recursive: true });
  writeFileSync(path.join(library, 'package.json'), '{ "type": "module" }\n');
  const log = path.join(root, 'push.jsonl');
  const config = formatGatewayConfig({
    library,
    home: path.join(root, 'home'),
    git: GIT,
    path: '/usr/bin:/bin',
    upstreamBase: `file://${root}/upstream/`,
    apiBase: options.apiBase,
    isChainChecked: false,
    log,
    isServeViaSudo: false,
    security: '/usr/bin/security',
    gitlabUpstreamBase: `file://${root}/gitlab/`,
    gitlabApiBase: `${options.apiBase}/`,
  });
  writeFileSync(path.join(library, GATEWAY_CONFIG_FILE), config);
  mkdirSync(path.join(library, 'policy'));
  const policy = {
    owners: `${(options.owners ?? ['Halo']).join('\n')}\n`,
    identity: 't <t@example.com>\n',
    keywords: 'projectx\n',
    allow: '',
    pass_hosts: options.passHosts ?? '',
    refuse_remote_hosts: options.refuseRemoteHosts ?? '',
    gitlab_hosts: options.gitlabHosts ?? '',
    deny_tags: options.denyTags ?? '',
    allow_auto_merge: options.allowAutoMerge ?? '',
  };
  for (const [name, text] of Object.entries(policy)) {
    writeFileSync(path.join(library, 'policy', name), text);
  }
  mkdirSync(path.join(library, 'hooks'));
  writeLauncher(path.join(library, 'hooks', 'pre-receive'), '../src/entry/gateway/pre-receive.ts');
  writeLauncher(path.join(library, 'gitgator-serve'), './src/entry/gateway/serve.ts', true);
  writeLauncher(path.join(library, 'git-remote-gitgator'), './src/entry/helper/remote.ts');
  mkdirSync(path.join(root, 'home'));
  fixture.write('a.txt', 'hello\n');
  fixture.commit('init');
  const upstream = path.join(root, 'upstream', 'halo', 'demo.git');
  fixture.git('clone', '-q', '--bare', fixture.repository, upstream);
  return { fixture, library, upstream, log };
}
