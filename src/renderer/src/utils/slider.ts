export function clampSliderValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/** 吸附到 step 网格；端点直接返回 min/max，保证滑到最右时能精确得到最大值。 */
export function snapSliderValue(value: number, min: number, max: number, step: number): number {
  const clamped = clampSliderValue(value, min, max)
  if (clamped <= min) return min
  if (clamped >= max) return max
  if (!Number.isFinite(step) || step <= 0) return clamped
  const steps = Math.round((clamped - min) / step)
  const snapped = min + steps * step
  return clampSliderValue(Number(snapped.toFixed(10)), min, max)
}

export function sliderRatio(value: number, min: number, max: number): number {
  if (max <= min) return 0
  return Math.min(1, Math.max(0, (value - min) / (max - min)))
}

export function pointerSliderValue(
  clientX: number,
  trackLeft: number,
  trackWidth: number,
  grabOffset: number,
  min: number,
  max: number,
  step: number,
): number | null {
  if (!(trackWidth > 0)) return null
  const ratio = Math.min(1, Math.max(0, (clientX - grabOffset - trackLeft) / trackWidth))
  return snapSliderValue(min + ratio * (max - min), min, max, step)
}

export function stepSliderValue(value: number, deltaSteps: number, min: number, max: number, step: number): number {
  return snapSliderValue(value + deltaSteps * step, min, max, step)
}
