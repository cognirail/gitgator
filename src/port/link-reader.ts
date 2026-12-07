// 读链接本身指向的字符串（不解析）：判 helper 链接与固定入口归属用。
export interface LinkReader {
  /** 不是链接或不存在返回 undefined */
  readLink(path: string): Promise<string | undefined>;
}
