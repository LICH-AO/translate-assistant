// 颜色工具
// 在 App.tsx / ScreenshotSelector.tsx / ColorPicker.tsx 中各自重复实现，这里抽出来共用

/**
 * 解析 hex 颜色为 [r, g, b]（每个分量 0-255）
 * - 支持 #RGB 和 #RRGGBB
 * - 非法输入或空字符串返回 [0, 0, 0]
 */
export function hexToRgb(hex: string): [number, number, number] {
  if (!hex || typeof hex !== 'string') return [0, 0, 0]
  const h = hex.replace('#', '')
  const full =
    h.length === 3
      ? h
          .split('')
          .map((c) => c + c)
          .join('')
      : h.padEnd(6, '0').slice(0, 6)
  return [
    parseInt(full.substring(0, 2), 16) || 0,
    parseInt(full.substring(2, 4), 16) || 0,
    parseInt(full.substring(4, 6), 16) || 0,
  ]
}

/**
 * 解析 hex 颜色为 rgba 字符串
 * - alpha 取值 0-1
 * - 非法输入或空字符串返回 rgba(0,0,0,alpha)
 */
export function hexToRgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  const a = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 0))
  return `rgba(${r},${g},${b},${a})`
}

/** 按权重把 accent 混入 base，返回不透明的 #rrggbb 颜色。 */
export function mixHex(baseHex: string, accentHex: string, accentWeight: number): string {
  const w = Math.max(0, Math.min(1, Number.isFinite(accentWeight) ? accentWeight : 0))
  const [br, bg, bb] = hexToRgb(baseHex)
  const [ar, ag, ab] = hexToRgb(accentHex)
  const channel = (base: number, accent: number) =>
    Math.round(base + (accent - base) * w)
      .toString(16)
      .padStart(2, '0')
  return `#${channel(br, ar)}${channel(bg, ag)}${channel(bb, ab)}`
}
