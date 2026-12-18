import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

interface ColorPickerProps {
  value: string
  onChange: (color: string) => void
}

const PRESETS = ['#4F8AFF', '#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#111827', '#FFFFFF']
const DEFAULT_COLOR = '#4F8AFF'

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function normalizeHex(value: string): string | null {
  const raw = value.trim()
  if (raw === 'transparent') return 'transparent'
  const v = raw.startsWith('#') ? raw.slice(1) : raw
  if (/^[0-9a-fA-F]{3}$/.test(v)) {
    return `#${v
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase()}`
  }
  if (/^[0-9a-fA-F]{6}$/.test(v)) {
    return `#${v.toUpperCase()}`
  }
  return null
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const normalized = normalizeHex(hex)
  const safe = normalized && normalized !== 'transparent' ? normalized : DEFAULT_COLOR
  const raw = safe.slice(1)
  return {
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
  }
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b]
    .map((value) => clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255
  const gn = g / 255
  const bn = b / 255
  const max = Math.max(rn, gn, bn)
  const min = Math.min(rn, gn, bn)
  const delta = max - min
  let h = 0

  if (delta !== 0) {
    if (max === rn) h = 60 * (((gn - bn) / delta) % 6)
    else if (max === gn) h = 60 * ((bn - rn) / delta + 2)
    else h = 60 * ((rn - gn) / delta + 4)
  }

  if (h < 0) h += 360

  return {
    h,
    s: max === 0 ? 0 : delta / max,
    v: max,
  }
}

function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const c = v * s
  const hh = (h % 360) / 60
  const x = c * (1 - Math.abs((hh % 2) - 1))
  let r1 = 0
  let g1 = 0
  let b1 = 0

  if (hh >= 0 && hh < 1) {
    r1 = c
    g1 = x
  } else if (hh < 2) {
    r1 = x
    g1 = c
  } else if (hh < 3) {
    g1 = c
    b1 = x
  } else if (hh < 4) {
    g1 = x
    b1 = c
  } else if (hh < 5) {
    r1 = x
    b1 = c
  } else {
    r1 = c
    b1 = x
  }

  const m = v - c
  return {
    r: (r1 + m) * 255,
    g: (g1 + m) * 255,
    b: (b1 + m) * 255,
  }
}

function hsvToHex(h: number, s: number, v: number): string {
  const { r, g, b } = hsvToRgb(h, s, v)
  return rgbToHex(r, g, b)
}

