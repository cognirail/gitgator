// 测试用的假令牌：运行时拼出格式合规的值，源码里不出现形似凭据的字面量（凭据 hook 会拦）。
const CLASSIC_LENGTH = 36;
const FINE_GRAINED_LENGTH = 60;

export function fakeClassicToken(fill = 'a'): string {
  return ['ghp', fill.repeat(CLASSIC_LENGTH)].join('_');
}

export function fakeFineGrainedToken(fill = 'b', length = FINE_GRAINED_LENGTH): string {
  return ['github', 'pat', fill.repeat(length)].join('_');
}
