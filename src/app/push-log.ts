// gitgator log：网关写的 push.jsonl 与 helper 写的 route.jsonl（各含轮转出的 .1）合并，按时间倒序取前 n 条（同旧版 cmd_log）。
// 每行以 {"ts":"<本地时间>" 开头，整行按字节倒序就是按时间倒序；解析不了的行跳过。
import { FileNotFoundError, type FileSystem } from '../port/file-system.ts';

const ROTATED_SUFFIX = '.1';
const MAX_HITS_SHOWN = 3;

async function readIfPresent(fileSystem: FileSystem, file: string): Promise<string> {
  try {
    return await fileSystem.readText(file);
  } catch (error) {
    if (error instanceof FileNotFoundError) {
      return '';
    }
    throw new Error(`cannot read log ${file}`, { cause: error });
  }
}

/** 按 UTF-16 码元倒序（同旧版 sort -r，不随 locale 变） */
function newestFirst(left: string, right: string): number {
  return Number(left < right) - Number(left > right);
}

export async function recentLogLines(
  fileSystem: FileSystem,
  files: readonly string[],
  count: number,
): Promise<readonly string[]> {
  const texts = await Promise.all(
    files
      .flatMap((file) => [`${file}${ROTATED_SUFFIX}`, file])
      .map(async (file) => readIfPresent(fileSystem, file)),
  );
  return texts
    .flatMap((text) => text.split('\n'))
    .filter((line) => line !== '')
    .toSorted(newestFirst)
    .slice(0, count);
}

function field(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function hitsText(record: Record<string, unknown>): string {
  const hits = Array.isArray(record.hit) ? record.hit.map(String) : [];
  return hits.length === 0
    ? ''
    : `  hits=${String(hits.length)} (${hits.slice(0, MAX_HITS_SHOWN).join('; ')})`;
}

/** 一行人看的摘要；不是 JSON 对象返回 undefined */
export function formatLogLine(line: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  const host = field(record, 'host');
  const stage = field(record, 'stage');
  const forward = field(record, 'forward');
  const commits = field(record, 'commits');
  const reason = field(record, 'reason');
  return [
    `${field(record, 'ts')}  ${field(record, 'route').padEnd(7)} ${field(record, 'verdict').padEnd(5)} `,
    host === '' || host === 'github.com' ? '' : `${host}/`,
    field(record, 'repo'),
    stage === '' || stage === 'done' ? '' : `  stage=${stage}`,
    forward === '' ? '' : `  forward=${forward}`,
    commits === '' ? '' : `  commits=${commits}`,
    hitsText(record),
    reason === '' ? '' : `  ${reason}`,
  ].join('');
}
