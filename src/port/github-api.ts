// GitHub REST API 中网关用到的部分。令牌由实现自己持有，不经调用方传递。

export type RepositoryLookup =
  | {
      readonly ok: true;
      /** API 明确给出布尔值才有；其余情况按未知处理 */
      readonly isPrivate: boolean | undefined;
      /** fork 仓的上游 owner/repo，不是 fork 为 undefined */
      readonly parent: string | undefined;
      /** 现在的 owner/repo（仓转让或改名后 API 会重定向到新地址，以这里为准）；缺失为 undefined */
      readonly fullName: string | undefined;
    }
  | { readonly ok: false; readonly status: number | 'network' };

export type UserLookup =
  | { readonly ok: true; readonly scopes: string | undefined }
  | { readonly ok: false; readonly status: number | 'network' };

export interface GithubApi {
  getRepository(slug: string): Promise<RepositoryLookup>;
  /** GET /user，用来核写令牌是否有效与它的 scope */
  getUser(): Promise<UserLookup>;
}
