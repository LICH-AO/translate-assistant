// 百度翻译签名 MD5（RFC 1321 标准）
// 来源: Joseph Myers 纯 JS 实现（已对 RFC 1321 测试向量完整验证）
// 重要: Web Crypto API (crypto.subtle.digest) 不支持 MD5，
//       所以必须用纯 JS 实现，不能用 SubtleCrypto

// 字符串 -> 字节 -> MD5 hex
export function md5(input: string): string {
  return md5Bytes(new TextEncoder().encode(input))
}

// 字节数组 -> MD5 hex（用于图片翻译签名，签名基于图片原始字节）
export function md5Bytes(inputBytes: Uint8Array): string {
  // 1. 转换为 32-bit words（little-endian）
  const n = ((inputBytes.length + 8) >> 6) + 1
  const x = new Array(n * 16).fill(0)
  let i
  for (i = 0; i < inputBytes.length; i++) {
    x[i >> 2] |= inputBytes[i] << ((i & 3) << 3)
  }
  x[i >> 2] |= 0x80 << ((i & 3) << 3)
  // 长度（bits）放在最后 2 个 word（little-endian）
  const bitLen = inputBytes.length * 8
  x[x.length - 2] = bitLen

  // 2. 初始 state（使用有符号 32-bit 表示）
  let a = 1732584193
  let b = -271733879
  let c = -1732584194
  let d = 271733878

  // 3. 主循环（64 round）
  for (let j = 0; j < x.length; j += 16) {
    const oA = a,
      oB = b,
      oC = c,
      oD = d

    a = ff(a, b, c, d, x[j + 0], 7, -680876936)
    d = ff(d, a, b, c, x[j + 1], 12, -389564586)
    c = ff(c, d, a, b, x[j + 2], 17, 606105819)
    b = ff(b, c, d, a, x[j + 3], 22, -1044525330)
    a = ff(a, b, c, d, x[j + 4], 7, -176418897)
    d = ff(d, a, b, c, x[j + 5], 12, 1200080426)
    c = ff(c, d, a, b, x[j + 6], 17, -1473231341)
    b = ff(b, c, d, a, x[j + 7], 22, -45705983)
    a = ff(a, b, c, d, x[j + 8], 7, 1770035416)
    d = ff(d, a, b, c, x[j + 9], 12, -1958414417)
    c = ff(c, d, a, b, x[j + 10], 17, -42063)
    b = ff(b, c, d, a, x[j + 11], 22, -1990404162)
    a = ff(a, b, c, d, x[j + 12], 7, 1804603682)
    d = ff(d, a, b, c, x[j + 13], 12, -40341101)
    c = ff(c, d, a, b, x[j + 14], 17, -1502002290)
    b = ff(b, c, d, a, x[j + 15], 22, 1236535329)

    a = gg(a, b, c, d, x[j + 1], 5, -165796510)
    d = gg(d, a, b, c, x[j + 6], 9, -1069501632)
    c = gg(c, d, a, b, x[j + 11], 14, 643717713)
    b = gg(b, c, d, a, x[j + 0], 20, -373897302)
    a = gg(a, b, c, d, x[j + 5], 5, -701558691)
    d = gg(d, a, b, c, x[j + 10], 9, 38016083)
    c = gg(c, d, a, b, x[j + 15], 14, -660478335)
    b = gg(b, c, d, a, x[j + 4], 20, -405537848)
    a = gg(a, b, c, d, x[j + 9], 5, 568446438)
    d = gg(d, a, b, c, x[j + 14], 9, -1019803690)
    c = gg(c, d, a, b, x[j + 3], 14, -187363961)
    b = gg(b, c, d, a, x[j + 8], 20, 1163531501)
    a = gg(a, b, c, d, x[j + 13], 5, -1444681467)
    d = gg(d, a, b, c, x[j + 2], 9, -51403784)
    c = gg(c, d, a, b, x[j + 7], 14, 1735328473)
    b = gg(b, c, d, a, x[j + 12], 20, -1926607734)

    a = hh(a, b, c, d, x[j + 5], 4, -378558)
    d = hh(d, a, b, c, x[j + 8], 11, -2022574463)
    c = hh(c, d, a, b, x[j + 11], 16, 1839030562)
    b = hh(b, c, d, a, x[j + 14], 23, -35309556)
    a = hh(a, b, c, d, x[j + 1], 4, -1530992060)
    d = hh(d, a, b, c, x[j + 4], 11, 1272893353)
    c = hh(c, d, a, b, x[j + 7], 16, -155497632)
    b = hh(b, c, d, a, x[j + 10], 23, -1094730640)
    a = hh(a, b, c, d, x[j + 13], 4, 681279174)
    d = hh(d, a, b, c, x[j + 0], 11, -358537222)
    c = hh(c, d, a, b, x[j + 3], 16, -722521979)
    b = hh(b, c, d, a, x[j + 6], 23, 76029189)
    a = hh(a, b, c, d, x[j + 9], 4, -640364487)
    d = hh(d, a, b, c, x[j + 12], 11, -421815835)
    c = hh(c, d, a, b, x[j + 15], 16, 530742520)
    b = hh(b, c, d, a, x[j + 2], 23, -995338651)

    a = ii(a, b, c, d, x[j + 0], 6, -198630844)
    d = ii(d, a, b, c, x[j + 7], 10, 1126891415)
    c = ii(c, d, a, b, x[j + 14], 15, -1416354905)
    b = ii(b, c, d, a, x[j + 5], 21, -57434055)
    a = ii(a, b, c, d, x[j + 12], 6, 1700485571)
    d = ii(d, a, b, c, x[j + 3], 10, -1894986606)
    c = ii(c, d, a, b, x[j + 10], 15, -1051523)
    b = ii(b, c, d, a, x[j + 1], 21, -2054922799)
    a = ii(a, b, c, d, x[j + 8], 6, 1873313359)
    d = ii(d, a, b, c, x[j + 15], 10, -30611744)
    c = ii(c, d, a, b, x[j + 6], 15, -1560198380)
    b = ii(b, c, d, a, x[j + 13], 21, 1309151649)
    a = ii(a, b, c, d, x[j + 4], 6, -145523070)
    d = ii(d, a, b, c, x[j + 11], 10, -1120210379)
    c = ii(c, d, a, b, x[j + 2], 15, 718787259)
    b = ii(b, c, d, a, x[j + 9], 21, -343485551)

    a = add32(a, oA)
    b = add32(b, oB)
    c = add32(c, oC)
    d = add32(d, oD)
  }

  return toHex(a) + toHex(b) + toHex(c) + toHex(d)
}

function add32(a: number, b: number): number {
  return (a + b) | 0
}

function cmn(q: number, a: number, b: number, x: number, s: number, t: number): number {
  a = add32(add32(a, q), add32(x, t))
  return add32((a << s) | (a >>> (32 - s)), b)
}

function ff(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number {
  return cmn((b & c) | (~b & d), a, b, x, s, t)
}
function gg(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number {
  return cmn((b & d) | (c & ~d), a, b, x, s, t)
}
function hh(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number {
  return cmn(b ^ c ^ d, a, b, x, s, t)
}
function ii(a: number, b: number, c: number, d: number, x: number, s: number, t: number): number {
  return cmn(c ^ (b | ~d), a, b, x, s, t)
}

function toHex(num: number): string {
  let s = ''
  for (let j = 0; j < 4; j++) {
    s += ((num >> (j * 8 + 4)) & 0x0f).toString(16) + ((num >> (j * 8)) & 0x0f).toString(16)
  }
  return s
}
