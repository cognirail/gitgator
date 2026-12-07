// 不经网关、直接往 canary 推一个新分支：以给定令牌（read gate）或以你自己的凭据（probe）。
// 经网关推走 app/canary-push.ts 的 CanaryClient。每次都在临时目录里起一个只有一个提交的仓，推完删目录；推成了顺手删远端分支。
export interface PushAttempt {
  readonly isPushed: boolean;
  /** git 的 stdout + stderr，供判据匹配；不含令牌 */
  readonly output: string;
}

export interface CanaryPush {
  /** 令牌经 askpass 读 0600 临时文件，不进 argv 与环境变量；独立 HOME，清掉 credential.helper */
  withToken(slug: string, token: string): Promise<PushAttempt>;
  /** 用你平时的 ssh key / osxkeychain 直推，绕开 pushInsteadOf（remote 显式给 pushurl） */
  direct(slug: string, transport: 'ssh' | 'https'): Promise<PushAttempt>;
}
