// root 入口共用的外壳：main 返回 { exitCode, line }，这里保证 stdout 恰好写一行 JSON（admin 协议），
// 用法错误、身份不对、意外异常也各回一行（kind = usage / refused / error），不留纯文本给 CLI 解析。
import type { EntryIssue } from '../../domain/admin-issue.ts';
import {
  ADMIN_STARTED_MARK,
  formatAdminLine,
  type AdminLine,
} from '../../domain/admin-protocol.ts';

export interface AdminResult {
  readonly exitCode: number;
  readonly line: AdminLine;
}

export function usage(text: string): AdminResult {
  return { exitCode: 1, line: { kind: 'usage', usage: text } };
}

/** 入口层自己判出的拒因；用例的拒因经 fromOutcome 原样转出 */
export function refused(issue: EntryIssue): AdminResult {
  return { exitCode: 1, line: { kind: 'refused', issue } };
}

export function needsRoot(): AdminResult | undefined {
  return process.getuid?.() === 0 ? undefined : refused({ code: 'notRoot' });
}

export function noSuchAccount(invoker: string): AdminResult {
  return refused({ code: 'noSuchAccount', invoker });
}

/** 用例的 outcome：refused 退出 1，其余退出 0 */
export function fromOutcome(outcome: AdminLine): AdminResult {
  return { exitCode: outcome.kind === 'refused' ? 1 : 0, line: outcome };
}

export async function runAdmin(
  main: (args: readonly string[]) => Promise<AdminResult>,
): Promise<void> {
  process.stderr.write(`${ADMIN_STARTED_MARK}\n`);
  let result: AdminResult;
  try {
    result = await main(process.argv.slice(2));
  } catch (error) {
    result = {
      exitCode: 1,
      line: { kind: 'error', message: error instanceof Error ? error.message : String(error) },
    };
  }
  process.stdout.write(formatAdminLine(result.line));
  process.exitCode = result.exitCode;
}
