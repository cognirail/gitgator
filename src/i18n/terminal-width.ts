// 终端显示宽度：按字素（Intl.Segmenter）算，东亚宽字符与 emoji 占两列，组合符号随前一个字素。
// 截断按列数不按字节；长路径保留开头与最后一段，中间换成 …（~/Desktop/…/repo）。
const ELLIPSIS = '…';
const WIDE = 2;
const NARROW = 1;
const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
/** East Asian Width 为 W / F 的主要区段（Unicode 15 EastAsianWidth.txt 的常用部分） */
const WIDE_RANGES: readonly (readonly [number, number])[] = [
  [0x11_00, 0x11_5f],
  [0x2e_80, 0x30_3e],
  [0x30_41, 0x33_ff],
  [0x34_00, 0x4d_bf],
  [0x4e_00, 0x9f_ff],
  [0xa0_00, 0xa4_cf],
  [0xac_00, 0xd7_a3],
  [0xf9_00, 0xfa_ff],
  [0xfe_30, 0xfe_4f],
  [0xff_00, 0xff_60],
  [0xff_e0, 0xff_e6],
  [0x2_00_00, 0x3_ff_fd],
];

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function graphemes(text: string): string[] {
  return [...segmenter.segment(text)].map((part) => part.segment);
}

function graphemeWidth(grapheme: string): number {
  const code = grapheme.codePointAt(0) ?? 0;
  if (PICTOGRAPHIC.test(grapheme) && code > 0xff) {
    return WIDE;
  }
  return WIDE_RANGES.some(([low, high]) => code >= low && code <= high) ? WIDE : NARROW;
}

export function displayWidth(text: string): number {
  return graphemes(text).reduce((total, grapheme) => total + graphemeWidth(grapheme), 0);
}

/** 超过 columns 列就截到 columns 列以内并以 … 结尾 */
export function truncateToWidth(text: string, columns: number): string {
  if (displayWidth(text) <= columns) {
    return text;
  }
  let used = displayWidth(ELLIPSIS);
  let kept = '';
  for (const grapheme of graphemes(text)) {
    const width = graphemeWidth(grapheme);
    if (used + width > columns) {
      break;
    }
    kept += grapheme;
    used += width;
  }
  return `${kept}${ELLIPSIS}`;
}

/** 家目录换成 ~；仍超宽就保留开头一段与最后一段，中间是 …；最后一段本身也放不下才截断它 */
export function elidePath(file: string, columns: number, home?: string): string {
  const shown =
    home !== undefined && (file === home || file.startsWith(`${home}/`))
      ? `~${file.slice(home.length)}`
      : file;
  if (displayWidth(shown) <= columns) {
    return shown;
  }
  const parts = shown.split('/');
  const last = parts.at(-1) ?? '';
  for (let head = parts.length - 2; head >= 1; head--) {
    const candidate = [...parts.slice(0, head), ELLIPSIS, last].join('/');
    if (displayWidth(candidate) <= columns) {
      return candidate;
    }
  }
  return truncateToWidth(last, columns);
}
