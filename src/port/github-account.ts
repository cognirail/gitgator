// 装机时以写令牌身份调 GitHub REST API：核令牌、查 canary 仓在不在、建私有 canary 仓。
// 令牌由实现在构造时持有，不经调用方逐次传递，也不出现在返回值里。
export type UserProbe =
  | {
      readonly status: 200;
      readonly scopes: string | undefined;
      readonly login: string | undefined;
    }
  | { readonly status: number | 'network' };

export interface GithubAccount {
  /** GET /user */
  getUser(): Promise<UserProbe>;
  /** GET /repos/<owner>/<repo> 的状态码 */
  repositoryStatus(slug: string): Promise<number | 'network'>;
  /** owner 是令牌本人用 POST /user/repos，否则 POST /orgs/<owner>/repos；返回状态码（201 = 建成） */
  createPrivateRepository(
    owner: string,
    name: string,
    isOwnAccount: boolean,
  ): Promise<number | 'network'>;
}
