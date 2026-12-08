// RootRunner 替身：按入口名返回预置的协议行，记下每次请求（含 stdin，测试据此断言令牌只走 stdin）。
import type { AdminLine } from '../domain/admin-protocol.ts';
import type { RootRun, RootRunner } from '../port/root-runner.ts';

export type RootReply = (request: RootRun) => {
  readonly exitCode: number;
  readonly line: AdminLine;
};

export class FakeRootRunner implements RootRunner {
  private readonly replies: ReadonlyMap<string, RootReply>;
  readonly requests: RootRun[] = [];
  forgotten = 0;

  constructor(replies: ReadonlyMap<string, RootReply>) {
    this.replies = replies;
  }

  run(request: RootRun): Promise<{ readonly exitCode: number; readonly line: AdminLine }> {
    this.requests.push(request);
    const reply = this.replies.get(request.entry);
    if (reply === undefined) {
      return Promise.reject(new Error(`no scripted reply for ${request.entry}`));
    }
    // 同真实现：验过密码、开始执行时回调
    request.onAuthenticated?.();
    return Promise.resolve(reply(request));
  }

  forget(): Promise<void> {
    this.forgotten += 1;
    return Promise.resolve();
  }
}
