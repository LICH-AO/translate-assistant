import { useState, useEffect, useRef, useCallback, type ReactNode } from 'react'
import { ArrowLeft, ExternalLink, CheckCircle2, Loader2, ChevronDown, Eye, EyeOff } from 'lucide-react'
import ColorPicker from './ColorPicker'
import { THEME_PRESETS, ThemePreset } from '../presets/themePresets'
import type { Config } from '../hooks/useConfig'
import { ApiConfigEditor } from '../config/apiEditor'
import { FUNCTION_METAS } from '../config/functions'
import { providers } from '../config/registry'
import type { ApiConfigShape, CredKey, FunctionKey, Provider } from '../config/types'
import { runSingleTest, type ProviderSmokeResult } from '../services/providerSmokeTest'
import { pointerSliderValue, sliderRatio, stepSliderValue } from '../utils/slider'

interface Props {
  config: Config
  onClose: () => void
  onConfigChange: (config: Config) => void
  recordingKey: string | null
  setRecordingKey: (key: string | null) => void
  isHotkeyDisabled: boolean
  setIsHotkeyDisabled: (disabled: boolean) => void
}

const TABS = [
  { id: 'appearance', label: '外观' },
  { id: 'shortcuts', label: '快捷键' },
  { id: 'api', label: '翻译服务' },
] as const

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <div className="text-[12px] uppercase tracking-[0.15em] text-themed-60 font-medium mb-2.5 px-0.5">{children}</div>
  )
}

function Row({ label, value, children }: { label: string; value?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between py-2.5 px-3 hover:bg-themed-04 rounded-md transition-colors">
      <div className="flex flex-col gap-0.5 min-w-0 flex-1">
        <span className="text-[14px] text-themed-80">{label}</span>
        {value && <span className="text-[12px] text-themed-30 font-mono">{value}</span>}
      </div>
      <div className="flex-shrink-0 ml-3">{children}</div>
    </div>
  )
}

function Slider({
  value,
  min,
  max,
  step,
  label,
  onChange,
  format,
}: {
  value: number
  min: number
  max: number
  step: number
  label: string
  onChange: (value: number) => void
  format?: (value: number) => string
}) {
  const ratio = sliderRatio(value, min, max)
  const trackRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)

  // 用 ref 保存最新参数，避免闭包过期
  const paramsRef = useRef({ value, min, max, step, onChange })
  paramsRef.current = { value, min, max, step, onChange }
  const ratioRef = useRef(ratio)
  ratioRef.current = ratio

  // 抓取偏移：按住滑块拖动时保持指针相对滑块的位置（滑块跟手），
  // 点击滑轨空白处则偏移归零、直接跳转 —— 标准滑块行为
  const grabOffsetRef = useRef(0)

  const applyRef = useRef<(x: number) => void>(() => {})
  applyRef.current = useCallback((clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const { min, max, step, onChange } = paramsRef.current
    const next = pointerSliderValue(clientX, rect.left, rect.width, grabOffsetRef.current, min, max, step)
    if (next !== null) onChange(next)
  }, [])

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    e.preventDefault()
    const thumbCenter = rect.left + ratioRef.current * rect.width
    const nearThumb = Math.abs(e.clientX - thumbCenter) <= 14
    grabOffsetRef.current = nearThumb ? e.clientX - thumbCenter : 0
    try {
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    } catch {
      // 指针已失效时仍允许普通点击更新；不要让它冒泡成未捕获异常
    }
    if (!draggingRef.current) {
      draggingRef.current = true
      window.electron.startInteraction()
    }
    applyRef.current(e.clientX)
  }, [])

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!draggingRef.current) return
    if (e.pointerType === 'mouse' && e.buttons === 0) {
      draggingRef.current = false
      window.electron.endInteraction()
      return
    }
    applyRef.current(e.clientX)
  }, [])

  const endDrag = useCallback(() => {
    if (!draggingRef.current) return
    draggingRef.current = false
    window.electron.endInteraction()
  }, [])

  const handlePointerEnd = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const el = e.currentTarget
      if (el.hasPointerCapture(e.pointerId)) {
        try {
          el.releasePointerCapture(e.pointerId)
        } catch {
          // 浏览器已经自动释放，忽略
        }
      }
      endDrag()
    },
    [endDrag],
  )

  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    const { value, min, max, step, onChange } = paramsRef.current
    let next: number
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      next = stepSliderValue(value, e.shiftKey ? 10 : 1, min, max, step)
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      next = stepSliderValue(value, e.shiftKey ? -10 : -1, min, max, step)
    } else if (e.key === 'PageUp') {
      next = stepSliderValue(value, 10, min, max, step)
    } else if (e.key === 'PageDown') {
      next = stepSliderValue(value, -10, min, max, step)
    } else if (e.key === 'Home') {
      next = min
    } else if (e.key === 'End') {
      next = max
    } else {
      return
    }
    e.preventDefault()
    if (next !== value) onChange(next)
  }, [])

  const valueText = format ? format(value) : String(value)

  return (
    <div className="flex items-center gap-3 w-44">
      <div
        ref={trackRef}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={valueText}
        className="relative flex-1 h-8 select-none touch-none cursor-grab active:cursor-grabbing rounded-sm"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        onLostPointerCapture={endDrag}
        onKeyDown={handleKeyDown}
      >
        <div className="pointer-events-none absolute left-0 right-0 top-1/2 -translate-y-1/2 h-1.5 rounded-full bg-themed-08" />
        <div
          className="pointer-events-none absolute left-0 top-1/2 -translate-y-1/2 h-1.5 rounded-full"
          style={{ width: `${ratio * 100}%`, backgroundColor: 'var(--theme-primary)' }}
        />
        <div
          className="pointer-events-none absolute top-1/2 w-4 h-4 rounded-full bg-white border-2 border-white -translate-x-1/2 -translate-y-1/2 shadow-md"
          style={{
            left: `${ratio * 100}%`,
            boxShadow: '0 0 0 3px rgba(var(--theme-primary-rgb), 0.24), 0 2px 8px rgba(0, 0, 0, 0.18)',
          }}
        />
      </div>
      <span className="text-[12px] text-themed-50 font-mono w-12 text-right tabular-nums">{valueText}</span>
    </div>
  )
}

