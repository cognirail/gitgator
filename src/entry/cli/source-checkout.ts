// launcher 所在目录与源码 checkout 的生产接线：CLI 里只这一处算 launcher 位置。
import path from 'node:path';

import { NodeFileSystem } from '../../adapter/node-file-system.ts';
import { NodePathInspector } from '../../adapter/node-path-inspector.ts';
import { resolveSourceCheckout, type SourceCheckout } from '../../app/source-checkout.ts';

/** launcher/gitgator 所在仓（源码 checkout，或已装版本目录） */
export const LAUNCHER_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');

export function userConfigFile(home: string): string {
  return path.join(home, '.config', 'gitgator', 'config');
}

export function sourceCheckout(home: string): Promise<SourceCheckout> {
  return resolveSourceCheckout(
    { inspector: new NodePathInspector(), fileSystem: new NodeFileSystem() },
    LAUNCHER_ROOT,
    userConfigFile(home),
  );
}
