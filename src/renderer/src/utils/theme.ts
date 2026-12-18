import { hexToRgb, hexToRgba, mixHex } from './color'

export type ThemeBackgroundStyle = 'solid' | 'gradient'

/** 根窗口背景。opacity=1 时所有渐变色标都必须是 100% 不透明。 */
export function buildThemeBackground(
  style: ThemeBackgroundStyle,
  backgroundColor: string,
  accentColor: string,
  opacity: number,
): string {
  const alpha = Math.max(0, Math.min(1, Number.isFinite(opacity) ? opacity : 1))
  if (style !== 'gradient') return hexToRgba(backgroundColor, alpha)

  // 渐变末端保持原设计的 35% 副色比例，但先在背景色上混成实色；
  // 透明度只由 opacity 统一控制，避免 100% 时仍能透出桌面。
  const gradientEnd = mixHex(backgroundColor, accentColor, 0.35)
  return `linear-gradient(135deg, ${hexToRgba(backgroundColor, alpha)} 0%, ${hexToRgba(gradientEnd, alpha)} 100%)`
}

/**
 * 下拉框/弹窗等 elevated 背景。
 * 窗口不透明度只影响主背景，不允许它连带淡化控件底色、文字或边框。
 */
export function buildElevatedBackground(backgroundColor: string): string {
  const [br, bg, bb] = hexToRgb(backgroundColor)
  const bgLuma = (br * 299 + bg * 587 + bb * 114) / 1000
  const step = bgLuma > 128 ? -6 : 12
  const r = Math.max(0, Math.min(255, br + step))
  const g = Math.max(0, Math.min(255, bg + step))
  const b = Math.max(0, Math.min(255, bb + step))
  return `rgba(${r}, ${g}, ${b}, 1)`
}
