// install 第 6 步 <你的账号短名> prepare|finish（root）：由 CLI 经 RootRunner 以 sudo -k /usr/bin/env -i 启动。
// prepare：前置检查与退出 gh 登录；finish：经网关推 canary 验收、写完成标记。两段之间开撤销页、等你撤完由 CLI 负责。
// 你的文件与 git 都经 sudo -u <你> 读写，root 不打开它们。stdout 写一行 JSON（admin 协议），拒绝时退出 1。
import { runAdmin, usage, type AdminResult } from './admin-main.ts';
import { runInstallStep } from './install-root-ports.ts';

function main(args: readonly string[]): Promise<AdminResult> {
  const [invoker, mode] = args;
  return invoker === undefined || (mode !== 'prepare' && mode !== 'finish') || args.length !== 2
    ? Promise.resolve(usage('install-step-six <your short user name> prepare|finish'))
    : runInstallStep('install-step-six.ts', invoker, [mode]);
}

await runAdmin(main);
