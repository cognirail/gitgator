// 标记与备份文件：只看在不在（不跟随链接）、整份写、只复制一次。
// 写与复制只用在调用者自己账号拥有的目录（你的家目录、root 的 /var/db/gitgator），不跨账号写。
export interface LocalFiles {
  exists(path: string): Promise<boolean>;
  /** 同目录临时文件写完再 rename；目标是链接时不跟随 */
  writeText(path: string, text: string, mode: number): Promise<void>;
  /** 目标已存在就不动；源不存在返回 false */
  copyOnce(from: string, to: string, mode: number): Promise<boolean>;
}
