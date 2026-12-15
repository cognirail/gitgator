// 网关自检问 GitLab 写令牌（GET /api/v4/personal_access_tokens/self）的结果。

/** missing：凭据文件里没有这台主机的令牌；rejected：请求失败或不是 200 */
export type GitlabTokenSelf =
  | { readonly kind: 'missing' }
  | { readonly kind: 'rejected' }
  | { readonly kind: 'found'; readonly isActive: boolean; readonly scopes: readonly string[] };
