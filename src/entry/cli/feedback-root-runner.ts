// root 步骤的终端反馈：要新密码前先打一行提示；入口以 root 启动（sudo 已验过）后转圈，root 侧结束再停；
// 转圈期间 root 侧 stderr 与逐项验证记录（按界面语言渲染成 ✓ / ✗ 一行）写在动画行上方。
// 包在真正的 RootRunner 外面，所有调用方不用改；判决与结果行仍由调用方渲染。
import type { AdminLine } from '../../domain/admin-protocol.ts';
import type { AdminCatalog } from '../../i18n/admin-catalog.ts';
import type { Prompter, Spinner } from '../../port/prompter.ts';
import type { RootRun, RootRunner } from '../../port/root-runner.ts';

import { formatCheckRecord } from './render-check-rows.ts';

export class FeedbackRootRunner implements RootRunner {
  private readonly inner: RootRunner;
  private readonly prompter: Prompter;
  private readonly catalog: AdminCatalog;

  constructor(inner: RootRunner, prompter: Prompter, catalog: AdminCatalog) {
    this.inner = inner;
    this.prompter = prompter;
    this.catalog = catalog;
  }

  async run(request: RootRun): Promise<{ readonly exitCode: number; readonly line: AdminLine }> {
    const action = request.entry.replace(/\.ts$/u, '');
    if (request.isFreshPassword) {
      this.prompter.note('info', this.catalog.cliMessage({ key: 'rootTip', action }));
    }
    let spinner: Spinner | undefined;
    let isSuccess = false;
    // root 侧输出写在动画行上方，不和转圈抢同一行
    const print = (text: string): void => {
      if (spinner === undefined) {
        process.stderr.write(text);
      } else {
        spinner.print(text);
      }
    };
    try {
      const result = await this.inner.run({
        ...request,
        onAuthenticated: () => {
          request.onAuthenticated?.();
          spinner = this.prompter.spin(this.catalog.cliMessage({ key: 'rootRunning', action }));
        },
        onStderr: print,
        onCheck: (record) => {
          print(formatCheckRecord(this.catalog, record));
        },
      });
      isSuccess = result.exitCode === 0;
      return result;
    } finally {
      spinner?.stop(isSuccess, this.catalog.cliMessage({ key: 'rootDone', action }));
    }
  }

  forget(): Promise<void> {
    return this.inner.forget();
  }
}
