// 只核执行链、不碰写令牌：activate 换入口之前，用候选版本自己的 runtime/node 跑这个文件，核候选版本目录、
// 这个 node 与 git。入口这时还指着旧版，不核入口指向。通过退出 0；不通过每条问题一行写到 stdout，退出 1。
import { TrustChainVerifier } from '../../app/trust-chain-verifier.ts';

import { LIBRARY, loadInstallation } from './installation.ts';

async function main(): Promise<number> {
  const installation = await loadInstallation();
  if (installation === undefined) {
    return 1;
  }
  const issues = await new TrustChainVerifier(installation.inspector, installation.runner).verify({
    library: LIBRARY,
    runtime: process.execPath,
    git: installation.config.git,
  });
  for (const issue of issues) {
    process.stdout.write(`${installation.catalog.chainIssue(issue)}\n`);
  }
  return issues.length === 0 ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  process.stdout.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
