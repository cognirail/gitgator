// 你的 ~/.gitconfig（或卸载 dry-run 时它的临时副本）的读写，以你的账号执行。
export interface UserGitConfig {
  /** git config --get-all；键不存在返回 undefined，其他失败抛错 */
  getAll(key: string): Promise<readonly string[] | undefined>;
  replaceAll(key: string, value: string): Promise<void>;
  /** --add：同一个键追加一个值（读路由的 helper 要先空值、再本工具两个值） */
  add(key: string, value: string): Promise<void>;
  /** --unset-all key <值正则>；节空了就删节；键本来就没有不报错 */
  drop(key: string, valuePattern: string): Promise<void>;
}
