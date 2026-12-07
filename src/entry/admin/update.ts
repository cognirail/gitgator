// update [<rev>]（你的账号，不经 sudo）：从本源码仓导出 <rev>（默认 HEAD），stdout 写「暂存目录<TAB>哈希<TAB>提交」，
// stderr 提示下一步 activate 的命令。拒绝时 stderr 写拒因（JSON；交互 CLI 在批 4 渲染成文案），退出 1。
import os from 'node:os';
import path from 'node:path';

import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { NodeReleaseStore } from '../../adapter/node-release-store.ts';
import { ReleaseUpdate } from '../../app/release-update.ts';
import { GATEWAY_CONFIG_FILE } from '../../domain/gateway-config.ts';
import { PRODUCTION_GATEWAY_CONFIG, PRODUCTION_LAYOUT } from '../../domain/install-layout.ts';
import { isNodeArchitecture, isPinnedArchive, nodeArchive } from '../../domain/node-runtime.ts';
import { NODE_ARCHIVE_FILE, RUNTIME_NODE } from '../../domain/release.ts';

const REPOSITORY = path.resolve(import.meta.dirname, '..', '..', '..');
const ACTIVATE_ENTRY = 'src/entry/admin/activate.ts';
const DOWNLOAD_TIMEOUT_MS = 300_000;
const DIFF = '/usr/bin/diff';
const DIFF_TIMEOUT_MS = 60_000;
/** 源码与策略全量差异也远小于此；超了 runner 会抛，宁可报错不截断 */
const DIFF_MAX_BYTES = 64 * 1024 * 1024;

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) {
    throw new Error(`download ${url} failed: HTTP ${String(response.status)}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * 已装过：用安装目录里 root 所有、执行链校验过的 node 与 activate（你的账号改不到）。
 * 首装或从旧版迁移：还没有可信的 root 侧代码，只能用本仓与当前 node，信任根是输入 sudo 密码的你（与旧版相同）。
 */
async function activateCommand(): Promise<string> {
  const installed = PRODUCTION_LAYOUT.entry;
  const node = path.join(installed, RUNTIME_NODE);
  const entry = path.join(installed, ACTIVATE_ENTRY);
  const inspector = new NodePathInspector();
  if (
    (await inspector.realPath(node)) !== undefined &&
    (await inspector.realPath(entry)) !== undefined
  ) {
    return `${node} --disable-sigusr1 ${entry}`;
  }
  return `${process.execPath} ${path.join(REPOSITORY, ACTIVATE_ENTRY)}`;
}

/** 旧版 U.5：确认前展示已装版本与暂存目录的差异（只展示，diff 退出码不参与判断）；首装没有已装版本，不比 */
async function showDifference(runner: NodeProcessRunner, staging: string): Promise<void> {
  const installed = PRODUCTION_LAYOUT.entry;
  if ((await new NodePathInspector().realPath(installed)) === undefined) {
    return;
  }
  const excluded = [GATEWAY_CONFIG_FILE, path.dirname(RUNTIME_NODE), NODE_ARCHIVE_FILE].flatMap(
    (name) => ['-x', name],
  );
  const result = await runner.run(DIFF, ['-ru', ...excluded, `${installed}/`, staging], {
    timeoutMs: DIFF_TIMEOUT_MS,
    maxOutputBytes: DIFF_MAX_BYTES,
  });
  process.stderr.write(result.stdout);
}

async function main(args: readonly string[]): Promise<number> {
  const architecture = process.arch;
  if (!isNodeArchitecture(architecture) || args.length > 1) {
    process.stderr.write('usage: update [<rev>] (macOS arm64 / x64)\n');
    return 1;
  }
  const runner = new NodeProcessRunner();
  const outcome = await new ReleaseUpdate({
    git: PRODUCTION_GATEWAY_CONFIG.git,
    gitEnv: { PATH: '/usr/bin:/bin', HOME: os.homedir(), GIT_CONFIG_NOSYSTEM: '1' },
    runner,
    fileSystem: new NodeFileSystem(),
    store: new NodeReleaseStore(false),
    nodeArchive: nodeArchive(architecture),
    downloadNode: download,
    isPinnedArchive: (content): boolean => isPinnedArchive(architecture, content),
  }).run({
    repository: REPOSITORY,
    revision: args[0] ?? 'HEAD',
    configDirectory: path.join(os.homedir(), '.config', 'gitgator'),
    stagingParent: os.tmpdir(),
  });
  if (outcome.kind === 'refused') {
    process.stderr.write(`[gitgator] update refused: ${JSON.stringify(outcome.issue)}\n`);
    return 1;
  }
  await showDifference(runner, outcome.staging);
  process.stdout.write(`${outcome.staging}\t${outcome.hash}\t${outcome.commit}\n`);
  process.stderr.write(
    `next: sudo -k /usr/bin/env -i ${await activateCommand()} ${outcome.hash} ${outcome.staging}\n`,
  );
  return 0;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`[gitgator] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
