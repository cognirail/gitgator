// install 第 4 步 <你的账号短名>（root）：在首次 activate 之后，由你在自己的终端以
// sudo -k /usr/bin/env -i <node> <本文件> <短名> 启动。env -i 清掉了 SUDO_USER，账号名由参数给，
// 写进 sudoers 前校验格式、并要求本机确有这个账号。stdout 写一行 JSON（admin 协议），拒绝时退出 1。
import { runAdmin, usage, type AdminResult } from './admin-main.ts';
import { runInstallStep } from './install-root-ports.ts';

function main(args: readonly string[]): Promise<AdminResult> {
  const [invoker] = args;
  return invoker === undefined || args.length !== 1
    ? Promise.resolve(usage('install-step-four <your short user name>'))
    : runInstallStep('install-step-four.ts', invoker, []);
}

await runAdmin(main);
