// install --dry-run 用：开网页、清剪贴板、拉编辑器都只记成 planned，不碰你的桌面；编辑器当作没正常退出（没改文件）。
import type { RecordDryRun } from '../domain/dry-run-record.ts';
import type { Desktop } from '../port/desktop.ts';

export class RecordingDesktop implements Desktop {
  private readonly record: RecordDryRun;

  constructor(record: RecordDryRun) {
    this.record = record;
  }

  openUrl(url: string): Promise<boolean> {
    this.record({ kind: 'planned', words: ['open', url] });
    return Promise.resolve(true);
  }

  clearClipboard(): Promise<void> {
    this.record({ kind: 'planned', words: ['pbcopy', '</dev/null'] });
    return Promise.resolve();
  }

  editFile(file: string): Promise<boolean> {
    this.record({ kind: 'planned', words: ['$EDITOR', file] });
    return Promise.resolve(false);
  }
}
