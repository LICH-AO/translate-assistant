/**
 * 把 pasteImg 归一成 <img src> 可用的字符串。
 *  - 百度：纯 base64 → 拼 data: 前缀
 *  - 已带 data: 前缀的（上游拼过）→ 原样返回，否则会嵌套成
 *    `data:image/png;base64,data:...` 的废 URL
 *  - https 图片 URL → 直接当 src 用，WebView2 会去拉
 */
export function toDisplayableImage(pasteImg: string | undefined): string {
  if (!pasteImg) return ''
  if (pasteImg.startsWith('data:')) return pasteImg
  if (/^https?:\/\//.test(pasteImg)) return pasteImg
  return `data:image/png;base64,${pasteImg}`
}