export default function ColorPicker({ value, onChange }: ColorPickerProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const hueRef = useRef<HTMLDivElement>(null)
  // 正在拖拽色板/色相条时，忽略外部点击检测
  const interactingRef = useRef(false)
  // 拖拽中标记：比 e.buttons 更可靠（WebView2 下 capture + 合成事件偶发漏报 buttons）
  const draggingPanelRef = useRef(false)
  const draggingHueRef = useRef(false)
  const [draft, setDraft] = useState(value)
  const [open, setOpen] = useState(false)
  const [popupStyle, setPopupStyle] = useState<React.CSSProperties>({})
  const [{ h, s, v }, setHsv] = useState(() => {
    const { r, g, b } = hexToRgb(value)
    return rgbToHsv(r, g, b)
  })

  const normalized = useMemo(() => normalizeHex(value) || DEFAULT_COLOR, [value])
  const isTransparent = value === 'transparent'

  useEffect(() => {
    setDraft(value)
    if (value !== 'transparent') {
      const { r, g, b } = hexToRgb(value)
      setHsv(rgbToHsv(r, g, b))
    }
  }, [value])

  useEffect(() => {
    if (!open) return

    const updatePopupPosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const popupWidth = 248
      const popupHeight = 250
      const gap = 8
      const left = clamp(rect.right - popupWidth, 12, Math.max(12, window.innerWidth - popupWidth - 12))
      const preferredTop = rect.bottom + gap
      const top =
        preferredTop + popupHeight <= window.innerHeight - 12
          ? preferredTop
          : Math.max(12, rect.top - popupHeight - gap)
      setPopupStyle({ left, top, width: popupWidth })
    }

    updatePopupPosition()

    // 点击外部关闭：同时监听 mousedown 和 pointerdown，确保无论哪种事件都能拦截
    const handleClickOutside = (event: MouseEvent | PointerEvent) => {
      // 正在拖拽色板/色相条时忽略（避免 setPointerCapture 导致的误判）
      if (interactingRef.current) return
      if (rootRef.current?.contains(event.target as Node)) return
      setOpen(false)
    }
    // resize/scroll 用 rAF 合帧：事件里读 getBoundingClientRect 后立刻写 style
    // 是典型的读写交错布局抖动；滚动时每帧触发会造成卡顿。合并到每帧一次。
    let rafId: number | null = null
    const scheduleUpdate = () => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        updatePopupPosition()
      })
    }
    const handleResize = () => scheduleUpdate()
    window.addEventListener('mousedown', handleClickOutside)
    window.addEventListener('pointerdown', handleClickOutside)
    window.addEventListener('resize', handleResize)
    window.addEventListener('scroll', scheduleUpdate, true)
    return () => {
      window.removeEventListener('mousedown', handleClickOutside)
      window.removeEventListener('pointerdown', handleClickOutside)
      window.removeEventListener('resize', handleResize)
      window.removeEventListener('scroll', scheduleUpdate, true)
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [open])

  const emitColor = useCallback(
    (nextH: number, nextS: number, nextV: number) => {
      const nextHex = hsvToHex(nextH, nextS, nextV)
      setHsv({ h: nextH, s: nextS, v: nextV })
      onChange(nextHex)
    },
    [onChange],
  )

  const updatePanelFromPoint = useCallback(
    (clientX: number, clientY: number) => {
      const rect = panelRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0 || rect.height <= 0) return
      const nextS = clamp((clientX - rect.left) / rect.width, 0, 1)
      const nextV = clamp(1 - (clientY - rect.top) / rect.height, 0, 1)
      emitColor(h, nextS, nextV)
    },
    [emitColor, h],
  )

  const updateHueFromPoint = useCallback(
    (clientX: number) => {
      const rect = hueRef.current?.getBoundingClientRect()
      if (!rect || rect.width <= 0) return
      const ratio = clamp((clientX - rect.left) / rect.width, 0, 1)
      emitColor(ratio * 360, s, v)
    },
    [emitColor, s, v],
  )

  // 用 ref 持有最新回调，供原生事件处理器调用
  const updatePanelRef = useRef<(x: number, y: number) => void>(() => {})
  updatePanelRef.current = updatePanelFromPoint

  const updateHueRef = useRef<(x: number) => void>(() => {})
  updateHueRef.current = updateHueFromPoint

  // 色板：capture 打在面板本身（不依赖子元素），拖拽用 ref 守卫
  const handlePanelPointerDown = useCallback((e: React.PointerEvent) => {
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    interactingRef.current = true
    draggingPanelRef.current = true
    window.electron.startInteraction()
    updatePanelRef.current(e.clientX, e.clientY)
  }, [])

  const handlePanelPointerMove = useCallback((e: React.PointerEvent) => {
    if (!draggingPanelRef.current) return
    updatePanelRef.current(e.clientX, e.clientY)
  }, [])

  const handlePanelPointerUp = useCallback(() => {
    draggingPanelRef.current = false
    interactingRef.current = false
    window.electron.endInteraction()
  }, [])

  // 色相条：同上模式
  const handleHuePointerDown = useCallback((e: React.PointerEvent) => {
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    interactingRef.current = true
    draggingHueRef.current = true
    window.electron.startInteraction()
    updateHueRef.current(e.clientX)
  }, [])

  const handleHuePointerMove = useCallback((e: React.PointerEvent) => {
    if (!draggingHueRef.current) return
    updateHueRef.current(e.clientX)
  }, [])

  const handleHuePointerUp = useCallback(() => {
    draggingHueRef.current = false
    interactingRef.current = false
    window.electron.endInteraction()
  }, [])

  const panelCursorStyle = {
    left: `${s * 100}%`,
    top: `${(1 - v) * 100}%`,
  }

  const hueCursorStyle = {
    left: `${(h / 360) * 100}%`,
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="flex items-center gap-2 rounded-md border border-themed-06 bg-themed-04 px-2 py-1.5 hover:bg-themed-06"
        title={isTransparent ? '当前为透明' : normalized}
      >
        <div className="relative w-8 h-5 rounded border border-themed-10 overflow-hidden">
          <div className="absolute inset-0 bg-[linear-gradient(45deg,#d4d4d4_25%,transparent_25%,transparent_50%,#d4d4d4_50%,#d4d4d4_75%,transparent_75%,transparent)] bg-[length:8px_8px]" />
          <div className="absolute inset-0" style={{ backgroundColor: isTransparent ? 'transparent' : normalized }} />
        </div>
        <span className="text-[13px] font-mono text-themed-60 min-w-[74px] text-left">
          {isTransparent ? 'TRANSPARENT' : normalized}
        </span>
      </button>

      {open && (
        <div
          className="fixed z-[120] rounded-xl border border-themed-06 bg-[var(--theme-bg-elevated)] p-3 shadow-2xl backdrop-blur-xl"
          style={popupStyle}
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2 mb-2">
            <input
              type="text"
              value={draft}
              onChange={(e) => {
                const next = e.target.value
                setDraft(next)
                if (next.trim().toLowerCase() === 'transparent') {
                  onChange('transparent')
                  return
                }
                const normalizedHex = normalizeHex(next)
                if (!normalizedHex || normalizedHex === 'transparent') return
                onChange(normalizedHex)
              }}
              onBlur={() => {
                const normalizedHex = normalizeHex(draft)
                setDraft(normalizedHex || value)
              }}
              className="flex-1 px-2.5 py-1.5 bg-themed-04 border border-themed-06 rounded-md text-[13px] text-themed-90 focus:outline-none focus:border-themed-20 uppercase"
            />
            <button
              type="button"
              onClick={() => onChange(isTransparent ? DEFAULT_COLOR : 'transparent')}
              className={`px-2 py-1.5 rounded-md text-[13px] border transition-colors ${
                isTransparent
                  ? 'bg-themed-10 border-themed-10 text-themed'
                  : 'bg-themed-04 border-themed-06 text-themed-50 hover:text-themed-80'
              }`}
            >
              透明
            </button>
          </div>

          <div
            ref={panelRef}
            className="relative h-28 rounded-md overflow-hidden cursor-crosshair touch-none border border-themed-08"
            style={{ backgroundColor: hsvToHex(h, 1, 1) }}
            onPointerDown={handlePanelPointerDown}
            onPointerMove={handlePanelPointerMove}
            onPointerUp={handlePanelPointerUp}
          >
            <div className="absolute inset-0 bg-gradient-to-r from-white to-transparent" />
            <div className="absolute inset-0 bg-gradient-to-t from-black to-transparent" />
            <div
              className="absolute w-3.5 h-3.5 rounded-full border-2 border-white shadow-md -translate-x-1/2 -translate-y-1/2"
              style={{
                ...panelCursorStyle,
                boxShadow: '0 0 0 1px rgba(0,0,0,0.18)',
              }}
            />
          </div>

          <div
            ref={hueRef}
            className="relative mt-2 h-3.5 rounded-full overflow-hidden cursor-ew-resize touch-none border border-themed-08"
            style={{
              background:
                'linear-gradient(90deg, #FF0000 0%, #FFFF00 17%, #00FF00 33%, #00FFFF 50%, #0000FF 67%, #FF00FF 83%, #FF0000 100%)',
            }}
            onPointerDown={handleHuePointerDown}
            onPointerMove={handleHuePointerMove}
            onPointerUp={handleHuePointerUp}
          >
            <div
              className="absolute top-1/2 w-3.5 h-3.5 rounded-full border-2 border-white bg-white shadow-md -translate-x-1/2 -translate-y-1/2"
              style={{
                ...hueCursorStyle,
                boxShadow: '0 0 0 1px rgba(0,0,0,0.18)',
              }}
            />
          </div>

          <div className="mt-2 flex items-center gap-1">
            {PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => onChange(preset)}
                className="w-5 h-5 rounded-full border border-themed-10"
                style={{ backgroundColor: preset }}
                title={preset}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
