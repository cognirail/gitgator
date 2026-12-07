// 推送日志：一次推送一条记录。写失败不影响判决（日志用来看功能是否正常，不是判决的一部分）。

/** 值只放脱敏后的内容：不放令牌、URL userinfo、命中原文、关键词、邮箱；数组值用于 ref、hit 这类可重复的键 */
export type PushLogRecord = Readonly<Record<string, string | number | readonly string[]>>;

export interface PushLog {
  append(record: PushLogRecord): Promise<void>;
}
