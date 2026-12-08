// doctor / status / gitgator-serve check 共用的 CheckRow 输出：一行一项，状态用符号（✓ ⚠ ✗）不只靠颜色；
// 有下一条命令的另起一行缩进写出，整行可直接复制。说明文字不截断（截掉的往往正是要看的路径与原因）。
import type { CheckRecord } from '../../domain/check-record.ts';
import { worstStatus, type CheckRow, type CheckStatus } from '../../domain/check-row.ts';
import type { AdminTexts } from '../../i18n/admin-catalog.ts';

const MARKS: Readonly<Record<CheckStatus, string>> = { ok: '✓', warn: '⚠', fail: '✗' };
const NEXT_INDENT = ' '.repeat(4);

export function formatCheckRows(rows: readonly CheckRow[]): string {
  return rows
    .map((row) => {
      const line = `${MARKS[row.status]} ${row.text}\n`;
      return row.next === undefined ? line : `${line}${NEXT_INDENT}${row.next}\n`;
    })
    .join('');
}

/** 写出全部行；有 fail 返回 1 */
export function renderCheckRows(write: (text: string) => void, rows: readonly CheckRow[]): number {
  write(formatCheckRows(rows));
  return worstStatus(rows) === 'fail' ? 1 : 0;
}

/** 一条逐项验证记录渲染成一行（doctor 直接写；root 入口经 stderr 传回的由 FeedbackRootRunner 写在转圈上方） */
export function formatCheckRecord(
  texts: Pick<AdminTexts, 'checkRecord'>,
  record: CheckRecord,
): string {
  return formatCheckRows([
    { id: record.key, status: record.status, text: texts.checkRecord(record) },
  ]);
}
