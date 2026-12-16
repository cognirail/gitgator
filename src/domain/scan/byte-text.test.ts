import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';

import { fromByteText, toByteText, utf8ToByteText } from './byte-text.ts';

// 对照基准：改写前的 Buffer 实现，只留在测试里
const reference = {
  toByteText: (bytes: Uint8Array): string =>
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1'),
  utf8ToByteText: (text: string): string => Buffer.from(text, 'utf8').toString('latin1'),
  fromByteText: (text: string): string => Buffer.from(text, 'latin1').toString('utf8'),
};

const units = (...codeUnits: number[]): string => String.fromCodePoint(...codeUnits);

function assertSame(actual: string, expected: string, label: string): void {
  // 先比长度，失败信息能区分「替换字符个数不同」与「位置或值不同」
  assert.equal(actual.length, expected.length, `${label}: length`);
  assert.equal(actual, expected, label);
}

function assertAllEqual(bytes: Uint8Array, label: string): void {
  const text = toByteText(bytes);
  assertSame(text, reference.toByteText(bytes), `${label} toByteText`);
  assertSame(fromByteText(text), reference.fromByteText(text), `${label} fromByteText`);
}

// xorshift32：固定种子，失败可复现
function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4_294_967_296;
  };
}

// UTF-8 结构字节：ASCII、续字节边界、各长度首字节、非法首字节
const STRUCTURE_BYTES = [0x41, 0x80, 0xbf, 0xc0, 0xc2, 0xe0, 0xed, 0xef, 0xf0, 0xf4, 0xf5, 0xff];

void test('every single byte maps 1:1 like Buffer latin1', () => {
  for (let byte = 0; byte < 256; byte++) {
    const bytes = Uint8Array.of(byte);
    assert.equal(toByteText(bytes).codePointAt(0), byte);
    assertAllEqual(bytes, `byte 0x${byte.toString(16)}`);
  }
  assertAllEqual(
    Uint8Array.from({ length: 256 }, (_, byte) => byte),
    'all 256 bytes',
  );
});

void test('respects byteOffset and byteLength of a subarray view', () => {
  const backing = Uint8Array.from({ length: 64 }, (_, index) => 200 - index);
  const view = backing.subarray(7, 41);
  assertSame(toByteText(view), reference.toByteText(view), 'subarray');
});

void test('random byte arrays match Buffer (fixed seed)', () => {
  const next = rng(0x9a_7e_6a_70);
  for (let round = 0; round < 2500; round++) {
    const length = Math.floor(next() * 4097);
    const bytes = new Uint8Array(length);
    // 一半随机全字节，一半偏向 UTF-8 结构字节，多撞非法与截断序列
    const isBiased = round % 2 === 1;
    for (let index = 0; index < length; index++) {
      bytes[index] = isBiased
        ? (STRUCTURE_BYTES[Math.floor(next() * STRUCTURE_BYTES.length)] ?? 0)
        : Math.floor(next() * 256);
    }
    assertAllEqual(bytes, `round ${round}`);
  }
});

void test('long input stays linear and equal', () => {
  const bytes = Uint8Array.from({ length: 5_000_000 }, (_, index) => (index * 31) & 0xff);
  assertAllEqual(bytes, '5MB');
});

void test('handcrafted invalid UTF-8 replaces like Buffer', () => {
  const cases: number[][] = [
    [0xef, 0xbb, 0xbf, 0x41], // 开头 BOM 要保留
    [0x80],
    [0xbf, 0x80],
    [0xc0, 0x80], // 过长编码
    [0xc1, 0xbf],
    [0xe0, 0x80, 0x80],
    [0xe0, 0x9f, 0xbf],
    [0xed, 0xa0, 0x80], // 编码后的代理项
    [0xed, 0xbf, 0xbf],
    [0xf0, 0x80, 0x80, 0x80],
    [0xf4, 0x90, 0x80, 0x80], // 超出 U+10FFFF
    [0xf5, 0x80, 0x80, 0x80],
    [0xf8, 0x88, 0x80, 0x80, 0x80],
    [0xfe],
    [0xff],
    [0xc2], // 截断
    [0xe4, 0xb8], // 「中」截断
    [0xf0, 0x9f, 0x98], // emoji 截断
    [0x41, 0xe4, 0xb8, 0x41],
    [0xf0, 0x9f, 0x41, 0x98, 0x80],
    [0xe4, 0xb8, 0xad, 0xe6, 0x96], // 完整中字后接截断
    [0xc2, 0xc2, 0xa0],
    [0xe0, 0xa0],
    [0xf1, 0x80, 0x80],
    [0x00, 0xff, 0x00],
  ];
  for (const bytes of cases) {
    assertAllEqual(Uint8Array.from(bytes), bytes.map((byte) => byte.toString(16)).join(' '));
  }
});

void test('utf8ToByteText matches Buffer, including lone surrogates', () => {
  const texts = [
    '',
    'refs/heads/main',
    '中文路径/文件.txt',
    `${units(0xfe_ff)}bom`,
    units(0, 0x7f, 0x80, 0xff, 0x1_00, 0x7_ff, 0x8_00, 0xff_ff),
    '😀 emoji 𝄞',
    units(0xd8_00),
    units(0xdc_00),
    units(0x61, 0xd8_00, 0x62),
    units(0x61, 0xdc_00, 0xd8_00, 0x62),
    units(0xd8_3d, 0xd8_3d, 0xde_00),
    units(0xde_00, 0xd8_3d),
    units(0x65, 0xd8_3d),
  ];
  for (const text of texts) {
    const bytes = utf8ToByteText(text);
    assertSame(bytes, reference.utf8ToByteText(text), `utf8ToByteText ${JSON.stringify(text)}`);
    assertSame(
      fromByteText(bytes),
      reference.fromByteText(bytes),
      `round trip ${JSON.stringify(text)}`,
    );
  }
});

void test('fromByteText takes the low byte of each UTF-16 code unit like Buffer latin1', () => {
  const texts = [
    units(0x1_00, 0x1_ff, 0x4e_2d),
    '中文',
    '😀',
    units(0xdb_ff, 0xdf_ff),
    units(0xd8_00, 0x78),
    units(0x61, 0xe4, 0xa0),
  ];
  for (const text of texts) {
    assertSame(fromByteText(text), reference.fromByteText(text), JSON.stringify(text));
  }
});

void test('random UTF-16 strings (with lone surrogates) match Buffer', () => {
  const next = rng(0x5e_ed_00_01);
  const pick = (): number => {
    const roll = next();
    if (roll < 0.3) {
      return Math.floor(next() * 0x80);
    }
    if (roll < 0.5) {
      return 0xd8_00 + Math.floor(next() * 0x8_00); // 任意代理项，常落单也常成对
    }
    return roll < 0.7 ? 0x4e_00 + Math.floor(next() * 0x5_00) : Math.floor(next() * 0x1_00_00);
  };
  for (let round = 0; round < 2000; round++) {
    const length = Math.floor(next() * 64);
    const text = units(...Array.from({ length }, pick));
    assertSame(
      utf8ToByteText(text),
      reference.utf8ToByteText(text),
      `round ${round} utf8ToByteText`,
    );
    assertSame(fromByteText(text), reference.fromByteText(text), `round ${round} fromByteText`);
  }
});
