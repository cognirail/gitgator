// activate <哈希> <暂存目录>（root）：由你在自己的终端以 sudo -k /usr/bin/env -i <node> <本文件> 启动。
// 信任根与旧版相同：输入 sudo 密码的你，确认的是 update 打印的哈希；root 只认它拷进 root 区后重算出的同一个值。
// 候选版本的执行链用候选版本自己的 runtime/node 核（verify-release.ts），通过才换入口。
import path from 'node:path';

import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { ReleaseActivate } from '../../app/release-activate.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';
import { isNodeArchitecture, isPinnedArchive, nodeArchive } from '../../domain/node-runtime.ts';
import { RUNTIME_NODE } from '../../domain/release.ts';

const VERIFY_TIMEOUT_MS = 120_000;
const VERIFY_ENTRY = 'src/entry/gateway/verify-release.ts';

async function main(args: readonly string[]): Promise<number> {
  const architecture = process.arch;
  const [hash, staging] = args;
  if (
    hash === undefined ||
    staging === undefined ||
    args.length !== 2 ||
    !isNodeArchitecture(architecture)
  ) {
    process.stderr.write('usage: activate <hash> <staging>\n');
    return 1;
  }
  if (process.getuid?.() !== 0) {
    process.stderr.write('[gitgator] activate must run as root (sudo)\n');
    return 1;
  }
  const runner = new NodeProcessRunner();
  const outcome = await new ReleaseActivate({
    layout: PRODUCTION_LAYOUT,
    config: PRODUCTION_GATEWAY_CONFIG,
    fileSystem: new NodeFileSystem(),
    store: new NodeReleaseStore(true),
    runner,
    nodeArchive: nodeArchive(architecture),
    isPinnedArchive: (content): boolean => isPinnedArchive(architecture, content),
    verifyCandidate: async (release): Promise<readonly string[]> => {
      const result = await runner.run(
        path.join(release, RUNTIME_NODE),
        ['--disable-sigusr1', path.join(release, VERIFY_ENTRY)],
        { env: {}, cwd: '/', timeoutMs: VERIFY_TIMEOUT_MS, stdin: '' },
      );
      if (result.exitCode === 0) {
        return [];
      }
      const lines = result.stdout.split('\n').filter((line) => line !== '');
      return lines.length > 0 ? lines : [`verify exited ${String(result.exitCode)}`];
    },
  }).run(hash, staging);
  if (outcome.kind === 'refused') {
    process.stderr.write(`[gitgator] activate refused: ${JSON.stringify(outcome.issue)}\n`);
    return 1;
  }
  process.stdout.write(`${outcome.release}\n`);
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`[gitgator] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
