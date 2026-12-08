// install --dry-run 的记录器记下的一条：动作及其参数（argv 形），不带文案；entry 经 catalog 渲染成「将执行」「看不到」行。

export interface DryRunRecord {
  /**
   * planned：写动作只记不做；unseen：只有 root 或网关账号读得到，你的账号判不了；
   * undecidable：结论取决于只记没做的写（推送、签令牌），要真跑才知道
   */
  readonly kind: 'planned' | 'unseen' | 'undecidable';
  readonly words: readonly string[];
  /** unseen / undecidable 附带的原因（已渲染，例如 root 用例的拒因） */
  readonly detail?: string;
}

export type RecordDryRun = (record: DryRunRecord) => void;
