// install 第 5 步 <你的账号短名>（root）：在第 4 步之后，由你在自己的终端以
// sudo -k /usr/bin/env -i <node> <本文件> <短名> 启动，写令牌从 stdin 读一行（不回显由调用方负责；已登记可给空行）。
// stdout 写一行 JSON（admin 协议，不含令牌），拒绝时退出 1。
import { runAdmin, usage, type AdminResult } from './admin-main.ts';
import { readStdin, runInstallStep } from './install-root-ports.ts';

function main(args: readonly string[]): Promise<AdminResult> {
  const [invoker] = args;
  return invoker === undefined || args.length !== 1
    ? Promise.resolve(usage('install-step-five <your short user name>  (token on stdin)'))
    : runInstallStep('install-step-five.ts', invoker, [], readStdin);
}

await runAdmin(main);
