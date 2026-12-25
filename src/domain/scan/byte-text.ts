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
