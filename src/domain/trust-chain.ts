// 执行链判据：gitgator 持写凭据时会执行或读入的每个文件，解析到真实路径后，文件本身与全部祖先目录都必须
// root 所有、其他人不可写、组可写只容 wheel（gid 0）。不然同账号的进程能改掉它，网关就替它带着凭据执行。
export interface Ownership {
  readonly uid: number;
  readonly gid: number;
  /** 权限位（mode & 0o7777） */
  readonly mode: number;
}

const ROOT_UID = 0;
const WHEEL_GID = 0;
const OTHER_WRITE = 0o002;
const GROUP_WRITE = 0o020;

export type ChainIssue =
  | { readonly code: 'missing'; readonly path: string }
  | { readonly code: 'linkInLibrary'; readonly path: string }
  /** 固定入口没有解析到正在运行的这一版（升级切换的瞬间或被改指） */
  | { readonly code: 'entryElsewhere'; readonly path: string; readonly library: string }
  | {
      readonly code: 'writable';
      readonly path: string;
      readonly uid: number;
      readonly gid: number;
      readonly mode: number;
      /** 因校验哪个文件查到这一层 */
      readonly via: string;
    }
  | { readonly code: 'execPathFailed'; readonly git: string };

export function isTrustedStatus(status: Ownership): boolean {
  return (
    status.uid === ROOT_UID &&
    (status.mode & OTHER_WRITE) === 0 &&
    ((status.mode & GROUP_WRITE) === 0 || status.gid === WHEEL_GID)
  );
}

/** /a/b/c → [/a/b/c, /a/b, /a, /]；只接受绝对路径 */
export function selfAndAncestors(absolutePath: string): readonly string[] {
  const parts = absolutePath.split('/').filter((part) => part !== '');
  const chain: string[] = [];
  for (let depth = parts.length; depth > 0; depth--) {
    chain.push(`/${parts.slice(0, depth).join('/')}`);
  }
  chain.push('/');
  return chain;
}
