// 用内置 fetch 读 npm registry：GET <registry><name>/<version> 取 dist.tarball 与 dist.integrity，再下载 tarball。
// 不带任何凭据；HTTPS 之外的下载地址一律不认。
import type { PackageRegistry, PackageVersion } from '../port/package-registry.ts';

import type { FetchFunction } from './fetch-github-api.ts';

const REQUEST_TIMEOUT_MS = 60_000;
const NOT_FOUND = 404;

export class FetchPackageRegistry implements PackageRegistry {
  private readonly registry: string;
  private readonly fetchFunction: FetchFunction;

  /** registry 带结尾斜杠，如 https://registry.npmjs.org/ */
  constructor(registry: string, fetchFunction: FetchFunction) {
    this.registry = registry;
    this.fetchFunction = fetchFunction;
  }

  private get(url: string, accept: string): Promise<Response> {
    return this.fetchFunction(url, {
      method: 'GET',
      headers: { Accept: accept },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  }

  async version(name: string, version: string): Promise<PackageVersion | undefined> {
    const url = `${this.registry}${encodeURIComponent(name)}/${encodeURIComponent(version)}`;
    const response = await this.get(url, 'application/json');
    if (response.status === NOT_FOUND) {
      return undefined;
    }
    if (!response.ok) {
      throw new Error(`${url}: HTTP ${String(response.status)}`);
    }
    const body: unknown = await response.json();
    const distribution =
      typeof body === 'object' && body !== null
        ? (body as Record<string, unknown>).dist
        : undefined;
    const { tarball, integrity } =
      typeof distribution === 'object' && distribution !== null
        ? (distribution as Record<string, unknown>)
        : {};
    if (typeof tarball !== 'string' || typeof integrity !== 'string') {
      throw new TypeError(`${url}: dist.tarball or dist.integrity missing`);
    }
    if (!tarball.startsWith('https://')) {
      throw new Error(`${url}: tarball is not https (${tarball})`);
    }
    return { tarball, integrity };
  }

  async download(url: string): Promise<Uint8Array> {
    const response = await this.get(url, 'application/octet-stream');
    if (!response.ok) {
      throw new Error(`${url}: HTTP ${String(response.status)}`);
    }
    return new Uint8Array(await response.arrayBuffer());
  }
}
