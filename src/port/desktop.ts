// 桌面动作（以你的账号）：开网页、清剪贴板、用编辑器改一个文件。都不影响判决，失败由调用方提示后继续。

export interface Desktop {
  /** 打不开返回 false，调用方把 URL 打出来让人手动开 */
  openUrl(url: string): Promise<boolean>;
  clearClipboard(): Promise<void>;
  /** $VISUAL / $EDITOR，否则系统文本编辑器并等回车；返回编辑器是否正常退出 */
  editFile(file: string): Promise<boolean>;
}
