// 网关两个入口共用的组装：安装目录 = 本文件往上三层（<lib>/src/entry/gateway）；只信这里的 conf 与 policy，不读调用方环境变量。
import path from 'node:path';

import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { NodeProcessRunner } from '../../adapter/node-process-runner.ts';
import { GatewayPolicy } from '../../app/gateway-policy.ts';
import { TrustChainVerifier } from '../../app/trust-chain-verifier.ts';
import {
  GATEWAY_CONFIG_FILE,
  parseGatewayConfig,
  type GatewayConfig,
} from '../../domain/gateway-config.ts';
import type { ChainIssue } from '../../domain/trust-chain.ts';
import { selectCatalog, type Catalog } from '../../i18n/catalog.ts';

export const LIBRARY = path.resolve(import.meta.dirname, '..', '..', '..');

export interface Installation {
  readonly library: string;
  readonly config: GatewayConfig;
  readonly catalog: Catalog;
  readonly fileSystem: NodeFileSystem;
  readonly inspector: NodePathInspector;
  readonly runner: NodeProcessRunner;
  readonly policy: GatewayPolicy;
  /** git 子进程的固定环境 */
  readonly gitEnv: Readonly<Record<string, string>>;
  readonly verifyChain: () => Promise<readonly ChainIssue[]>;
}

/** 读不到或读不懂 conf 时还没有可信的语言设置：用固定的双语句 */
export async function loadInstallation(): Promise<Installation | undefined> {
  const fileSystem = new NodeFileSystem();
  let text: string;
  try {
    text = await fileSystem.readText(path.join(LIBRARY, GATEWAY_CONFIG_FILE));
  } catch {
    process.stderr.write(`\n[gitgator] 读不到 / cannot read ${LIBRARY}/${GATEWAY_CONFIG_FILE}\n\n`);
    return undefined;
  }
  const parsed = parseGatewayConfig(text);
  if (!parsed.ok) {
    const { issue } = parsed;
    process.stderr.write(`\n[gitgator] ${GATEWAY_CONFIG_FILE} 不合格 / invalid: ${issue.code}\n\n`);
    return undefined;
  }
  const { config } = parsed;
  const inspector = new NodePathInspector();
  const runner = new NodeProcessRunner();
  const policy = new GatewayPolicy(path.join(LIBRARY, 'policy'), fileSystem);
  const verifier = new TrustChainVerifier(inspector, runner);
  return {
    library: LIBRARY,
    config,
    catalog: selectCatalog(await policy.loadLanguage()),
    fileSystem,
    inspector,
    runner,
    policy,
    gitEnv: {
      HOME: config.home,
      PATH: config.path,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    },
    verifyChain: () =>
      verifier.verify({
        library: LIBRARY,
        entry: config.library,
        runtime: process.execPath,
        git: config.git,
      }),
  };
}
