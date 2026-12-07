// 第 5 步与 rotate 的测试环境：installGateway 的安装目录 + file:// 上游 + 你的配置 + stage4 标记。
// 以你的账号执行用 env -i 前缀代替 sudo（同一个测试账号）。
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { GIT, GitFixture } from './git-fixture.ts';
import { installGateway } from './installed-gateway.ts';

export interface CanaryWorld {
  readonly root: string;
  readonly home: string;
  readonly state: string;
  readonly userConfig: string;
  readonly upstreamRoot: string;
  readonly asUser: readonly string[];
  remove(): void;
}

export interface CanaryWorldOptions {
  readonly apiBase: string;
  /** 配置里额外的行，如 canary = … */
  readonly extraConfig?: string;
  readonly isStageFourDone?: boolean;
  /** 预先建好的空上游裸仓 owner/name（小写） */
  readonly upstreams?: readonly string[];
  /** 你的配置与网关策略里的 owners，默认 Halo（login 固定 Halo） */
  readonly owners?: readonly string[];
}

export function makeCanaryWorld(options: CanaryWorldOptions): CanaryWorld {
  const fixture = new GitFixture();
  const owners = options.owners ?? ['Halo'];
  const gateway = installGateway(fixture, { apiBase: options.apiBase, owners });
  const root = realpathSync(fixture.root);
  const home = path.join(root, 'home');
  const state = path.join(root, 'state');
  mkdirSync(state);
  if (options.isStageFourDone ?? true) {
    writeFileSync(path.join(state, 'stage4'), 'done\n');
  }
  const userConfig = path.join(root, '.config', 'gitgator', 'config');
  mkdirSync(path.dirname(userConfig), { recursive: true });
  writeFileSync(
    userConfig,
    `owners = ${owners.join(' ')}\nlogin = Halo\nidentity = t <t@example.com>\n${options.extraConfig ?? ''}`,
  );
  const upstreamRoot = path.join(root, 'upstream');
  const upstreams = options.upstreams ?? [];
  for (const slug of upstreams) {
    execFileSync(GIT, ['init', '-q', '--bare', path.join(upstreamRoot, `${slug}.git`)], {
      env: fixture.env,
    });
  }
  return {
    root,
    home,
    state,
    userConfig,
    upstreamRoot,
    asUser: [
      '/usr/bin/env',
      '-i',
      `HOME=${root}`,
      `PATH=${gateway.library}:/usr/bin:/bin`,
      'GIT_CONFIG_NOSYSTEM=1',
      `GIT_CONFIG_GLOBAL=${path.join(root, 'gitconfig')}`,
    ],
    remove: (): void => {
      fixture.remove();
    },
  };
}
