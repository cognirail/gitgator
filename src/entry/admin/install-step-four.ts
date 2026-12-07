// install 第 4 步 <你的账号短名>（root）：在首次 activate 之后，由你在自己的终端以
// sudo -k /usr/bin/env -i <node> <本文件> <短名> 启动。env -i 清掉了 SUDO_USER，账号名由参数给，
// 写进 sudoers 前校验格式、并要求本机确有这个账号。拒绝时 stderr 写拒因（JSON；批 4 渲染成文案），退出 1。
import path from 'node:path';

import { DsclAccountDirectory } from '../../adapter/dscl-account-directory.ts';
import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { GatewayPolicy } from '../../app/gateway-policy.ts';
import { InstallStepFour } from '../../app/install-step-four.ts';
import { GATEWAY_ACCOUNT } from '../../domain/gateway-account.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';
import { isSudoersUsername } from '../../domain/sudoers.ts';
import { selectCatalog } from '../../i18n/catalog.ts';

const SUDOERS_FILE = '/etc/sudoers.d/gitgator';
const LOG_DIRECTORY = '/var/log/gitgator';

async function main(args: readonly string[]): Promise<number> {
  const [invoker] = args;
  if (invoker === undefined || args.length !== 1) {
    process.stderr.write('usage: install-step-four <your short user name>\n');
    return 1;
  }
  if (process.getuid?.() !== 0) {
    process.stderr.write('[gitgator] install step 4 must run as root (sudo)\n');
    return 1;
  }
  const runner = new NodeProcessRunner();
  const accounts = new DsclAccountDirectory(runner);
  const lookup = isSudoersUsername(invoker)
    ? await accounts.read(invoker, ['UniqueID'])
    : { kind: 'absent' };
  if (lookup.kind !== 'present') {
    process.stderr.write(`[gitgator] no such local account: ${JSON.stringify(invoker)}\n`);
    return 1;
  }
  const fileSystem = new NodeFileSystem();
  const config = PRODUCTION_GATEWAY_CONFIG;
  const policy = new GatewayPolicy(path.join(PRODUCTION_LAYOUT.entry, 'policy'), fileSystem);
  const catalog = selectCatalog(await policy.loadLanguage());
  const outcome = await new InstallStepFour({
    paths: {
      entry: PRODUCTION_LAYOUT.entry,
      sudoersFile: SUDOERS_FILE,
      logDirectory: LOG_DIRECTORY,
      state: PRODUCTION_LAYOUT.state,
      home: config.home,
      git: config.git,
      gitPath: config.path,
    },
    accounts,
    inspector: new NodePathInspector(),
    fileSystem,
    store: new NodeReleaseStore(true),
    runner,
    asGateway: [
      '/usr/bin/sudo',
      '-u',
      GATEWAY_ACCOUNT.name,
      '/usr/bin/env',
      '-i',
      `HOME=${config.home}`,
      `PATH=${config.path}`,
    ],
    sudoersNote: (user): string => catalog.sudoersNote(user),
    now: (): Date => new Date(),
  }).run(invoker);
  if (outcome.kind === 'refused') {
    process.stderr.write(`[gitgator] install step 4 refused: ${JSON.stringify(outcome.issue)}\n`);
    return 1;
  }
  process.stdout.write(`gitgator uid ${String(outcome.uniqueId)}\n`);
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`[gitgator] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
