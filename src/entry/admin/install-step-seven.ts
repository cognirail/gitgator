// install 第 7 步 <你的账号短名>（root）：在第 6 步之后，由你在自己的终端以
// sudo -k /usr/bin/env -i <node> <本文件> <短名> 启动。闸门会真的克隆并推送你的 login 名下的 canary 仓。
// stdout 写一行 JSON（admin 协议），拒绝时退出 1。
import { runAdmin, usage, type AdminResult } from './admin-main.ts';
import { runInstallStep } from './install-root-ports.ts';

function main(args: readonly string[]): Promise<AdminResult> {
  const [invoker] = args;
  return invoker === undefined || args.length !== 1
    ? Promise.resolve(usage('install-step-seven <your short user name>'))
    : runInstallStep('install-step-seven.ts', invoker, []);
}

await runAdmin(main);
