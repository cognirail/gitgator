// 只读地看路径本身（不跟随链接）：属主、权限位、类型，以及解析后的真实路径。执行链校验与缓存路径校验用它。
import type { EntryKind } from './file-system.ts';

export interface PathStatus {
  readonly kind: EntryKind;
  readonly uid: number;
  readonly gid: number;
  /** 权限位，含 setuid/setgid/sticky（mode & 0o7777） */
  readonly mode: number;
}

export interface PathInspector {
  /** lstat；路径不存在返回 undefined，其余错误原样抛 */
  status(path: string): Promise<PathStatus | undefined>;
  /** 逐级解析链接后的绝对路径；路径不存在返回 undefined */
  realPath(path: string): Promise<string | undefined>;
  /** 目录下一层的名字（不递归），按 UTF-16 码元排序；目录不存在返回空数组 */
  list(directory: string): Promise<readonly string[]>;
  /** 当前进程身份能否执行（access X_OK）：权限位里有执行位不代表这个身份能执行 */
  isExecutable(path: string): Promise<boolean>;
}
