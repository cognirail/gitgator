// README 动图的演示环境：复用 e2e 夹具起真 helper + 网关 + 扫描（不经 sudo），上游是本地裸仓，GitHub API 是本机替身。
// 另起一个 git http-backend 当放行 host（gitlab.localhost，libcurl 把 *.localhost 解析到本机）。
// 用法：node docs/demo/world.ts <状态目录>；写好 <状态目录>/env.sh 后常驻，收到 SIGTERM 退出并删掉临时目录。
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';

import { startFakeGithubApi } from '../../src/testing/fake-github-api.ts';
import { GIT, GitFixture } from '../../src/testing/git-fixture.ts';
import { installGateway } from '../../src/testing/installed-gateway.ts';

const stateDirectory = process.argv[2];
if (stateDirectory === undefined) {
  throw new Error('usage: node docs/demo/world.ts <state-directory>');
}

const OWNER = 'halo';
const NAME = 'Halo';
const EMAIL = 'halo@users.noreply.github.com';
const PASS_HOST = 'gitlab.localhost';
/** 固定端口：tape 里要逐字敲出放行 host 的地址 */
const PASS_PORT = 8929;
const KEYWORD = 'acme-corp';

/** 放行 host 的替身：把请求交给 git http-backend（CGI），仓根下的仓都可推 */
function startPassHost(projectRoot: string): Promise<void> {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    const backend = spawn(GIT, ['http-backend'], {
      env: {
        PATH: '/usr/bin:/bin',
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: request.method ?? 'GET',
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        REMOTE_USER: 'demo',
      },
    });
    request.pipe(backend.stdin);
    const chunks: Buffer[] = [];
    backend.stdout.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    backend.once('close', () => {
      const output = Buffer.concat(chunks);
      const split = output.indexOf('\r\n\r\n');
      const head = output.subarray(0, split).toString('latin1');
      let status = 200;
      for (const line of head.split('\r\n')) {
        const colon = line.indexOf(':');
        const header = line.slice(0, colon);
        const value = line.slice(colon + 1).trim();
        if (header.toLowerCase() === 'status') {
          status = Number(value.slice(0, 3));
        } else {
          response.setHeader(header, value);
        }
      }
      response.writeHead(status);
      response.end(output.subarray(split + 4));
    });
  });
  return new Promise((resolve) => {
    server.listen(PASS_PORT, '127.0.0.1', resolve);
  });
}

const api = await startFakeGithubApi({ repositories: [`${OWNER}/notes`] });
const fixture = new GitFixture();
const gateway = installGateway(fixture, {
  apiBase: api.base,
  owners: [OWNER],
  passHosts: `${PASS_HOST}\n`,
  refuseRemoteHosts: `${PASS_HOST}\n`,
});
const policy = path.join(gateway.library, 'policy');
writeFileSync(path.join(policy, 'lang'), 'en\n');
writeFileSync(path.join(policy, 'identity'), `${NAME} <${EMAIL}>\n`);
writeFileSync(path.join(policy, 'keywords'), `${KEYWORD}\n`);

// 私有仓 halo/notes 与放行 host 上的 team/app 各给一个裸上游
const upstreamRoot = path.dirname(path.dirname(gateway.upstream));
fixture.git(
  'clone',
  '-q',
  '--bare',
  fixture.repository,
  path.join(upstreamRoot, OWNER, 'notes.git'),
);
const passRoot = path.join(fixture.root, 'pass-host');
mkdirSync(passRoot);
const passRepository = path.join(passRoot, 'team', 'app.git');
fixture.git('clone', '-q', '--bare', fixture.repository, passRepository);
execFileSync(GIT, ['--git-dir', passRepository, 'config', 'http.receivepack', 'true']);
await startPassHost(passRoot);

// 录制用的仓：与用户机器上装好之后同形（全局 pushInsteadOf，remote 不变）
const home = path.join(fixture.root, 'home');
const gitconfig = path.join(home, '.gitconfig');
writeFileSync(
  gitconfig,
  [
    '[init]\n\tdefaultBranch = main',
    `[user]\n\tname = ${NAME}\n\temail = ${EMAIL}`,
    '[url "gitgator::https://"]\n\tpushInsteadOf = https://',
    '[advice]\n\tdetachedHead = false',
    '',
  ].join('\n'),
);
fixture.git('remote', 'add', 'origin', `https://github.com/${OWNER}/demo.git`);

// 用户这一侧的配置文件，tape 里 cat / grep 给人看规则写在哪；取值与上面写进网关 policy 的同源
const userConfig = path.join(home, '.config', 'gitgator');
mkdirSync(userConfig, { recursive: true });
writeFileSync(
  path.join(userConfig, 'config'),
  [
    `login = ${OWNER}`,
    `owners = ${OWNER}`,
    `identity = ${NAME} <${EMAIL}>`,
    'lang = en',
    `pass_hosts = ${PASS_HOST}`,
    `refuse_remote_hosts = ${PASS_HOST}`,
    '',
  ].join('\n'),
);
writeFileSync(path.join(userConfig, 'keywords'), `${KEYWORD}\n`);

const environment = {
  HOME: home,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: gitconfig,
  PATH: `${gateway.library}:/usr/bin:/bin`,
  PS1: '$ ',
  BASH_SILENCE_DEPRECATION_WARNING: '1',
  /** 误报场景里替 `gitgator allow add` 写例外（真命令要 sudo 写 root 的规则目录） */
  DEMO_ALLOW: path.join(policy, 'allow'),
};
writeFileSync(
  path.join(stateDirectory, 'env.sh'),
  Object.entries(environment)
    .map(([key, value]) => `export ${key}='${value}'`)
    .join('\n') + `\ncd '${fixture.repository}'\n`,
);

process.once('SIGTERM', () => {
  api.close();
  fixture.remove();
  process.exit(0);
});