function Segmented<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<{ value: T; label: string }>
  value: T
  onChange: (value: T) => void
}) {
  return (
    <div className="flex bg-themed-04 rounded-md p-0.5 border border-themed-06">
      {options.map((opt) => (
        <button
          key={opt.value}
          onClick={() => onChange(opt.value)}
          className={`px-2.5 py-1 text-[13px] rounded transition-all ${
            value === opt.value ? 'bg-themed-10 text-themed shadow-sm' : 'text-themed-40 hover:text-themed-60'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}

function SettingsPanel({
  config,
  onClose,
  onConfigChange,
  recordingKey,
  setRecordingKey,
  isHotkeyDisabled,
  setIsHotkeyDisabled,
}: Props) {
  const [activeTab, setActiveTab] = useState<(typeof TABS)[number]['id']>('appearance')
  const [localConfig, setLocalConfig] = useState<Config>(config)
  const [pressedKeys, setPressedKeys] = useState<string[]>([])

  // 用 ref 同步最新 localConfig / pressedKeys，避免 effect/keyup 闭包过期
  const localConfigRef = useRef(localConfig)
  localConfigRef.current = localConfig
  const pressedKeysRef = useRef(pressedKeys)
  pressedKeysRef.current = pressedKeys

  useEffect(() => {
    setLocalConfig(config)
  }, [config])

  // 失焦隐藏开关存在 Rust 端 StoreData 层（与置顶状态同层、即时落盘），
  // 不走 AppConfig 主题/配置合并流程，挂载时读取一次即可
  const [hideOnBlur, setHideOnBlur] = useState(true)
  useEffect(() => {
    window.electron
      .getHideOnBlur()
      .then(setHideOnBlur)
      .catch(() => {})
  }, [])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!recordingKey) return
      e.preventDefault()
      e.stopPropagation()

      // Esc = 取消录制，不把 Esc 本身录成快捷键（用户直觉是"按 Esc 退出"）
      if (e.key === 'Escape') {
        setRecordingKey(null)
        setPressedKeys([])
        return
      }

      const modifiers: string[] = []
      if (e.ctrlKey) modifiers.push('Ctrl')
      if (e.altKey) modifiers.push('Alt')
      if (e.shiftKey) modifiers.push('Shift')
      if (e.metaKey) modifiers.push('Meta')

      const key = e.key.toUpperCase()
      const isModifier = ['CONTROL', 'ALT', 'SHIFT', 'META'].includes(key)

      if (!isModifier) {
        const newPressedKeys = [...modifiers, key]
        setPressedKeys(newPressedKeys)
      }
    }

    const handleKeyUp = (_e: KeyboardEvent) => {
      if (!recordingKey || pressedKeysRef.current.length === 0) return
      const hotkey = pressedKeysRef.current.join('+')
      const newConfig = { ...localConfigRef.current }
      if (recordingKey === 'show') {
        newConfig.hotkeyShow = hotkey
      } else {
        newConfig.hotkeyScreenshot = hotkey
      }
      setLocalConfig(newConfig)
      onConfigChange(newConfig)
      setRecordingKey(null)
      setPressedKeys([])
    }

    window.addEventListener('keydown', handleKeyDown, { capture: true })
    window.addEventListener('keyup', handleKeyUp, { capture: true })
    return () => {
      window.removeEventListener('keydown', handleKeyDown, { capture: true })
      window.removeEventListener('keyup', handleKeyUp, { capture: true })
    }
  }, [recordingKey, onConfigChange, setRecordingKey])

  // 录制快捷键时禁用全局快捷键，结束录制时重新注册
  // 用 ref 跟踪 isHotkeyDisabled：避免 setIsHotkeyDisabled 自身导致 effect 反复重跑
  const isHotkeyDisabledRef = useRef(isHotkeyDisabled)
  isHotkeyDisabledRef.current = isHotkeyDisabled
  useEffect(() => {
    if (recordingKey) {
      setIsHotkeyDisabled(true)
      window.electron.unregisterAllShortcuts()
    } else if (isHotkeyDisabledRef.current) {
      setIsHotkeyDisabled(false)
      void window.electron.saveConfig(localConfigRef.current).finally(() => window.electron.registerAllShortcuts())
    }
  }, [recordingKey, setIsHotkeyDisabled])

  // 录制中直接点返回会卸载设置页；必须在这里恢复热键和父组件的录制状态。
  useEffect(
    () => () => {
      if (!isHotkeyDisabledRef.current) return
      setRecordingKey(null)
      setIsHotkeyDisabled(false)
      void window.electron.saveConfig(localConfigRef.current).finally(() => window.electron.registerAllShortcuts())
    },
    [setIsHotkeyDisabled, setRecordingKey],
  )

  // 切换预设主题：把整套 theme 部分覆盖
  const applyPreset = (preset: ThemePreset) => {
    const newTheme = { ...localConfig.theme, ...preset.theme }
    const newConfig = { ...localConfig, theme: newTheme }
    setLocalConfig(newConfig)
    onConfigChange(newConfig)
  }

  const updateTheme = <K extends keyof Config['theme']>(key: K, value: Config['theme'][K]) => {
    const newTheme = { ...localConfig.theme, [key]: value }
    const newConfig = { ...localConfig, theme: newTheme }
    setLocalConfig(newConfig)
    onConfigChange(newConfig)
  }

  // API 配置由领域对象统一编辑：组件不再处理多层对象拷贝和字段路径。
  const editApi = (mutate: (editor: ApiConfigEditor) => ApiConfigEditor) => {
    const nextApi = mutate(ApiConfigEditor.from(localConfig.api)).toApi()
    const newConfig = { ...localConfig, api: nextApi }
    setLocalConfig(newConfig)
    onConfigChange(newConfig)
  }

  const updateApiType = (type: 'general' | 'llm') => {
    editApi((editor) => editor.withTextApiType(type))
  }

  const switchProvider = (fn: FunctionKey, provider: Provider) => {
    editApi((editor) => editor.withProvider(fn, provider))
  }

  // 一键把四个功能切到同一厂商：复用 ApiConfigEditor 的逐项迁移逻辑，
  // 确保默认 endpoint、共享凭据骨架都被正确填充。
  const bulkSwitchProvider = (provider: Provider) => {
    const profile = providers.get(provider)
    editApi((editor) => {
      let next = editor
      for (const fn of ['textGeneral', 'textLLM', 'detect', 'image'] as FunctionKey[]) {
        if (profile.supports(fn) && editor.providerOf(fn) !== provider) {
          next = next.withProvider(fn, provider)
        }
      }
      return next
    })
  }

  const updateProviderCred = (fn: FunctionKey, provider: Provider, key: CredKey, value: string) => {
    editApi((editor) => editor.withCred(fn, provider, key, value))
  }

  const updateSharedCred = (provider: Provider, key: CredKey, value: string) => {
    editApi((editor) => editor.withSharedCred(provider, key, value))
  }

  const resetEndpoint = (fn: FunctionKey, provider: Provider) => {
    editApi((editor) => editor.withDefaultEndpoint(fn, provider))
  }

  const updateScreenshot = <K extends keyof Config['screenshot']>(key: K, value: Config['screenshot'][K]) => {
    const newScreenshot = { ...localConfig.screenshot, [key]: value }
    const newConfig = { ...localConfig, screenshot: newScreenshot }
    setLocalConfig(newConfig)
    onConfigChange(newConfig)
  }

  return (
    <div className="settings-panel w-full h-full flex flex-col text-themed" style={{ minHeight: 0 }}>
      {/* Header */}
      <div className="flex items-center justify-between px-4 h-9 border-b border-themed-06 flex-shrink-0">
        <button
          onClick={onClose}
          className="flex items-center gap-1.5 text-themed-40 hover:text-themed-80 transition-colors"
        >
          <ArrowLeft size={12} />
          <span className="text-[14px] font-medium tracking-wide uppercase">设置</span>
        </button>
        <span className="text-[11px] text-themed-20 font-mono uppercase tracking-wider">
          {activeTab === 'appearance' && 'APPEARANCE'}
          {activeTab === 'shortcuts' && 'HOTKEYS'}
          {activeTab === 'api' && 'SERVICE'}
        </span>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-themed-06 flex-shrink-0 px-2">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`px-3 py-2.5 text-[14px] font-medium relative transition-colors ${
              activeTab === tab.id ? 'text-themed' : 'text-themed-40 hover:text-themed-60'
            }`}
          >
            {tab.label}
            {activeTab === tab.id && <span className="absolute bottom-0 left-2 right-2 h-px bg-icon" />}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-3 py-3" style={{ minHeight: 0 }}>
        {activeTab === 'appearance' && (
          <div className="space-y-5">
            <div>
              <SectionTitle>主题预设</SectionTitle>
              <div className="grid grid-cols-5 gap-2">
                {THEME_PRESETS.map((preset) => (
                  <PresetCard
                    key={preset.id}
                    preset={preset}
                    currentTheme={localConfig.theme}
                    onApply={() => applyPreset(preset)}
                  />
                ))}
              </div>
              <div className="mt-2 text-[12px] text-themed-30 leading-relaxed">
                点击预设卡片即可切换整套配色；下方"视觉"中仍可微调单值
              </div>
            </div>

            <div>
              <SectionTitle>视觉</SectionTitle>
              <div className="bg-themed-04 border border-themed-06 rounded-lg">
                <Row label="不透明度" value={`${Math.round(localConfig.theme.opacity * 100)}%`}>
                  <Slider
                    value={localConfig.theme.opacity}
                    min={0.3}
                    max={1}
                    step={0.01}
                    label="不透明度"
                    onChange={(v: number) => updateTheme('opacity', v)}
                    format={(v: number) => `${Math.round(v * 100)}%`}
                  />
                </Row>
                <Row label="字体大小" value={`${localConfig.theme.fontSize}px`}>
                  <Slider
                    value={localConfig.theme.fontSize}
                    min={11}
                    max={35}
                    step={0.1}
                    label="字体大小"
                    onChange={(v: number) => updateTheme('fontSize', v)}
                    format={(v: number) => `${v.toFixed(1)}px`}
                  />
                </Row>
                <Row label="背景样式">
                  <Segmented
                    options={
                      [
                        { value: 'solid', label: '纯色' },
                        { value: 'gradient', label: '渐变' },
                      ] as const
                    }
                    value={localConfig.theme.backgroundStyle}
                    onChange={(v) => updateTheme('backgroundStyle', v)}
                  />
                </Row>
                <Row label="背景颜色">
                  <ColorPicker
                    value={localConfig.theme.backgroundColor}
                    onChange={(v: string) => updateTheme('backgroundColor', v)}
                  />
                </Row>
                {localConfig.theme.backgroundStyle === 'gradient' && (
                  <Row label="渐变副色" value="仅渐变模式生效">
                    <ColorPicker
                      value={localConfig.theme.accentColor}
                      onChange={(v: string) => updateTheme('accentColor', v)}
                    />
                  </Row>
                )}
                <Row label="字体颜色">
                  <ColorPicker
                    value={localConfig.theme.textColor}
                    onChange={(v: string) => updateTheme('textColor', v)}
                  />
                </Row>
              </div>
            </div>

            <div>
              <SectionTitle>截图遮罩</SectionTitle>
              <div className="bg-themed-04 border border-themed-06 rounded-lg">
                <Row label="遮罩颜色" value="仅遮罩不透明度 &gt; 0 时可见">
                  <ColorPicker
                    value={localConfig.screenshot?.overlayColor ?? '#8c8c8c'}
                    onChange={(v: string) => updateScreenshot('overlayColor', v)}
                  />
                </Row>
                <Row label="遮罩不透明度" value={`${Math.round((localConfig.screenshot?.overlayOpacity ?? 0) * 100)}%`}>
                  <Slider
                    value={localConfig.screenshot?.overlayOpacity ?? 0}
                    min={0}
                    max={0.6}
                    step={0.01}
                    label="遮罩不透明度"
                    onChange={(v: number) => updateScreenshot('overlayOpacity', v)}
                    format={(v: number) => `${Math.round(v * 100)}%`}
                  />
                </Row>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'shortcuts' && (
          <div className="space-y-5">
            <div>
              <SectionTitle>全局快捷键</SectionTitle>
              <div className="bg-themed-04 border border-themed-06 rounded-lg">
                <Row label="唤出窗口" value={localConfig.hotkeyShow}>
                  <button
                    onClick={() => setRecordingKey('show')}
                    className={`px-3 py-1.5 text-[13px] font-mono rounded border transition-all ${
                      recordingKey === 'show'
                        ? 'animate-pulse-subtle'
                        : 'border-themed-10 hover:border-themed-20 text-themed-60 hover:text-themed-80'
                    }`}
                    style={
                      recordingKey === 'show'
                        ? {
                            borderColor: localConfig.theme.primaryColor,
                            backgroundColor: `${localConfig.theme.primaryColor}1A`,
                            color: localConfig.theme.primaryColor,
                          }
                        : undefined
                    }
                  >
                    {recordingKey === 'show' ? '按下任意键...' : '录制'}
                  </button>
                </Row>
                <Row label="截图翻译" value={localConfig.hotkeyScreenshot}>
                  <button
                    onClick={() => setRecordingKey('screenshot')}
                    className={`px-3 py-1.5 text-[13px] font-mono rounded border transition-all ${
                      recordingKey === 'screenshot'
                        ? 'animate-pulse-subtle'
                        : 'border-themed-10 hover:border-themed-20 text-themed-60 hover:text-themed-80'
                    }`}
                    style={
                      recordingKey === 'screenshot'
                        ? {
                            borderColor: localConfig.theme.primaryColor,
                            backgroundColor: `${localConfig.theme.primaryColor}1A`,
                            color: localConfig.theme.primaryColor,
                          }
                        : undefined
                    }
                  >
                    {recordingKey === 'screenshot' ? '按下任意键...' : '录制'}
                  </button>
                </Row>
                <Row
                  label="截图延时"
                  value={
                    localConfig.screenshotDelayMs > 0 ? `${localConfig.screenshotDelayMs / 1000} 秒后抓屏` : '立即抓屏'
                  }
                >
                  <Segmented
                    options={
                      [
                        { value: 0, label: '立即' },
                        { value: 1000, label: '1s' },
                        { value: 2000, label: '2s' },
                        { value: 3000, label: '3s' },
                      ] as const
                    }
                    value={localConfig.screenshotDelayMs}
                    onChange={(v) => {
                      const newConfig = { ...localConfig, screenshotDelayMs: Number(v) }
                      setLocalConfig(newConfig)
                      onConfigChange(newConfig)
                    }}
                  />
                </Row>
                <Row
                  label="划区后自动翻译"
                  value={localConfig.autoTranslateOnSelect ? '自动检测语种 · 立即出译文' : '划区后需手动点「翻译」'}
                >
                  <button
                    onClick={() => {
                      const newConfig = {
                        ...localConfig,
                        autoTranslateOnSelect: !localConfig.autoTranslateOnSelect,
                      }
                      setLocalConfig(newConfig)
                      onConfigChange(newConfig)
                    }}
                    className="relative w-9 h-5 rounded-full transition-colors flex-shrink-0"
                    style={{
                      backgroundColor: localConfig.autoTranslateOnSelect
                        ? localConfig.theme.primaryColor
                        : 'var(--color-themed-10)',
                    }}
                  >
                    <span
                      className="absolute left-0 top-0.5 w-4 h-4 bg-white rounded-full transition-transform shadow-sm"
                      style={{
                        transform: localConfig.autoTranslateOnSelect ? 'translateX(18px)' : 'translateX(2px)',
                      }}
                    />
                  </button>
                </Row>
              </div>
              {localConfig.autoTranslateOnSelect && (
                <div className="mt-2 px-1 text-[12px] text-themed-40 leading-relaxed">
                  框选或调整选区后自动识别区域内语言并翻译，源语言下拉会显示检测结果。语种识别与
                  图片翻译由同一接口完成，因此每次划区会产生一次接口调用；关闭后改为手动点「翻译」。
                </div>
              )}
              {localConfig.screenshotDelayMs > 0 && (
                <div className="mt-2 px-1 text-[12px] text-themed-40 leading-relaxed">
                  延时期间先用鼠标打开要截的菜单 / 浮层，到点自动抓屏。抓右键菜单、输入法候选这类
                  「一按键盘就消失」的弹窗时用得上。
                </div>
              )}
              {isHotkeyDisabled && (
                <div
                  className="mt-2 px-3 py-2 border rounded-md text-[12px]"
                  style={{
                    backgroundColor: `${localConfig.theme.primaryColor}0D`,
                    borderColor: `${localConfig.theme.primaryColor}33`,
                    color: `${localConfig.theme.primaryColor}CC`,
                  }}
                >
                  录制模式 - 当前快捷键已临时禁用
                </div>
              )}
            </div>

            <div>
              <SectionTitle>窗口行为</SectionTitle>
              <div className="bg-themed-04 border border-themed-06 rounded-lg">
                <div className="flex items-center justify-between px-3 py-2.5">
                  <div>
                    <div className="text-[14px] text-themed-80">失焦时隐藏至后台</div>
                    <div className="text-[12px] text-themed-40 mt-0.5">点击窗口外时自动收起，按唤出快捷键再次显示</div>
                  </div>
                  <button
                    onClick={() => {
                      const next = !hideOnBlur
                      setHideOnBlur(next)
                      window.electron.setHideOnBlur(next)
                    }}
                    className="relative w-9 h-5 rounded-full transition-colors flex-shrink-0"
                    style={{
                      backgroundColor: hideOnBlur ? localConfig.theme.primaryColor : 'var(--color-themed-10)',
                    }}
                  >
                    <span
                      className="absolute left-0 top-0.5 w-4 h-4 bg-white rounded-full transition-transform shadow-sm"
                      style={{
                        transform: hideOnBlur ? 'translateX(18px)' : 'translateX(2px)',
                      }}
                    />
                  </button>
                </div>
              </div>
            </div>

            <div>
              <SectionTitle>输入框</SectionTitle>
              <div className="bg-themed-04 border border-themed-06 rounded-lg">
                <div className="flex items-center justify-between px-3 py-2.5">
                  <div>
                    <div className="text-[14px] text-themed-80">输入框可粘贴图片</div>
                    <div className="text-[12px] text-themed-40 mt-0.5">
                      关闭后粘贴图片将被忽略，仅粘贴文本（避免复制表格时被当作图片）
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      const newVal = !localConfig.pasteImageEnabled
                      const newConfig = { ...localConfig, pasteImageEnabled: newVal }
                      setLocalConfig(newConfig)
                      onConfigChange(newConfig)
                    }}
                    className="relative w-9 h-5 rounded-full transition-colors flex-shrink-0"
                    style={{
                      backgroundColor: localConfig.pasteImageEnabled
                        ? localConfig.theme.primaryColor
                        : 'var(--color-themed-10)',
                    }}
                  >
                    <span
                      className="absolute left-0 top-0.5 w-4 h-4 bg-white rounded-full transition-transform shadow-sm"
                      style={{
                        transform: localConfig.pasteImageEnabled ? 'translateX(18px)' : 'translateX(2px)',
                      }}
                    />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'api' && (
          <ApiSettingsPage
            api={localConfig.api}
            primaryColor={localConfig.theme.primaryColor}
            textApiType={localConfig.api.textApiType || 'general'}
            onUpdateApiType={updateApiType}
            onSwitchProvider={switchProvider}
            onUpdateCred={updateProviderCred}
            onResetEndpoint={resetEndpoint}
            onBulkSwitch={bulkSwitchProvider}
            onUpdateSharedCred={updateSharedCred}
          />
        )}
      </div>
    </div>
  )
}

export default SettingsPanel

// ============================================================
// API 配置页
//
// 结构：接口类型 → 厂商凭据卡片 → 功能分配。
// 设计跟随用户主题色（可在"外观"里自定义）；密钥默认隐藏，可显式切换显示。
// 数据模型：同一厂商的认证凭据只存一份（四功能共享），
// endpoint / region / 模型等属于"厂商 × 功能"关系，在卡片高级设置里编辑。
// ============================================================

const STATUS_OK = '#3B9B62'
const STATUS_WARN = '#D99C2B'
const STATUS_FAIL = '#D86B5F'

/** 功能区短标签（厂商卡片上的启用标记） */
const FN_SHORT: Record<FunctionKey, string> = {
  textGeneral: '通用',
  textLLM: '大模型',
  detect: '识别',
  image: '图片',
}

type ProviderStatus = 'idle' | 'partial' | 'ready' | 'failed'

const STATUS_META: Record<ProviderStatus, { color: string; label: string }> = {
  idle: { color: 'rgba(var(--theme-text-rgb), 0.22)', label: '未启用' },
  partial: { color: STATUS_WARN, label: '凭据待补全' },
  ready: { color: STATUS_OK, label: '已就绪' },
  failed: { color: STATUS_FAIL, label: '最近测试失败' },
}

function providerStatus(
  api: ApiConfigShape,
  provider: Provider,
  results: Record<string, ProviderSmokeResult>,
): ProviderStatus {
  const editor = ApiConfigEditor.from(api)
  const activeCount = FUNCTION_METAS.filter((m) => editor.providerOf(m.key) === provider).length
  if (activeCount === 0) return 'idle'
  const failed = FUNCTION_METAS.some((m) => {
    const r = results[`${provider}:${m.key}`]
    return r?.status === 'failed' && editor.providerOf(m.key) === provider
  })
  if (failed) return 'failed'
  if (editor.missingSharedOf(provider).length > 0) return 'partial'
  return 'ready'
}

/** 凭据输入：secret 字段默认掩码，用户可显式切换显示。 */
function CredInput({
  label,
  value,
  placeholder,
  onChange,
  secret = false,
}: {
  label: string
  value: string
  placeholder?: string
  onChange: (v: string) => void
  secret?: boolean
}) {
  const [visible, setVisible] = useState(!secret)
  return (
    <div>
      <label className="block mb-1 text-[12px] text-themed-40">{label}</label>
      <div className="relative">
        <input
          type={secret && !visible ? 'password' : 'text'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          className="w-full px-2.5 py-1.5 pr-8 rounded-md border border-themed-08 bg-themed-02 text-[13px] text-themed-90 placeholder-themed font-mono focus:outline-none focus:border-themed-10 transition-colors"
        />
        {secret && (
          <button
            type="button"
            onClick={() => setVisible((v) => !v)}
            title={visible ? '隐藏' : '显示'}
            aria-label={visible ? `隐藏${label}` : `显示${label}`}
            className="absolute right-1 top-1/2 -translate-y-1/2 p-1 text-themed-30 hover:text-themed-70 transition-colors"
          >
            {visible ? <EyeOff size={12} /> : <Eye size={12} />}
          </button>
        )}
      </div>
    </div>
  )
}

function VendorCard({
  provider,
  api,
  primaryColor,
  isExpanded,
  onToggle,
  onTest,
  onUpdateSharedCred,
  onUpdateCred,
  onResetEndpoint,
  testing,
  results,
}: {
  provider: Provider
  api: ApiConfigShape
  primaryColor: string
  isExpanded: boolean
  onToggle: () => void
  onTest: () => void
  onUpdateSharedCred: (provider: Provider, key: CredKey, value: string) => void
  onUpdateCred: (fn: FunctionKey, provider: Provider, key: CredKey, value: string) => void
  onResetEndpoint: (fn: FunctionKey, provider: Provider) => void
  testing: boolean
  results: Record<string, ProviderSmokeResult>
}) {
  const [showAdvanced, setShowAdvanced] = useState(false)
  const profile = providers.get(provider)
  const editor = ApiConfigEditor.from(api)
  const creds = editor.sharedCredsOf(provider)
  const sharedFields = profile.sharedFields()
  const activeFns = FUNCTION_METAS.filter((m) => editor.providerOf(m.key) === provider)
  const status = providerStatus(api, provider, results)
  const ownResults = activeFns.map((m) => results[`${provider}:${m.key}`]).filter((r): r is ProviderSmokeResult => !!r)
  // 折叠态只展示非敏感字段（如 APPID）；密钥已配置时只显示占位，不回显任何前缀或正文。
  const firstFilledField = sharedFields.find((f) => Boolean(creds[f.key]))
  const previewValue = firstFilledField
    ? firstFilledField.kind === 'secret'
      ? '已配置（已隐藏）'
      : (creds[firstFilledField.key] as string)
    : ''

  return (
    <div
      className="rounded-xl border transition-all duration-200"
      style={{
        backgroundColor: 'var(--color-themed-03)',
        borderColor: isExpanded ? `${primaryColor}66` : 'var(--color-themed-06)',
      }}
    >
      {/* 折叠头：状态点 + 名称 + 启用功能 + 凭据预览 */}
      <button
        type="button"
        onClick={onToggle}
        className="w-full px-3 py-2.5 flex items-center gap-2.5 text-left rounded-xl hover:bg-themed-06 transition-colors"
      >
        <span
          className="w-2 h-2 rounded-full flex-shrink-0"
          style={{ backgroundColor: STATUS_META[status].color }}
          title={STATUS_META[status].label}
        />
        <span className="text-[14px] font-medium text-themed flex-shrink-0">{profile.label}</span>
        <span className="flex items-center gap-1 flex-wrap min-w-0">
          {activeFns.map((m) => (
            <span
              key={m.key}
              className="px-1.5 py-0.5 rounded text-[12px] leading-none"
              style={{ backgroundColor: `${primaryColor}1A`, color: primaryColor }}
            >
              {FN_SHORT[m.key]}
            </span>
          ))}
        </span>
        <span className="ml-auto font-mono text-[12px] text-themed-40 truncate max-w-[160px] flex-shrink-0">
          {previewValue || (status === 'idle' ? '未启用' : '未配置')}
        </span>
        <ChevronDown
          size={13}
          className={`flex-shrink-0 text-themed-30 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
        />
      </button>

      {/* 展开：凭据编辑 + 测试 */}
      {isExpanded && (
        <div className="px-3 pb-3 pt-2.5 border-t border-themed-06 space-y-3">
          {sharedFields.length > 0 ? (
            <div className="grid grid-cols-1 gap-2.5">
              {sharedFields.map((f) => (
                <CredInput
                  key={f.key}
                  label={f.label}
                  value={(creds[f.key] as string) || ''}
                  placeholder={f.placeholder}
                  onChange={(v) => onUpdateSharedCred(provider, f.key, v)}
                  secret={f.kind === 'secret'}
                />
              ))}
            </div>
          ) : (
            <div className="text-[12px] text-themed-35">该厂商无需凭据</div>
          )}

          {/* 高级设置：各启用功能的接口地址与功能级参数（如模型型号） */}
          {activeFns.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowAdvanced((v) => !v)}
                className="text-[12px] text-themed-40 hover:text-themed-80 transition-colors"
              >
                {showAdvanced ? '收起高级设置' : `高级设置 · ${activeFns.length} 个功能的接口地址与参数`}
              </button>
              {showAdvanced && (
                <div className="mt-2 space-y-3">
                  {activeFns.map((m) => {
                    const fnCreds = editor.credsOf(m.key, provider)
                    const fnFields = profile.fieldsFor(m.key).filter((f) => !profile.isSharedField(f.key))
                    return (
                      <div key={m.key} className="space-y-2">
                        <div className="text-[11px] uppercase tracking-[0.12em] text-themed-35">{m.label}</div>
                        {fnFields.map((f) => {
                          const fieldValue = fnCreds[f.key]
                          return f.render({
                            value: fieldValue !== undefined ? String(fieldValue) : f.defaultValue || '',
                            onChange: (value: string) => onUpdateCred(m.key, provider, f.key, value),
                            onReset: f.key === 'endpoint' ? () => onResetEndpoint(m.key, provider) : undefined,
                            primaryColor,
                          })
                        })}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            {profile.helpUrl ? (
              <a
                href={profile.helpUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[12px] text-themed-40 hover:text-themed-80 transition-colors"
              >
                <ExternalLink size={10} />
                前往控制台
              </a>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={onTest}
              disabled={testing || activeFns.length === 0}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] rounded-md border transition-colors disabled:opacity-40 hover:opacity-90"
              style={{ borderColor: `${primaryColor}55`, color: primaryColor, backgroundColor: `${primaryColor}0F` }}
            >
              {testing ? <Loader2 size={11} className="animate-spin" /> : <CheckCircle2 size={11} />}
              {testing ? '测试中…' : activeFns.length > 0 ? `测试连通（${activeFns.length} 项）` : '未启用功能'}
            </button>
          </div>

          {ownResults.map((r, i) => (
            <div
              key={i}
              className="rounded-md px-2.5 py-1.5 text-[12px] leading-relaxed break-all"
              style={
                r.status === 'passed'
                  ? { backgroundColor: `${STATUS_OK}14`, color: '#287A49' }
                  : { backgroundColor: `${STATUS_FAIL}14`, color: STATUS_FAIL }
              }
            >
              {r.status === 'passed'
                ? `✓ ${FUNCTION_METAS.find((m) => m.key === r.functionKey)?.label} · ${r.durationMs}ms${r.sampleOutput ? ` · ${r.sampleOutput}` : ''}`
                : `✕ ${FUNCTION_METAS.find((m) => m.key === r.functionKey)?.label} · ${r.message}`}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ApiSettingsPage({
  api,
  primaryColor,
  textApiType,
  onUpdateApiType,
  onSwitchProvider,
  onUpdateCred,
  onResetEndpoint,
  onBulkSwitch,
  onUpdateSharedCred,
}: {
  api: ApiConfigShape
  primaryColor: string
  textApiType: 'general' | 'llm'
  onUpdateApiType: (type: 'general' | 'llm') => void
  onSwitchProvider: (fn: FunctionKey, provider: Provider) => void
  onUpdateCred: (fn: FunctionKey, provider: Provider, key: CredKey, value: string) => void
  onResetEndpoint: (fn: FunctionKey, provider: Provider) => void
  onBulkSwitch: (provider: Provider) => void
  onUpdateSharedCred: (provider: Provider, key: CredKey, value: string) => void
}) {
  const [expandedVendor, setExpandedVendor] = useState<Provider | null>(null)
  const [testing, setTesting] = useState<Record<string, boolean>>({})
  const [results, setResults] = useState<Record<string, ProviderSmokeResult>>({})

  const editor = ApiConfigEditor.from(api)
  const anyTesting = Object.values(testing).some(Boolean)

  const runTests = async (targets: Array<{ provider: Provider; fns: FunctionKey[] }>) => {
    const next = { ...results }
    for (const t of targets) {
      if (t.fns.length === 0) continue
      setTesting((prev) => ({ ...prev, [t.provider]: true }))
      try {
        for (const fn of t.fns) {
          next[`${t.provider}:${fn}`] = await runSingleTest(t.provider, fn, 'Hello', api)
        }
        setResults({ ...next })
      } finally {
        setTesting((prev) => ({ ...prev, [t.provider]: false }))
      }
    }
  }

  const handleTestVendor = (provider: Provider) => {
    if (testing[provider]) return
    const fns = FUNCTION_METAS.filter((m) => editor.providerOf(m.key) === provider).map((m) => m.key)
    runTests([{ provider, fns }])
  }

  const handleTestAll = () => {
    if (anyTesting) return
    runTests(
      providers.all().map((p) => ({
        provider: p.id,
        fns: FUNCTION_METAS.filter((m) => editor.providerOf(m.key) === p.id).map((m) => m.key),
      })),
    )
  }

  const readyCount = providers.all().filter((p) => providerStatus(api, p.id, results) === 'ready').length

  return (
    <div className="space-y-5">
      {/* 接口类型：文本翻译走通用接口还是大模型接口 */}
      <div className="flex items-center justify-between gap-3 bg-themed-03 border border-themed-06 rounded-xl px-3 py-2.5">
        <div className="min-w-0">
          <div className="text-[14px] text-themed-90">文本翻译接口</div>
          <div className="text-[12px] text-themed-40 mt-0.5">
            {textApiType === 'llm' ? '大模型翻译：更贴合上下文，速度较慢' : '通用翻译：速度快、按量计费更低'}
          </div>
        </div>
        <div className="flex bg-themed-06 rounded-lg p-0.5 border border-themed-04 flex-shrink-0">
          {(
            [
              ['general', '通用'],
              ['llm', '大模型'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => onUpdateApiType(value)}
              className="px-3 py-1 text-[13px] rounded-md transition-all"
              style={
                textApiType === value
                  ? {
                      backgroundColor: 'var(--theme-bg-elevated)',
                      color: primaryColor,
                      boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
                    }
                  : { color: 'var(--color-themed-40)' }
              }
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* 厂商凭据：凭据按厂商共享，填一次全功能生效 */}
      <div>
        <div className="flex items-end justify-between gap-2 mb-2.5 px-0.5">
          <div className="min-w-0">
            <div className="text-[14px] font-medium text-themed-90">厂商凭据</div>
            <div className="text-[12px] text-themed-40 mt-0.5">
              同一厂商只需填一次，所有功能共用 · {readyCount} 家就绪
            </div>
          </div>
          <button
            type="button"
            onClick={handleTestAll}
            disabled={anyTesting}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] rounded-md border border-themed-10 text-themed-60 hover:text-themed hover:border-themed-20 transition-colors disabled:opacity-40 flex-shrink-0"
          >
            {anyTesting ? <Loader2 size={11} className="animate-spin" /> : <CheckCircle2 size={11} />}
            一键测试全部
          </button>
        </div>
        <div className="space-y-2">
          {providers.all().map((p) => (
            <VendorCard
              key={p.id}
              provider={p.id}
              api={api}
              primaryColor={primaryColor}
              isExpanded={expandedVendor === p.id}
              onToggle={() => setExpandedVendor(expandedVendor === p.id ? null : p.id)}
              onTest={() => handleTestVendor(p.id)}
              onUpdateSharedCred={onUpdateSharedCred}
              onUpdateCred={onUpdateCred}
              onResetEndpoint={onResetEndpoint}
              testing={!!testing[p.id]}
              results={results}
            />
          ))}
        </div>
      </div>

      {/* 功能分配：每类翻译用哪家厂商 */}
      <div>
        <div className="mb-2.5 px-0.5">
          <div className="text-[14px] font-medium text-themed-90">功能分配</div>
          <div className="text-[12px] text-themed-40 mt-1">为每类翻译选择服务商</div>
        </div>
        <div className="bg-themed-03 border border-themed-06 rounded-xl">
          {FUNCTION_METAS.map((m, idx) => {
            const current = editor.providerOf(m.key)
            const r = results[`${current}:${m.key}`]
            return (
              <div
                key={m.key}
                className={`px-3 py-2.5 flex items-center gap-3 ${idx > 0 ? 'border-t border-themed-04' : ''}`}
              >
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] text-themed-85">{m.label}</div>
                  {/* HarmonyOS Sans 字面比雅黑大，9.5px 会字挨字；10.5px + 行距是下限 */}
                  <div className="text-[12px] leading-snug text-themed-35 mt-1 truncate">{m.hint}</div>
                </div>
                {r && (
                  <span
                    className="text-[12px] font-mono flex-shrink-0"
                    style={{ color: r.status === 'passed' ? STATUS_OK : STATUS_FAIL }}
                    title={r.status === 'passed' ? `通过 · ${r.durationMs}ms` : r.message}
                  >
                    {r.status === 'passed' ? `✓ ${r.durationMs}ms` : '✕ 失败'}
                  </span>
                )}
                <select
                  value={current}
                  onChange={(e) => onSwitchProvider(m.key, e.target.value as Provider)}
                  className="px-2.5 py-1.5 text-[13px] rounded-lg border border-themed-08 bg-themed-04 text-themed-85 focus:outline-none focus:border-themed-10 cursor-pointer flex-shrink-0"
                >
                  {providers.forFunction(m.key).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            )
          })}
        </div>

        {/* 批量切换：只有支持全部功能的厂商才能出现在这里 */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5 px-0.5">
          <span className="text-[12px] text-themed-35">全部设为</span>
          {providers
            .all()
            .filter((p) => FUNCTION_METAS.every((m) => p.supports(m.key)))
            .map((p) => {
              const sameCount = FUNCTION_METAS.filter((m) => editor.providerOf(m.key) === p.id).length
              const allMatch = sameCount === 4
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => onBulkSwitch(p.id)}
                  className="inline-flex items-center gap-1 px-2 py-1 text-[12px] rounded-md border transition-colors hover:border-themed-20"
                  style={
                    allMatch
                      ? { borderColor: `${primaryColor}66`, color: primaryColor, backgroundColor: `${primaryColor}14` }
                      : { borderColor: 'var(--color-themed-08)', color: 'var(--color-themed-50)' }
                  }
                >
                  {p.label}
                  {sameCount > 0 && sameCount < 4 && (
                    <span className="text-[12px]" style={{ color: 'var(--color-themed-35)' }}>
                      {sameCount}/4
                    </span>
                  )}
                  {allMatch && <span>✓</span>}
                </button>
              )
            })}
        </div>
      </div>
    </div>
  )
}

// ============================================================
// 预设主题卡片 - 展示预设的视觉特征，点击应用整套预设
// ============================================================
function PresetCard({
  preset,
  currentTheme,
  onApply,
}: {
  preset: ThemePreset
  currentTheme: Config['theme']
  onApply: () => void
}) {
  // 判断当前 theme 是否等同于预设
  const isActive =
    currentTheme.backgroundStyle === preset.theme.backgroundStyle &&
    currentTheme.backgroundColor.toLowerCase() === preset.theme.backgroundColor.toLowerCase() &&
    currentTheme.textColor.toLowerCase() === preset.theme.textColor.toLowerCase() &&
    currentTheme.primaryColor.toLowerCase() === preset.theme.primaryColor.toLowerCase()

  // 文字相对背景的可读性：决定卡片中文字/图标用浅色还是深色
  const isLight = (hex: string) => {
    const h = hex.replace('#', '')
    const r = parseInt(h.substring(0, 2), 16)
    const g = parseInt(h.substring(2, 4), 16)
    const b = parseInt(h.substring(4, 6), 16)
    return (r * 299 + g * 587 + b * 114) / 1000 > 156
  }
  const textIsDark = !isLight(preset.theme.textColor)
  const textOnBg = textIsDark ? 'rgba(0,0,0,0.75)' : 'rgba(255,255,255,0.95)'

  return (
    <button
      onClick={onApply}
      title={`${preset.name} - ${preset.description}`}
      className={`group relative flex flex-col gap-1.5 p-1.5 rounded-lg transition-all text-left overflow-hidden border ${
        isActive ? 'border-icon shadow-md ring-1 ring-icon/30' : 'border-themed-08 hover:border-themed-20'
      }`}
    >
      {/* 缩略图区域 - 真实预览主题效果 */}
      <div
        className="aspect-[4/3] rounded-md relative overflow-hidden flex flex-col items-center justify-center gap-1 p-2"
        style={{ background: preset.previewGradient }}
      >
        {/* 装饰：模拟翻译窗口的元素 */}
        <div className="text-[11px] font-medium tracking-wider uppercase opacity-80" style={{ color: textOnBg }}>
          Aa
        </div>
        {/* 模拟图标色块（primaryColor） */}
        <div className="flex items-center gap-0.5">
          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: preset.theme.primaryColor }} />
          <span
            className="w-1.5 h-1.5 rounded-full opacity-60"
            style={{ backgroundColor: preset.theme.primaryColor }}
          />
          <span
            className="w-1.5 h-1.5 rounded-full opacity-30"
            style={{ backgroundColor: preset.theme.primaryColor }}
          />
        </div>
        {/* 模拟渐变副色（仅渐变模式显示） */}
        {preset.theme.backgroundStyle === 'gradient' && (
          <div
            className="absolute top-1 right-1 w-3 h-3 rounded-full opacity-40"
            style={{ backgroundColor: preset.theme.accentColor }}
          />
        )}
        {/* 已选中标记 */}
        {isActive && (
          <div className="absolute top-1 left-1 w-3 h-3 rounded-full bg-icon flex items-center justify-center">
            <svg width="6" height="6" viewBox="0 0 12 12" fill="none">
              <path d="M2 6L5 9L10 3" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
        )}
      </div>
      {/* 名称 */}
      <div className="text-[13px] font-medium text-themed-80 text-center leading-none">{preset.name}</div>
    </button>
  )
}
