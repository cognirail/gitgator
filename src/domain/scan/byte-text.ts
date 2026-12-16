// 扫描在「一字节一字符」的字符串上做（latin1 解码）：与旧 Perl 按字节匹配一致，二进制与非 UTF-8 内容不丢字节。
import { Buffer } from 'node:buffer';

export function toByteText(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
}

/** ref 名、路径这类按 UTF-8 解码过的字符串转回字节串，才能和内容用同一套规则比 */
export function utf8ToByteText(text: string): string {
  return Buffer.from(text, 'utf8').toString('latin1');
}

/** 展示用：把字节串按 UTF-8 还原，中文关键字、文件名能正常显示 */
export function fromByteText(text: string): string {
  return Buffer.from(text, 'latin1').toString('utf8');
}

const ASCII_SPACES = new Set(['\t', '\n', '\v', '\f', '\r', ' ']);

/** 只去 ASCII 空白：String#trim 会去掉 0xA0，而它可能是中文 UTF-8 编码的末字节 */
export function asciiTrim(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && ASCII_SPACES.has(text.charAt(start))) {
    start++;
  }
  while (end > start && ASCII_SPACES.has(text.charAt(end - 1))) {
    end--;
  }
  return text.slice(start, end);
}

/** 只折叠 ASCII 字母，字节 0x80 以上原样保留：多字节字符的某个字节不会被当成拉丁字母折叠 */
export function asciiLower(text: string): string {
  return text.replaceAll(/[A-Z]/g, (letter) => letter.toLowerCase());
}
