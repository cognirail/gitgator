// GitHub 响应头 github-authentication-token-expiration 的解析（同旧版 token_exp）：
// 「YYYY-MM-DD HH:MM:SS UTC」或「… +HHMM / -HHMM」，偏移不超过 14 小时；没有这个头 = 令牌不过期。
export const TOKEN_EXPIRATION_HEADER = 'github-authentication-token-expiration';

export type TokenExpiry =
  | { readonly state: 'missing' }
  | { readonly state: 'bad' }
  /** days：距离过期的整天数，向下取整（已过期为负） */
  | { readonly state: 'ok'; readonly date: Date; readonly days: number };

const FORMAT =
  /^(?<year>\d{4})-(?<month>\d\d)-(?<day>\d\d) (?<hour>\d\d):(?<minute>\d\d):(?<second>\d\d) (?:UTC|(?<sign>[+-])(?<offsetHour>\d\d)(?<offsetMinute>[0-5]\d))[ \t]*$/;
const MAX_OFFSET_HOURS = 14;
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export function parseTokenExpiry(header: string | null | undefined, now: Date): TokenExpiry {
  if (header === null || header === undefined) {
    return { state: 'missing' };
  }
  const groups = FORMAT.exec(header)?.groups;
  if (groups === undefined) {
    return { state: 'bad' };
  }
  const number = (name: string): number => Number(groups[name] ?? '0');
  if (number('offsetHour') > MAX_OFFSET_HOURS) {
    return { state: 'bad' };
  }
  const offsetMinutes =
    (groups.sign === '-' ? -1 : 1) * (number('offsetHour') * 60 + number('offsetMinute'));
  const local = Date.UTC(
    number('year'),
    number('month') - 1,
    number('day'),
    number('hour'),
    number('minute'),
    number('second'),
  );
  const date = new Date(local - offsetMinutes * MINUTE_MS);
  return { state: 'ok', date, days: Math.floor((date.getTime() - now.getTime()) / DAY_MS) };
}
