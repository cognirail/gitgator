// 网关解释器：安装目录里放一份官方 node，安装时按钉在源码里的 sha256 校验下载包，不信任安装当时拿到的 SHASUMS。
// 钉值来源（2026-12-07）：https://nodejs.org/dist/v24.22.2/SHASUMS256.txt.asc，
// 用 github.com/nodejs/release-keys 的 keys.list 导入的发布者公钥验签通过（Good signature, key 5BE8A3F6C8A5C01D106C0AD820B1A390B168D356），
// 与未签名的 SHASUMS256.txt 内容一致。升级版本时按同一办法重钉，并同步 mise.toml。
import { createHash } from 'node:crypto';

export const NODE_VERSION = '24.22.2';

export type NodeArchitecture = 'arm64' | 'x64';

const PINNED_SHA256: Readonly<Record<NodeArchitecture, string>> = {
  arm64: 'aa9549349e47dffaa42dcf95d6e06ade8c4bdafc980979883b88767670df385a',
  x64: 'd5e336d588c45be0c37dbd52cc29895593009ca4997a77a1fd02815131ed0e52',
};

export interface NodeArchive {
  readonly fileName: string;
  readonly url: string;
  readonly sha256: string;
  /** 解包后 node 可执行文件相对包根的路径 */
  readonly binary: string;
}

export function nodeArchive(architecture: NodeArchitecture): NodeArchive {
  const directory = `node-v${NODE_VERSION}-darwin-${architecture}`;
  const fileName = `${directory}.tar.gz`;
  return {
    fileName,
    url: `https://nodejs.org/dist/v${NODE_VERSION}/${fileName}`,
    sha256: PINNED_SHA256[architecture],
    binary: `${directory}/bin/node`,
  };
}

export function isNodeArchitecture(value: string): value is NodeArchitecture {
  return value === 'arm64' || value === 'x64';
}

/** 下载包的 sha256 必须等于钉值 */
export function isPinnedArchive(architecture: NodeArchitecture, content: Uint8Array): boolean {
  return createHash('sha256').update(content).digest('hex') === PINNED_SHA256[architecture];
}
