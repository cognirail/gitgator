// 扫描在「一字节一字符」的字符串上做（latin1 解码）：与旧 Perl 按字节匹配一致，二进制与非 UTF-8 内容不丢字节。
// 不依赖 Node，浏览器可用；latin1 不用 TextDecoder('latin1')：浏览器按 windows-1252 解码，0x80–0x9F 映射不同。

// 分块展开参数：一次传太多会爆栈，逐字符拼接是 O(n²)
const CHUNK = 8192;

export function toByteText(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let start = 0; start < bytes.length; start += CHUNK) {
    parts.push(String.fromCodePoint(...bytes.subarray(start, start + CHUNK)));
  }
  return parts.join('');
}

/** 与 Buffer.from(text, 'latin1') 一致：每个 UTF-16 码元取低 8 位 */
function fromLatin1(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) {
    const codePoint = text.codePointAt(index) ?? 0;
    if (codePoint > 0xff_ff) {
      // 代理对：codePointAt 合成了整个码点，拆回高、低两个码元再各取低 8 位
      const offset = codePoint - 0x1_00_00;
      bytes[index] = (0xd8_00 + (offset >> 10)) & 0xff;
      index++;
      bytes[index] = (0xdc_00 + (offset & 0x3_ff)) & 0xff;
    } else {
      bytes[index] = codePoint & 0xff;
    }
  }
  return bytes;
}

const utf8Encoder = new TextEncoder();
// ignoreBOM：保留开头的 EF BB BF（U+FEFF），默认会被吞掉
const utf8Decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/** ref 名、路径这类按 UTF-8 解码过的字符串转回字节串，才能和内容用同一套规则比 */
export function utf8ToByteText(text: string): string {
  return toByteText(utf8Encoder.encode(text));
}

/** 展示用：把字节串按 UTF-8 还原，中文关键字、文件名能正常显示 */
export function fromByteText(text: string): string {
  return utf8Decoder.decode(fromLatin1(text));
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
