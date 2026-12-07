// 分层边界：依赖只向下；特权侧（除 cli 外）只许 node: 内置模块，不许 npm 包。用编译器解析 import，不用正则。
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';

import ts from 'typescript';

const SOURCE_ROOT = import.meta.dirname;

/** 每层可以 import 的层（含自身）；不在表里的目录一律报错，新加层要先登记 */
const ALLOWED = {
  domain: ['domain'],
  port: ['domain', 'port'],
  i18n: ['domain', 'i18n'],
  app: ['domain', 'port', 'i18n', 'app'],
  adapter: ['domain', 'port', 'adapter'],
  testing: ['domain', 'port', 'testing'],
  /** 组装：读 conf、接线 adapter 与用例、渲染输出、决定退出码 */
  entry: ['domain', 'port', 'i18n', 'app', 'adapter', 'entry'],
} as const satisfies Record<string, readonly string[]>;

type Layer = keyof typeof ALLOWED;

function isLayer(name: string): name is Layer {
  return Object.hasOwn(ALLOWED, name);
}

async function listSources(): Promise<string[]> {
  const names = await readdir(SOURCE_ROOT, { recursive: true });
  return names
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => name.split(path.sep).join('/'));
}

function readImports(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.ES2024, false);
  return source.statements.flatMap((statement) =>
    (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
    statement.moduleSpecifier !== undefined &&
    ts.isStringLiteral(statement.moduleSpecifier)
      ? [statement.moduleSpecifier.text]
      : [],
  );
}

function layerOf(file: string): string {
  return file.split('/', 1)[0] ?? '';
}

function checkImport(file: string, specifier: string): string | undefined {
  const fromLayer = layerOf(file);
  if (!isLayer(fromLayer)) {
    return `${file}: layer ${fromLayer} is not registered`;
  }
  if (specifier.startsWith('node:')) {
    return undefined;
  }
  if (!specifier.startsWith('.')) {
    return `${file}: npm import ${specifier} is not allowed in ${fromLayer}`;
  }
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
  const toLayer = layerOf(target);
  const allowed: readonly string[] = ALLOWED[fromLayer];
  return allowed.includes(toLayer)
    ? undefined
    : `${file}: ${fromLayer} must not import ${toLayer} (${specifier})`;
}

void test('layers depend only downward and privileged code has no npm imports', async () => {
  const violations: string[] = [];
  const files = await listSources();
  for (const file of files) {
    const text = await readFile(path.join(SOURCE_ROOT, file), 'utf8');
    const specifiers = readImports(file, text);
    for (const specifier of specifiers) {
      const violation = checkImport(file, specifier);
      if (violation !== undefined) {
        violations.push(violation);
      }
    }
  }
  assert.deepEqual(violations, []);
});

void test('checkImport catches an upward import and an npm import', () => {
  assert.match(checkImport('domain/x.ts', '../adapter/y.ts') ?? '', /must not import adapter/);
  assert.match(checkImport('app/x.ts', '../adapter/y.ts') ?? '', /must not import adapter/);
  assert.match(checkImport('adapter/x.ts', 'left-pad') ?? '', /npm import/);
  assert.equal(checkImport('app/x.ts', '../port/y.ts'), undefined);
});
