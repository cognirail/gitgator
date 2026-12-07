// git 对象内容的解析：树对象只取条目名，LFS 指针取真实内容的 sha256。输入都是字节串。

export type GitObjectType = 'blob' | 'tree' | 'commit' | 'tag';

export interface GitObject {
  readonly oid: string;
  readonly type: GitObjectType;
  /** 字节串 */
  readonly body: string;
}

/** 树对象按条目名逐行比，不按原始字节：字节里夹着兄弟条目的哈希，兄弟一变整棵树都像新的 */
export function readTreeNames(body: string, oidHexLength: number): string {
  const names: string[] = [];
  const rawOidLength = oidHexLength / 2;
  let position = 0;
  while (position < body.length) {
    const space = body.indexOf(' ', position);
    const nul = body.indexOf('\0', space + 1);
    if (space === -1 || nul === -1) {
      break;
    }
    names.push(body.slice(space + 1, nul));
    position = nul + 1 + rawOidLength;
  }
  return names.join('\n');
}

const LFS_HEADER = 'version https://git-lfs.github.com/spec/v1\n';
const LFS_OID = /^oid sha256:([0-9a-f]{64})$/m;

/** 是 LFS 指针就返回真实内容的 sha256，否则 undefined */
export function readLfsPointer(body: string): string | undefined {
  return body.startsWith(LFS_HEADER) ? LFS_OID.exec(body)?.[1] : undefined;
}
