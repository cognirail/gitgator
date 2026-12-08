// Desktop 替身：只记录，不开浏览器、不碰剪贴板；editFile 由测试给回调改文件内容。
import type { Desktop } from '../port/desktop.ts';

type EditFile = (file: string) => Promise<boolean>;

const isAlwaysEdited: EditFile = (): Promise<boolean> => Promise.resolve(true);

export class FakeDesktop implements Desktop {
  private readonly isEdited: EditFile;
  readonly opened: string[] = [];
  clipboardCleared = 0;

  constructor(isEdited: EditFile = isAlwaysEdited) {
    this.isEdited = isEdited;
  }

  openUrl(url: string): Promise<boolean> {
    this.opened.push(url);
    return Promise.resolve(true);
  }

  clearClipboard(): Promise<void> {
    this.clipboardCleared += 1;
    return Promise.resolve();
  }

  editFile(file: string): Promise<boolean> {
    return this.isEdited(file);
  }
}
