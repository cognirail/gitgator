// /etc/sudoers.d/gitgator 的内容：你的账号只能免密以 gitgator 身份调网关入口的三个动词，env_reset 清掉调用方环境。
// 首行标记用来认归属：不是本工具写的文件不覆盖、不删除。

export const SUDOERS_MARK = '# gitGator：';
const GATEWAY_USER = 'gitgator';

/** macOS 账号短名：小写字母或下划线开头，后面字母、数字、. _ -；拼进 sudoers 前必须过这一关 */
const USERNAME = /^[a-z_][a-z0-9._-]*$/;

export function isSudoersUsername(name: string): boolean {
  return USERNAME.test(name) && name !== 'root';
}

/** serve：网关入口启动器的绝对路径（<lib>/gitgator-serve）；note：首行标记后的说明（已按语言渲染，不含换行） */
export function renderSudoers(user: string, serve: string, note: string): string {
  if (!isSudoersUsername(user)) {
    throw new Error(`refusing to write sudoers for user name ${JSON.stringify(user)}`);
  }
  if (note.includes('\n')) {
    throw new Error('sudoers note must be a single line');
  }
  const verbs = [`${serve} receive *`, `${serve} check`, `${serve} visibility *`].join(', ');
  return [
    `${SUDOERS_MARK}${note}`,
    `Defaults!${serve} env_reset`,
    `${user} ALL=(${GATEWAY_USER}) NOPASSWD: ${verbs}`,
    '',
  ].join('\n');
}

export function isOwnSudoers(text: string): boolean {
  return text.startsWith(SUDOERS_MARK);
}
