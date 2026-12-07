// git-credential-gitgator get|store|erase —— 以你的账号运行，全局 gitconfig 按绝对路径引用启动器。
// owners 只读安装目录（root 所有）的 policy；任何失败都不输出凭据、退出 0，让 git 照常往下走。
import { text } from 'node:stream/consumers';

import { KeychainReadTokenStore } from '../../adapter/keychain-read-token-store.ts';
import { answerCredential } from '../../app/credential-helper.ts';
import { loadInstallation } from '../gateway/installation.ts';

async function main(operation: string | undefined): Promise<void> {
  const input = await text(process.stdin);
  if (operation !== 'get') {
    return;
  }
  const installation = await loadInstallation();
  if (installation === undefined) {
    return;
  }
  const owners = await installation.policy.loadOwners();
  if (!owners.ok) {
    return;
  }
  const store = new KeychainReadTokenStore(installation.config.security, installation.runner);
  process.stdout.write(await answerCredential(operation, input, owners.value, store));
}

try {
  await main(process.argv[2]);
} catch (error) {
  process.stderr.write(
    `[gitgator] credential helper: ${error instanceof Error ? error.message : String(error)}\n`,
  );
}
