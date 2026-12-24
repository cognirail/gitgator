// 文档命令核对：README 与手册里代码片段中的每个 `gitgator <子命令>`（含装好之前的 `src/entry/cli/main.ts <子命令>`）都在命令表里，紧随的 -选项都出现在该命令的 usage 里。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import { COMMANDS } from './entry/cli/commands.ts';

const REPOSITORY = path.resolve(import.meta.dirname, '..');
const DOCUMENTS = ['README.md', 'README-zh-CN.md', 'docs/manual.md', 'docs/manual.en.md'];
const FENCE = '```';
const INLINE_CODE = /`([^`\n]+)`/g;
/** 前面不是路径、短横或 sudo -u 的 gitgator（排除 /usr/local/libexec/gitgator、git-remote-gitgator、-u gitgator），或装好之前的 src/entry/cli/main.ts */
const INVOCATION = /(?:(?<![\w./~-])(?<!-u )gitgator|src\/entry\/cli\/main\.ts) ([a-z][a-z-]*)/;
/** 一条命令到这里为止：管道、串联、注释、箭头、表格里转义的竖线 */
const COMMAND_END = /\s(?:\||&&|;|#|→)|\\\|/;
const GLOBAL_FLAGS = ['--help', '-h'];
const USAGE_FLAG = /(?<![\w-])--?[a-z][a-z-]*/g;

interface Reference {
  readonly document: string;
  readonly command: string;
  readonly flags: readonly string[];
}

/** 围栏代码块的每一行与行内代码 */
function codeSnippets(markdown: string): string[] {
  const snippets: string[] = [];
  let isInFence = false;
  for (const line of markdown.split('\n')) {
    if (line.trimStart().startsWith(FENCE)) {
      isInFence = !isInFence;
      continue;
    }
    if (isInFence) {
      snippets.push(line);
      continue;
    }
    for (const match of line.matchAll(INLINE_CODE)) {
      snippets.push(match[1] ?? '');
    }
  }
  return snippets;
}

function parseReference(document: string, snippet: string): Reference | undefined {
  // `gitgator: …` 是引用的运行时提示，不是调用；英文提示里的 "Run gitgator as" 会被误认成子命令
  if (snippet.startsWith('gitgator: ')) {
    return undefined;
  }
  const match = INVOCATION.exec(snippet);
  if (match === null) {
    return undefined;
  }
  const command = match[1] ?? '';
  const rest = snippet.slice(match.index + match[0].length);
  const end = COMMAND_END.exec(rest);
  const words = (end === null ? rest : rest.slice(0, end.index)).split(/\s+/);
  return { document, command, flags: words.filter((word) => /^--?[a-z]/.test(word)) };
}

async function collectReferences(): Promise<readonly Reference[]> {
  const references: Reference[] = [];
  for (const document of DOCUMENTS) {
    const markdown = await readFile(path.join(REPOSITORY, document), 'utf8');
    for (const snippet of codeSnippets(markdown)) {
      const reference = parseReference(document, snippet);
      if (reference !== undefined) {
        references.push(reference);
      }
    }
  }
  return references;
}

void test('解析器：只认代码片段里的调用，路径与 sudo -u 不算，选项停在命令边界', () => {
  const snippets = codeSnippets(
    [
      'see `gitgator doctor --fix` and `/usr/local/libexec/gitgator x`',
      FENCE,
      'sudo -n -u gitgator gitgator-serve check',
      'gitgator log 5 # --purge is a comment',
      'mise exec -- node src/entry/cli/main.ts install 5 --dry-run',
      FENCE,
      'prose gitgator status is not code',
      '`gitgator: Run gitgator as your own account`',
    ].join('\n'),
  );
  const references = snippets.flatMap((snippet) => parseReference('x', snippet) ?? []);
  assert.deepEqual(
    references.map((reference) => [reference.command, reference.flags]),
    [
      ['doctor', ['--fix']],
      ['log', []],
      ['install', ['--dry-run']],
    ],
  );
});

void test('文档里的每个 gitgator 子命令与选项都在命令表里', async () => {
  const references = await collectReferences();
  for (const document of DOCUMENTS) {
    assert.ok(
      references.some((reference) => reference.document === document),
      `${document} has no gitgator command`,
    );
  }
  const problems: string[] = [];
  for (const reference of references) {
    const spec = COMMANDS.find((candidate) => candidate.name === reference.command);
    if (spec === undefined) {
      problems.push(`${reference.document}: unknown command gitgator ${reference.command}`);
      continue;
    }
    const known = new Set([...GLOBAL_FLAGS, ...(spec.usage.match(USAGE_FLAG) ?? [])]);
    for (const flag of reference.flags) {
      if (!known.has(flag)) {
        problems.push(`${reference.document}: ${flag} not in usage "${spec.usage}"`);
      }
    }
  }
  assert.deepEqual(problems, []);
});
