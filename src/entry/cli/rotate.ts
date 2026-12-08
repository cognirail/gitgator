// gitgator rotate：开写令牌申请页 → 隐藏回显读新令牌 → 清剪贴板 → sudo 跑 rotate（令牌只经 stdin）→ 渲染结果。
import { WRITE_TOKEN_PAGE } from '../../app/install-flow.ts';

import type { CliCommand, CliContext } from './context.ts';
import { adminCatalog, askSecret, refuse, renderLine, usageError } from './daily-ports.ts';

export async function runRotate(context: CliContext, args: readonly string[]): Promise<number> {
  if (args.length > 0) {
    return usageError(context, 'rotate');
  }
  const token = await askSecret(
    context,
    WRITE_TOKEN_PAGE,
    adminCatalog(context).cliMessage({ key: 'askWriteToken' }),
  );
  if (token === undefined) {
    return refuse(context, { code: 'writeTokenNotGiven' });
  }
  try {
    return renderLine(
      context,
      'rotate',
      await context.rootRunner.run({
        entry: 'rotate.ts',
        args: [context.user],
        stdin: `${token}\n`,
        isFreshPassword: true,
      }),
    );
  } finally {
    await context.rootRunner.forget();
  }
}

export const rotateCommand: CliCommand = runRotate;
