import { useState, useEffect, useCallback, useRef } from 'react'
import {
  Settings,
  Pin,
  Copy,
  Image,
  History as HistoryIcon,
  RefreshCw,
  ChevronDown,
  X,
  Languages,
  Loader2,
  Columns2,
  Rows2,
} from 'lucide-react'
import SettingsPanel from './components/SettingsPanel'
import ScreenshotSelector from './components/ScreenshotSelector'
import HistoryPanel from './components/HistoryPanel'
// Toast 弹窗已移除：用户反馈"不需要弹窗来提示"。所有 toast.* 调用已清理。
import { OnboardingCard } from './components/OnboardingCard'
import { useConfig } from './hooks/useConfig.tsx'
import {
  translateText,
  detectLanguage,
  detectLanguageLocally,
  isChinese,
  imageTranslate,
  baiduLangToInternal,
  type TranslateOptions,
} from './services/translationService'
import {
  addHistory as addHistoryToStorage,
  getHistory,
  nextHistoryId,
  clearHistory as clearHistoryStorage,
} from './utils/historyStorage'
import { hexToRgb } from './utils/color'
import { toDisplayableImage } from './utils/image'
import { RequestGate } from './utils/requestGate'
import { buildElevatedBackground, buildThemeBackground } from './utils/theme'
import { classifyError, formatFriendlyError } from './services/errors'

function applyThemeVars(
  textColor: string,
  primaryColor: string,
  accentColor: string,
  fontSize: number,
  backgroundColor: string,
) {
  const [tr, tg, tb] = hexToRgb(textColor)
  const [pr, pg, pb] = hexToRgb(primaryColor)
  const root = document.documentElement
  root.style.setProperty('--theme-text', textColor)
  root.style.setProperty('--theme-text-rgb', `${tr}, ${tg}, ${tb}`)
  // 主题背景色（不透明纯色底，弹窗/卡片用）
  root.style.setProperty('--theme-bg', backgroundColor)
  root.style.setProperty('--theme-primary', primaryColor)
  root.style.setProperty('--theme-primary-rgb', `${pr}, ${pg}, ${pb}`)
  root.style.setProperty('--theme-accent', accentColor)
  root.style.setProperty('--theme-font-size', `${fontSize}px`)
  // 下拉框/弹窗的 elevated 背景（跟随主题）
  root.style.setProperty('--theme-bg-elevated', buildElevatedBackground(backgroundColor))
  // 边框色调：文字色透明叠加
  root.style.setProperty('--theme-border-color', `rgba(${tr}, ${tg}, ${tb}, 0.12)`)
  // 软背景叠加：用于 hover/active
  root.style.setProperty('--theme-overlay-hover', `rgba(${tr}, ${tg}, ${tb}, 0.08)`)
  root.style.setProperty('--theme-overlay-active', `rgba(${tr}, ${tg}, ${tb}, 0.14)`)
}

const LANGUAGES = [
  { code: 'auto', name: '检测', flag: '✦' },
  { code: 'zh', name: '中文', flag: '中' },
  { code: 'en', name: '英语', flag: 'EN' },
  { code: 'ja', name: '日语', flag: '日' },
  { code: 'ko', name: '韩语', flag: '한' },
  { code: 'fr', name: '法语', flag: 'FR' },
  { code: 'de', name: '德语', flag: 'DE' },
  { code: 'es', name: '西班牙语', flag: 'ES' },
  { code: 'ru', name: '俄语', flag: 'RU' },
  { code: 'pt', name: '葡萄牙语', flag: 'PT' },
  { code: 'it', name: '意大利语', flag: 'IT' },
  { code: 'ar', name: '阿拉伯语', flag: 'عر' },
  { code: 'th', name: '泰语', flag: 'TH' },
  { code: 'vi', name: '越南语', flag: 'VI' },
]

interface HistoryItem {
  id: string
  type?: 'text' | 'image'
  sourceText: string
  translatedText: string
  sourceLang: string
  targetLang: string
  timestamp: number
  isWord: boolean
  phonetic?: string
  sourceImage?: string
  translatedImage?: string
  imageOriginalText?: string
  imageTranslatedText?: string
}

interface TranslateOverrides {
  sourceLang?: string
  targetLang?: string
  isAutoSource?: boolean
  userSelectedSource?: boolean
  userSelectedTarget?: boolean
}

function App() {
  return <Router />
}

function Router() {
  const { loading } = useConfig()
  if (loading) {
    return <div className="w-full h-screen bg-transparent" />
  }

  // 截图选择窗口（hash 路由）— 直接渲染 ScreenshotSelector
  if (typeof window !== 'undefined' && window.location.hash === '#/screenshot') {
    return <ScreenshotWindow />
  }

  return <MainWindow />
}

// 截图选择窗口（独立窗口运行）
function ScreenshotWindow() {
  const { config, updateConfig, loading } = useConfig()

  if (loading) {
    return <div className="w-full h-screen bg-transparent" />
  }

  return <ScreenshotSelector config={config} updateConfig={updateConfig} />
}

function MainWindow() {
  const { config, updateConfig } = useConfig()
  const [inputText, setInputText] = useState('')
  const [outputText, setOutputText] = useState('')
  const [sourceLang, setSourceLang] = useState('auto')
  const [targetLang, setTargetLang] = useState('zh')
  const [detectedLang, setDetectedLang] = useState<string | null>(null)
  const [isTranslating, setIsTranslating] = useState(false)
  const [showSourceLangList, setShowSourceLangList] = useState(false)
  const [showTargetLangList, setShowTargetLangList] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  const [isAlwaysOnTop, setIsAlwaysOnTop] = useState(false)
  const [isAutoSource, setIsAutoSource] = useState(true)
  const [userSelectedSource, setUserSelectedSource] = useState(false)
  const [userSelectedTarget, setUserSelectedTarget] = useState(false)
  const [phonetic, setPhonetic] = useState('')
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [isAnimating, setIsAnimating] = useState(false)
  const [copied, setCopied] = useState(false)
  const [inputFocused, setInputFocused] = useState(false)
  const [recordingKey, setRecordingKey] = useState<string | null>(null)
  const [isHotkeyDisabled, setIsHotkeyDisabled] = useState(false)

  // 图片粘贴/拖拽翻译结果（叠加译文后的图片 base64）
  const [pastedImage, setPastedImage] = useState<string | null>(null) // 原始粘贴图预览
  const [translatedImage, setTranslatedImage] = useState<string | null>(null) // 译文贴合图
  const [imageOriginalText, setImageOriginalText] = useState('') // 识别出的原文
  const [imageTranslatedText, setImageTranslatedText] = useState('') // 识别出的译文
  const [isImageTranslating, setIsImageTranslating] = useState(false)
  const [imageResultView, setImageResultView] = useState<'image' | 'text'>('image')
  const [lightboxImage, setLightboxImage] = useState<string | null>(null)
  const [imageContextMenu, setImageContextMenu] = useState<{ x: number; y: number; src: string } | null>(null)

  // 拖拽态：拖入文本框时高亮
  const [isDragOver, setIsDragOver] = useState(false)
  // 新结果"高亮闪烁"用的 key：每次翻译成功 +1，触发 resultFlash 动画
  // （之前用此 key 强制 div 重挂载触发 slideUp，会让译文区闪一下，已改为平滑替换 + 背景高亮淡出）
  const [resultKey, setResultKey] = useState(0)
  // 错误态：晃动
  const [errorShake, setErrorShake] = useState(false)

  const sourceLangRef = useRef<HTMLDivElement>(null)
  const targetLangRef = useRef<HTMLDivElement>(null)
  const imageContextMenuRef = useRef<HTMLDivElement>(null)
  const mainContentRef = useRef<HTMLDivElement>(null)
  const outputRef = useRef<HTMLDivElement>(null)
  const outputTextRef = useRef<HTMLDivElement | null>(null)
  // 图片翻译模式下的"译文"块（与 outputTextRef 互斥；用 callback ref 同时绑定两个槽位）
  const setOutputTextRef = useCallback((el: HTMLDivElement | null) => {
    outputTextRef.current = el
  }, [])
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // 当前活跃面板：input（原文输入框）| output（译文区）| null
  // 用于 Alt+A 全选当前框、避免依赖 DOM 焦点状态
  const [activePane, setActivePane] = useState<'input' | 'output' | null>(null)
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null)
  const performTranslateRef = useRef<(text: string, overrides?: TranslateOverrides) => void>(() => {})
  const clearInputRef = useRef<() => void>(() => {})
  const theme = config.theme

  const pickSuggestedTarget = useCallback((langCode: string): string => {
    // 产品规则（2026-09-15 二次确认）：自动检测出非中文 → 一律翻中文，
    // 检测出中文 → 英文。不再保留"用户手动选过目标"的豁免。
    return langCode === 'zh' ? 'en' : 'zh'
  }, [])

  const getPreferredTarget = useCallback((langCode: string): string => {
    if (langCode === 'zh') return 'en'
    if (langCode === 'en') return 'zh'
    return 'zh'
  }, [])

  // Load config and history
  useEffect(() => {
    if (config) {
      setSourceLang(config.sourceLang || 'auto')
      setTargetLang(config.targetLang || 'zh')
      setIsAutoSource(config.sourceLang === 'auto' || !config.sourceLang)
    }
    setHistory(getHistory())
  }, [config])

  // 主题色变化 -> 写入 :root CSS 变量（所有组件实时响应）
  useEffect(() => {
    applyThemeVars(theme.textColor, theme.primaryColor, theme.accentColor, theme.fontSize, theme.backgroundColor)
  }, [theme.textColor, theme.primaryColor, theme.accentColor, theme.fontSize, theme.backgroundColor])

  // Sync config when language changes
  // 用 ref 记录上次同步的语言，避免初次加载时和 ScreenshotSelector 写 config 时触发多余的 saveConfig
  const lastSyncedLangsRef = useRef<{ sourceLang: string; targetLang: string } | null>(null)
  useEffect(() => {
    if (!config) return
    // loadFromHistory 已显式写过一次 config，跳过本轮
    if (skipNextConfigSyncRef.current) {
      skipNextConfigSyncRef.current = false
      lastSyncedLangsRef.current = { sourceLang, targetLang }
      return
    }
    if (config.sourceLang === sourceLang && config.targetLang === targetLang) {
      lastSyncedLangsRef.current = { sourceLang, targetLang }
      return
    }
    if (
      lastSyncedLangsRef.current &&
      lastSyncedLangsRef.current.sourceLang === sourceLang &&
      lastSyncedLangsRef.current.targetLang === targetLang
    )
      return
    lastSyncedLangsRef.current = { sourceLang, targetLang }
    updateConfig({ ...config, sourceLang, targetLang })
  }, [sourceLang, targetLang, config, updateConfig])

  // Click outside handler
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (sourceLangRef.current && !sourceLangRef.current.contains(event.target as Node)) {
        setShowSourceLangList(false)
      }
      if (targetLangRef.current && !targetLangRef.current.contains(event.target as Node)) {
        setShowTargetLangList(false)
      }
      if (imageContextMenuRef.current && !imageContextMenuRef.current.contains(event.target as Node)) {
        setImageContextMenu(null)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // 键盘快捷键
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // 在设置/历史/截图面板时不响应（避免误触）
      if (showSettings || showHistory) return
      // 在录制快捷键时不响应
      if (recordingKey) return

      // Esc：清空输入
      if (e.key === 'Escape') {
        if (inputText) {
          clearInputRef.current()
          e.preventDefault()
        }
        return
      }

      // Ctrl+A：全选当前框（输入框 → 全选原文；译文区 → 全选译文）
      // 用 Ctrl+A 替代 Alt+A，符合用户习惯；preventDefault 阻止浏览器默认的"全选页面所有文字"
      if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        if (activePane === 'input') {
          textareaRef.current?.select()
        } else if (activePane === 'output' && outputTextRef.current) {
          // 选 outputTextRef 内的所有文字（不含旁边的字符统计/标签等）
          const range = document.createRange()
          range.selectNodeContents(outputTextRef.current)
          const sel = window.getSelection()
          sel?.removeAllRanges()
          sel?.addRange(range)
        }
        return
      }

      if (pastedImage && document.activeElement !== textareaRef.current && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (e.key.length === 1 || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          handleClearPastedImage()
          const ta = textareaRef.current
          if (!ta) return
          ta.focus()
          // 退格/删除：仅清图片，不做删字符（避免与 setInputText 状态打架）
          if (e.key === 'Backspace' || e.key === 'Delete') return
          const text = e.key === 'Enter' ? '\n' : e.key
          // 在光标处插入（不再 setInputText 整体覆盖，保留任何已存在的字符）
          const start = ta.selectionStart ?? 0
          const end = ta.selectionEnd ?? 0
          const newValue = ta.value.slice(0, start) + text + ta.value.slice(end)
          setInputText(newValue)
          requestAnimationFrame(() => {
            ta.setSelectionRange(start + text.length, start + text.length)
          })
          // 字符 / 回车：触发翻译；空格：只清图片，保留原 outputText（避免译文被"空格键"误擦）
          if (e.key !== ' ') {
            setTimeout(() => performTranslateRef.current(newValue), 0)
          }
          return
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [inputText, showSettings, showHistory, recordingKey, pastedImage, activePane])

  const handleGlobalPasteRef = useRef<(e: ClipboardEvent) => void>(() => {})
  const settingsHistoryRef = useRef({ showSettings, showHistory })
  settingsHistoryRef.current = { showSettings, showHistory }

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => handleGlobalPasteRef.current(e)
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  // 文本与图片翻译共用同一把请求闸门：任何新请求都必须使旧结果失效。
  const translateGateRef = useRef(new RequestGate())

  const performTranslate = async (text: string, overrides: TranslateOverrides = {}) => {
    if (!text.trim()) return

    const seq = translateGateRef.current.begin()
    setIsTranslating(true)
    setIsAnimating(true)

    try {
      const obviousSource = detectLanguageLocally(text)
      let detectedSource = overrides.sourceLang ?? sourceLang
      let actualSourceLang = overrides.sourceLang ?? sourceLang
      let actualTargetLang = overrides.targetLang ?? targetLang
      let currentIsAutoSource = overrides.isAutoSource ?? isAutoSource
      const currentUserSelectedSource = overrides.userSelectedSource ?? userSelectedSource
      let currentUserSelectedTarget = overrides.userSelectedTarget ?? userSelectedTarget

      // 仅当用户**未显式**选定源语种时，才在"源=具体语种"和"本地检测不一致"时回退到 auto
      // 用户明确选了德语/英语等具体语种时，尊重用户选择 —— 不调自动检测，不偷偷改回 auto
      if (actualSourceLang !== 'auto' && actualSourceLang !== obviousSource && !currentUserSelectedSource) {
        actualSourceLang = 'auto'
        setSourceLang('auto')
        setIsAutoSource(true)
        setUserSelectedSource(false)
        currentIsAutoSource = true
      }

      detectedSource =
        actualSourceLang === 'auto' || currentIsAutoSource ? await detectLanguage(text, config.api) : actualSourceLang

      // 检测期间用户可能已发起新的翻译/粘贴了新图片：过期请求直接放弃
      if (!translateGateRef.current.isCurrent(seq)) return

      setDetectedLang(detectedSource)

      // 产品规则（2026-09-15 二次确认）：源=自动检测时，目标一律由检测语种决定——
      // 检测出非中文 → 强制中文；检测出中文 → 英文。用户手动选的目标语种
      // 仅在源语种为具体语言时生效（此时不做检测、不覆盖）。
      if (actualSourceLang === 'auto' || currentIsAutoSource) {
        actualTargetLang = pickSuggestedTarget(detectedSource)
        if (actualTargetLang !== targetLang) setTargetLang(actualTargetLang)
        // 目标被规则接管，"用户选过目标"标记同步重置，避免状态漂移
        currentUserSelectedTarget = false
        setUserSelectedTarget(false)
      } else if (actualTargetLang === detectedSource || actualTargetLang === 'auto') {
        // 源=具体语种：仅处理自翻/auto 的非法组合
        actualTargetLang = getPreferredTarget(detectedSource)
        setTargetLang(actualTargetLang)
        currentUserSelectedTarget = false
        setUserSelectedTarget(false)
      }

      // 流式：首字一到就把转圈撤掉，让译文直接往框里流。
      // 非流式厂商（百度）不会触发 onDelta，行为保持原样。
      const streamOptions: TranslateOptions = {
        onDelta: (partial) => {
          if (!translateGateRef.current.isCurrent(seq)) return
          setIsTranslating(false)
          setOutputText(partial)
        },
      }

      let result = await translateText(text, detectedSource, actualTargetLang, config.api, undefined, streamOptions)
      // 任一 await 之后都必须先确认自己仍是最新请求，再提交任何状态。
      if (!translateGateRef.current.isCurrent(seq)) return
      // 翻译 API 在 auto 模式下会返回实际检测到的语种，更新 UI 显示
      if (result.detectedSource && detectedSource === 'auto') {
        detectedSource = result.detectedSource
        setDetectedLang(result.detectedSource)
      }
      // 本地脚本检测无法可靠区分拉丁语系，不能据此判断翻译失败。
      // 只在译文与原文完全相同时认为可能自翻；结果文本永远不附加诊断提示。
      const isUntranslated = result.translatedText.trim() === text.trim()

      if (isUntranslated) {
        if (!currentUserSelectedTarget) {
          // 用户没显式选目标 → 切换到建议目标重试
          const fallbackTarget = pickSuggestedTarget(detectedSource)
          if (fallbackTarget !== actualTargetLang) {
            actualTargetLang = fallbackTarget
            setTargetLang(actualTargetLang)
            // 重试时把加载态摆回去：上一轮可能已经在流式过程中被关掉了
            setIsTranslating(true)
            result = await translateText(text, detectedSource, actualTargetLang, config.api, undefined, streamOptions)
            if (!translateGateRef.current.isCurrent(seq)) return
          }
        }
      }

      // 同步更新译文（不再 setTimeout 延迟 / 不再 setResultKey 重挂载，避免译文区闪烁）
      setOutputText(result.translatedText)
      setIsAnimating(false)
      // 触发新结果高亮闪烁（用 resultKey 作 React key，每次翻译 +1 会让 flash 覆盖层重挂载、重放动画）
      setResultKey((k) => k + 1)

      const isWord = text.trim().split(/\s+/).length === 1 && !isChinese(text)
      setPhonetic(isWord && result.phonetic ? result.phonetic : '')

      const newItem: HistoryItem = {
        id: nextHistoryId(),
        type: 'text',
        sourceText: text,
        translatedText: result.translatedText,
        sourceLang: detectedSource,
        targetLang: actualTargetLang,
        timestamp: Date.now(),
        isWord,
        phonetic: result.phonetic,
      }
      // addHistory 返回实际落盘的列表（含超配额降级后的形态），
      // 避免紧跟着再 getHistory() 把全量 JSON 重复 parse 一遍
      setHistory(addHistoryToStorage(newItem))
    } catch (error: unknown) {
      // 过期请求的错误不覆盖新请求的结果/状态
      if (!translateGateRef.current.isCurrent(seq)) return
      console.error('Translation failed:', error)
      // 不再把 error.message 原样甩给用户（里面混着 stack、URL 和请求参数）。
      // 分类后只展示"出了什么问题 + 该做什么"。
      const friendly = classifyError(error)
      setOutputText(formatFriendlyError(friendly))
      setIsAnimating(false)
      // 错误晃动
      setErrorShake(true)
      setTimeout(() => setErrorShake(false), 400)
    }
    if (translateGateRef.current.isCurrent(seq)) setIsTranslating(false)
  }
  performTranslateRef.current = performTranslate

  // 跟踪最新 isAutoSource / userSelectedSource / userSelectedTarget，
  // 避免 debouncedTranslate 400ms 后用过期值调用 performTranslate
  const userChoiceRef = useRef({ isAutoSource, userSelectedSource, userSelectedTarget })
  userChoiceRef.current = { isAutoSource, userSelectedSource, userSelectedTarget }

  const cancelPendingTranslation = useCallback(() => {
    translateGateRef.current.invalidate()
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    setIsTranslating(false)
    setIsAnimating(false)
  }, [])

  const debouncedTranslate = useCallback(
    (text: string) => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current)
      }

      if (!text.trim()) {
        cancelPendingTranslation()
        setOutputText('')
        setPhonetic('')
        return
      }

      debounceTimerRef.current = setTimeout(async () => {
        const u = userChoiceRef.current
        await performTranslateRef.current(text, {
          isAutoSource: u.isAutoSource,
          userSelectedSource: u.userSelectedSource,
          userSelectedTarget: u.userSelectedTarget,
        })
      }, 400)
    },
    [cancelPendingTranslation],
  )

  // 切语言 / 切换自动检测时立即取消在飞的 debounce，避免用旧语言/旧标志发请求
  useEffect(() => {
    translateGateRef.current.invalidate()
    setIsTranslating(false)
    setIsAnimating(false)
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [sourceLang, targetLang, isAutoSource, userSelectedSource, userSelectedTarget])

  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const value = e.target.value
    // 百度通用翻译 API 单次请求上限约 6000 字符（含标点）
    // 这里直接截断，防止请求体过大被拒
    const truncated = value.length > 6000 ? value.slice(0, 6000) : value
    cancelPendingTranslation()
    setInputText(truncated)
    // 一旦用户输入文字，自动清除已粘贴的图片（切回文本翻译）
    if (truncated.length > 0 && pastedImage) {
      handleClearPastedImage()
    }
    debouncedTranslate(truncated)
  }

  // 读取 File -> base64 dataURL
  const fileToBase64 = (file: File | Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = reject
      reader.readAsDataURL(file)
    })
  }

  // 处理图片粘贴 / 拖拽
  const handleImageFile = async (file: File | Blob) => {
    if (!file.type.startsWith('image/')) {
      setOutputText('⚠ 不支持的文件类型，仅支持图片')
      return
    }
    // 图片翻译一开始就接管请求令牌和防抖定时器，旧文本/旧图片结果立即失效。
    const seq = translateGateRef.current.begin()
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    setIsTranslating(false)
    setIsAnimating(false)
    setIsImageTranslating(true)
    try {
      const dataUrl = await fileToBase64(file)
      if (!translateGateRef.current.isCurrent(seq)) return
      setInputText('')
      setPhonetic('')
      setPastedImage(dataUrl)
      setTranslatedImage(null)
      setImageOriginalText('')
      setImageTranslatedText('')
      setImageResultView('image')
      setOutputText('')

      // 图片翻译：按当前功能区配置的厂商调用。
      // v5 认证凭据在 api.providers 共享层；imgFn[imgProvider] 是 v4 遗留字段，v5 下恒为空。
      const imgFn = config.api.image
      const imgProvider = imgFn.current
      const imgCreds = (config.api.providers?.[imgProvider] || {}) as Record<string, string | undefined>
      if (imgProvider === 'baidu' && (!imgCreds.appId || !imgCreds.key)) {
        setOutputText('⚠ 图片翻译需要在 设置 → API 中配置 百度翻译 APPID 和 密钥')
        return
      }

      // 图片翻译同样遵循"自动检测强制翻中文"的产品规则：
      // 源=auto 时目标一律为中文（检测出中文由百度侧同语种不翻的降级逻辑兜底）；
      // 用户手动选目标仅在源=具体语种时生效。
      const effectiveTarget = isAutoSource || sourceLang === 'auto' ? 'zh' : targetLang
      const result = await imageTranslate(dataUrl, sourceLang, effectiveTarget, config.api)
      // 翻译期间用户可能已开始新的文本翻译或粘贴了新图片：过期结果丢弃
      if (!translateGateRef.current.isCurrent(seq)) return

      // pasteImg 格式归一：百度返回纯 base64，统一交给 toDisplayableImage 拼前缀，
      // 避免二次拼接产生嵌套废 URL
      const displayImg = toDisplayableImage(result.pasteImg)
      setTranslatedImage(displayImg || null)
      setImageOriginalText(result.originalText)
      setImageTranslatedText(result.translatedText)
      setOutputText(result.translatedText || '')
      setImageResultView(displayImg ? 'image' : 'text')
      setHistory(
        addHistoryToStorage({
          id: nextHistoryId(),
          type: 'image',
          sourceText: result.originalText || '',
          translatedText: result.translatedText || '',
          sourceLang: baiduLangToInternal(result.from || sourceLang),
          targetLang: baiduLangToInternal(result.to || effectiveTarget),
          timestamp: Date.now(),
          isWord: false,
          sourceImage: dataUrl,
          translatedImage: displayImg || undefined,
          imageOriginalText: result.originalText,
          imageTranslatedText: result.translatedText,
        }),
      )
      if (!displayImg) {
        setOutputText(result.translatedText || '（图片翻译未返回贴合图）')
      }
    } catch (err: unknown) {
      if (!translateGateRef.current.isCurrent(seq)) return
      console.error('Image translation failed:', err)
      const friendly = classifyError(err)
      setOutputText(formatFriendlyError(friendly))
      setErrorShake(true)
      setTimeout(() => setErrorShake(false), 400)
    } finally {
      if (translateGateRef.current.isCurrent(seq)) setIsImageTranslating(false)
    }
  }

  // 唯一图片粘贴入口。每次渲染都更新 ref，避免读到旧的语言/配置闭包；
  // 文本框不再单独绑定 onPaste，防止同一次粘贴触发两次图片翻译。
  handleGlobalPasteRef.current = (e: ClipboardEvent) => {
    const { showSettings, showHistory } = settingsHistoryRef.current
    if (showSettings || showHistory || !config.pasteImageEnabled) return
    const files = e.clipboardData?.files
    if (files && files.length > 0 && files[0].type.startsWith('image/')) {
      e.preventDefault()
      void handleImageFile(files[0])
    }
  }

  // 拖拽到文本框
  const handleDrop = (e: React.DragEvent<HTMLElement>) => {
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0]
      if (file.type.startsWith('image/')) {
        e.preventDefault()
        handleImageFile(file)
      }
    }
  }

  const handleClearPastedImage = () => {
    translateGateRef.current.invalidate()
    setPastedImage(null)
    setTranslatedImage(null)
    setImageOriginalText('')
    setImageTranslatedText('')
    setImageResultView('image')
    setOutputText('')
    setPhonetic('')
    // 修复 P1-2：清图片时同步重置翻译中状态，避免在飞请求完成时 overlay 仍转圈
    setIsImageTranslating(false)
  }

  const handleSwap = () => {
    cancelPendingTranslation()
    const resolvedSource = sourceLang === 'auto' ? detectedLang || 'auto' : sourceLang
    const newSource = targetLang === 'auto' ? 'auto' : targetLang
    // 修复 P2-8：auto 状态下若尚未检测出源语种，仍回退到 zh（旧行为），但保留 targetLang（如果它也是具体语种）
    const newTarget = resolvedSource === 'auto' ? (targetLang !== 'auto' ? targetLang : 'zh') : resolvedSource
    // 用局部变量记录 swap 后的"新"状态，避免 setState 异步导致 performTranslate 仍用旧值
    const swappedInput = outputText
    setSourceLang(newSource)
    setTargetLang(newTarget)
    setInputText(swappedInput)
    setOutputText(inputText) // 立即把旧输入显示为"上一次的译文"（视觉占位）
    setUserSelectedSource(true)
    setUserSelectedTarget(true)
    setDetectedLang(null)
    setPhonetic('')
    setIsAutoSource(newSource === 'auto')
    if (swappedInput.trim()) {
      // 关键修复：把 swap 后的新源/新目标作为 overrides 传入，
      // 避免 performTranslate 闭包里的 sourceLang/targetLang 还是 swap 前的值
      // （即使用 swap 后的 swappedInput 翻译到 swap 后的 newTarget）
      performTranslate(swappedInput, {
        sourceLang: newSource,
        targetLang: newTarget,
        isAutoSource: newSource === 'auto',
        userSelectedSource: true,
        userSelectedTarget: true,
      })
    }
  }

  const handleToggleTop = async () => {
    const newState = await window.electron.toggleAlwaysOnTop()
    setIsAlwaysOnTop(newState)
  }

  const handleSourceLangSelect = (langCode: string) => {
    cancelPendingTranslation()
    // 互斥：如果选中的源语言 == 当前目标语言，自动切换目标语言
    let nextTarget = targetLang
    let nextUserSelectedTarget = userSelectedTarget
    if (langCode !== 'auto' && targetLang === langCode) {
      nextTarget = getPreferredTarget(langCode)
      setTargetLang(nextTarget)
      setUserSelectedTarget(true)
      nextUserSelectedTarget = true
    }
    // 切到"自动检测"：按产品规则目标一律改回中文（检测出中文时会自动落英文）。
    // 注意此处不算"用户选择目标"。
    if (langCode === 'auto' && targetLang !== 'zh') {
      nextTarget = 'zh'
      setTargetLang('zh')
    }
    setSourceLang(langCode)
    setShowSourceLangList(false)
    setUserSelectedSource(langCode !== 'auto')
    if (langCode === 'auto') {
      setIsAutoSource(true)
    } else {
      setIsAutoSource(false)
    }
    if (inputText.trim()) {
      setTimeout(
        () =>
          performTranslate(inputText, {
            sourceLang: langCode,
            targetLang: nextTarget,
            isAutoSource: langCode === 'auto',
            userSelectedSource: langCode !== 'auto',
            userSelectedTarget: nextUserSelectedTarget,
          }),
        0,
      )
    }
  }

  const handleTargetLangSelect = (langCode: string) => {
    cancelPendingTranslation()
    let nextSourceLang = sourceLang
    let nextIsAutoSource = isAutoSource
    let nextUserSelectedSource = userSelectedSource

    // 目标语言优先：若与手动源语言冲突，则把源语言切回自动检测
    if (sourceLang !== 'auto' && sourceLang === langCode) {
      setSourceLang('auto')
      setIsAutoSource(true)
      setUserSelectedSource(false)
      nextSourceLang = 'auto'
      nextIsAutoSource = true
      nextUserSelectedSource = false
    }
    setTargetLang(langCode)
    setShowTargetLangList(false)
    setUserSelectedTarget(true)
    if (inputText.trim()) {
      setTimeout(
        () =>
          performTranslate(inputText, {
            sourceLang: nextSourceLang,
            targetLang: langCode,
            isAutoSource: nextIsAutoSource,
            userSelectedSource: nextUserSelectedSource,
            userSelectedTarget: true,
          }),
        0,
      )
    }
  }

  const handleCopy = async () => {
    if (!outputText) {
      return
    }
    try {
      await navigator.clipboard.writeText(outputText)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // 静默失败：用户已明确表示不需要弹窗提示
    }
  }

  const handleCopyImage = async (src: string) => {
    try {
      await window.electron.copyImageFromDataUrl(src)
    } catch (error) {
      console.error('Copy image failed:', error)
    }
    setImageContextMenu(null)
  }

  const handleSaveImage = async (src: string) => {
    try {
      await window.electron.saveImageFromDataUrl(src)
    } catch (error) {
      console.error('Save image failed:', error)
    }
    setImageContextMenu(null)
  }

  const handleClearInput = () => {
    cancelPendingTranslation()
    setInputText('')
    setOutputText('')
    setPhonetic('')
    handleClearPastedImage()
  }
  clearInputRef.current = handleClearInput

  // ref 标记"刚从历史加载"，跳过下一次 useEffect 自动同步 config
  const skipNextConfigSyncRef = useRef(false)

  const loadFromHistory = (item: HistoryItem) => {
    cancelPendingTranslation()
    const normalizedSourceLang = baiduLangToInternal(item.sourceLang)
    const normalizedTargetLang = baiduLangToInternal(item.targetLang)

    if (item.type === 'image') {
      setInputText('')
      setPastedImage(item.sourceImage || null)
      setTranslatedImage(item.translatedImage || null)
      setImageOriginalText(item.imageOriginalText || item.sourceText || '')
      setImageTranslatedText(item.imageTranslatedText || item.translatedText || '')
      setImageResultView(item.translatedImage ? 'image' : 'text')
      setPhonetic('')
      setOutputText(item.imageTranslatedText || item.translatedText || '')
    } else {
      handleClearPastedImage()
      setInputText(item.sourceText)
      setOutputText(item.translatedText)
      setPhonetic(item.phonetic || '')
    }
    setSourceLang(normalizedSourceLang)
    setTargetLang(normalizedTargetLang)
    setIsAutoSource(normalizedSourceLang === 'auto')
    setShowHistory(false)
    // 修复 P1-11：显式写一次 config（避免 useEffect 重复触发）
    skipNextConfigSyncRef.current = true
    updateConfig({ ...config, sourceLang: normalizedSourceLang, targetLang: normalizedTargetLang })
  }

  const clearAllHistory = () => {
    clearHistoryStorage()
    setHistory([])
  }

  const getLangInfo = (code: string) => {
    return LANGUAGES.find((l) => l.code === code) || LANGUAGES[0]
  }

  const sourceInfo = getLangInfo(sourceLang)
  const targetInfo = getLangInfo(targetLang)
  const detectedInfo = detectedLang ? getLangInfo(detectedLang) : null
  // 修复图2：auto 模式下，源语种按钮显示"检测 · 实际语种"
  const sourceLabel =
    sourceLang === 'auto' && detectedInfo
      ? { flag: sourceInfo.flag, name: sourceInfo.name, subName: detectedInfo.name }
      : { ...sourceInfo, subName: null }

  // 派生样式变量 - 颜色设置即时生效
  // 分屏方向：horizontal=左右分屏（默认），vertical=上下分屏（持久化在 config.layoutMode）
  const layoutMode = config.layoutMode === 'horizontal' ? 'horizontal' : 'vertical'
  const isHorizontalLayout = layoutMode === 'horizontal'

  const handleToggleLayout = () => {
    updateConfig({ ...config, layoutMode: layoutMode === 'vertical' ? 'horizontal' : 'vertical' })
  }

  const themeStyle: React.CSSProperties = {
    borderRadius: 12,
    color: theme.textColor,
    // 不透明度作用于背景 alpha（窗口本身已 transparent），文字保持清晰不跟着变淡。
    background: buildThemeBackground(theme.backgroundStyle, theme.backgroundColor, theme.accentColor, theme.opacity),
    borderColor: 'transparent',
    boxShadow: '0 8px 24px -8px rgba(0,0,0,0.35), 0 0 0 1px rgba(255,255,255,0.04)',
    // 界面基准字号固定；阅读区（输入框/译文）单独读取 --theme-font-size。
    fontSize: 14,
  }

  return (
    <div className="w-full h-screen flex flex-col text-themed" style={themeStyle}>
      {/* Brand gradient top bar */}
      <div className="brand-top-bar" />

      {/* Title bar */}
      <div className="drag-region flex items-center justify-between px-4 h-9 border-b border-themed-06 flex-shrink-0">
        <div className="flex items-center gap-2 no-drag">
          <Languages size={13} className="text-icon opacity-40" />
          <span className="text-[12px] font-medium text-themed-40 tracking-wide uppercase">Translator</span>
        </div>
        <div className="flex items-center gap-0.5 no-drag">
          <button
            onClick={handleToggleLayout}
            className="w-8 h-8 flex items-center justify-center rounded transition-colors text-themed-40 hover:text-themed-80 hover:bg-themed-06"
            style={
              isHorizontalLayout ? { color: theme.primaryColor, backgroundColor: `${theme.primaryColor}1A` } : undefined
            }
            title={isHorizontalLayout ? '切换为上下分屏' : '切换为左右分屏'}
          >
            {isHorizontalLayout ? <Rows2 size={15} /> : <Columns2 size={15} />}
          </button>
          <button
            onClick={handleToggleTop}
            className="w-8 h-8 flex items-center justify-center rounded transition-colors text-themed-40 hover:text-themed-80 hover:bg-themed-06"
            style={
              isAlwaysOnTop ? { color: theme.primaryColor, backgroundColor: `${theme.primaryColor}1A` } : undefined
            }
            title={isAlwaysOnTop ? '取消置顶' : '置顶窗口'}
          >
            <Pin size={15} className={isAlwaysOnTop ? 'fill-current' : ''} />
          </button>
          <button
            onClick={() => {
              setShowSettings(false)
              setShowHistory((prev) => !prev)
            }}
            className="w-8 h-8 flex items-center justify-center rounded transition-colors text-themed-40 hover:text-themed-80 hover:bg-themed-06"
            style={showHistory ? { color: theme.primaryColor, backgroundColor: `${theme.primaryColor}1A` } : undefined}
            title="历史记录"
          >
            <HistoryIcon size={15} />
          </button>
          <button
            onClick={() => {
              setShowHistory(false)
              setShowSettings((prev) => !prev)
            }}
            className="w-8 h-8 flex items-center justify-center rounded transition-colors text-themed-40 hover:text-themed-80 hover:bg-themed-06"
            style={showSettings ? { color: theme.primaryColor, backgroundColor: `${theme.primaryColor}1A` } : undefined}
            title="设置"
          >
            <Settings size={15} />
          </button>
        </div>
      </div>

      {showSettings ? (
        <div ref={mainContentRef} className="flex-1 min-h-0 overflow-y-auto settings-wrapper animate-fadeIn">
          <SettingsPanel
            config={config}
            onClose={() => setShowSettings(false)}
            onConfigChange={(newConfig) => {
              updateConfig(newConfig)
            }}
            recordingKey={recordingKey}
            setRecordingKey={setRecordingKey}
            isHotkeyDisabled={isHotkeyDisabled}
            setIsHotkeyDisabled={setIsHotkeyDisabled}
          />
        </div>
      ) : showHistory ? (
        <div ref={mainContentRef} className="flex-1 min-h-0 overflow-y-auto settings-wrapper animate-fadeIn">
          <HistoryPanel
            history={history}
            onSelect={loadFromHistory}
            onClear={clearAllHistory}
            onClose={() => setShowHistory(false)}
          />
        </div>
      ) : (
        <div className="flex-1 flex flex-col min-h-0">
          {/* Language selector bar */}
          <div className="px-4 pt-3 pb-2 flex items-start justify-between gap-3 flex-shrink-0">
            <div className="flex flex-col gap-1.5 min-w-0">
              <div className="flex items-center gap-1.5">
                <div ref={sourceLangRef} className="relative">
                  <button
                    onClick={() => setShowSourceLangList(!showSourceLangList)}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-themed-06 transition-colors group"
                  >
                    <span className="text-[12px] font-semibold text-themed-40 bg-themed-04 px-1.5 py-0.5 rounded min-w-[20px] text-center tracking-wider lang-badge">
                      {sourceLabel.flag}
                    </span>
                    <span className="text-[15px] font-medium text-themed-80 group-hover:text-themed transition-colors flex items-center gap-1.5">
                      {sourceLabel.name}
                      {sourceLabel.subName && (
                        <>
                          <span className="text-themed-25 text-[13px]">·</span>
                          <span className="text-themed-50 text-[12px]">{sourceLabel.subName}</span>
                        </>
                      )}
                    </span>
                    <ChevronDown size={10} className="text-themed-30" />
                  </button>
                  {showSourceLangList && (
                    <div
                      className="absolute top-full left-0 mt-1 min-w-[140px] backdrop-blur-2xl rounded-lg border py-1 z-50 animate-slideDown max-h-72 overflow-y-auto shadow-2xl"
                      style={{
                        backgroundColor: 'var(--theme-bg-elevated)',
                        borderColor: 'var(--theme-border-color)',
                      }}
                    >
                      {LANGUAGES.map((lang) => {
                        // 互斥：禁用与目标语言相同的非 auto 源语言
                        const isConflict = lang.code !== 'auto' && targetLang === lang.code
                        return (
                          <button
                            key={lang.code}
                            onClick={() => handleSourceLangSelect(lang.code)}
                            disabled={isConflict}
                            className={`w-full px-3 py-1.5 flex items-center gap-2 transition-colors text-themed-70 ${isConflict ? 'opacity-30 cursor-not-allowed' : 'hover:bg-themed-04'}`}
                            style={
                              sourceLang === lang.code
                                ? { color: theme.primaryColor, backgroundColor: `${theme.primaryColor}1A` }
                                : undefined
                            }
                          >
                            <span className="text-[12px] font-semibold text-themed-40 bg-themed-04 px-1.5 py-0.5 rounded min-w-[20px] text-center tracking-wider">
                              {lang.flag}
                            </span>
                            <span className="text-[13px]">{lang.name}</span>
                            {isConflict && <span className="text-[11px] text-themed-30 ml-auto">=目标</span>}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>

                <button
                  onClick={handleSwap}
                  className="w-8 h-8 flex items-center justify-center rounded-lg text-themed-30 hover:text-themed hover:bg-themed-06 transition-all swap-spin"
                  title="交换语言"
                >
                  <RefreshCw size={12} />
                </button>

                <div ref={targetLangRef} className="relative">
                  <button
                    onClick={() => setShowTargetLangList(!showTargetLangList)}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg hover:bg-themed-06 transition-colors group"
                  >
                    <span className="text-[12px] font-semibold text-themed-40 bg-themed-04 px-1.5 py-0.5 rounded min-w-[20px] text-center tracking-wider">
                      {targetInfo.flag}
                    </span>
                    <span className="text-[15px] font-medium text-themed-80 group-hover:text-themed transition-colors">
                      {targetInfo.name}
                    </span>
                    <ChevronDown size={10} className="text-themed-30" />
                  </button>
                  {showTargetLangList && (
                    <div
                      className="absolute top-full left-0 mt-1 min-w-[140px] backdrop-blur-2xl rounded-lg border py-1 z-50 animate-slideDown max-h-72 overflow-y-auto shadow-2xl"
                      style={{
                        backgroundColor: 'var(--theme-bg-elevated)',
                        borderColor: 'var(--theme-border-color)',
                      }}
                    >
                      {LANGUAGES.filter((l) => l.code !== 'auto').map((lang) => {
                        // 互斥：禁用与源语言相同的目标语言
                        const isConflict = sourceLang !== 'auto' && sourceLang === lang.code
                        return (
                          <button
                            key={lang.code}
                            onClick={() => handleTargetLangSelect(lang.code)}
                            disabled={isConflict}
                            className={`w-full px-3 py-1.5 flex items-center gap-2 transition-colors text-themed-70 ${isConflict ? 'opacity-30 cursor-not-allowed' : 'hover:bg-themed-04'}`}
                            style={
                              targetLang === lang.code
                                ? { color: theme.primaryColor, backgroundColor: `${theme.primaryColor}1A` }
                                : undefined
                            }
                          >
                            <span className="text-[12px] font-semibold text-themed-40 bg-themed-04 px-1.5 py-0.5 rounded min-w-[20px] text-center tracking-wider">
                              {lang.flag}
                            </span>
                            <span className="text-[13px]">{lang.name}</span>
                            {isConflict && <span className="text-[11px] text-themed-30 ml-auto">=源</span>}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
              {/* 语种识别结果与用户选择不一致时提示 */}
              {sourceLang !== 'auto' && detectedLang && detectedLang !== sourceLang && detectedLang !== 'auto' && (
                <div className="text-[12px] text-themed-40 leading-none">
                  检测到原文为「{getLangInfo(detectedLang).name}」，与所选源语言不一致
                </div>
              )}
            </div>

            <div className="flex items-center gap-1">
              <button
                onClick={async () => {
                  try {
                    await window.electron.captureScreen()
                  } catch {
                    // 静默失败：用户已明确表示不需要弹窗提示
                  }
                }}
                className="w-8 h-8 flex items-center justify-center rounded-md text-themed-30 hover:text-themed hover:bg-themed-06 transition-all active:scale-90"
                title="截图翻译 (Alt+2)"
              >
                <Image size={15} />
              </button>
              <button
                onClick={handleCopy}
                className={`w-8 h-8 flex items-center justify-center rounded-md transition-all active:scale-90 ${
                  copied ? 'text-themed bg-green-500/10' : 'text-themed-30 hover:text-themed hover:bg-themed-06'
                }`}
                title="复制译文"
              >
                {copied ? <span className="text-[13px] font-semibold">✓</span> : <Copy size={15} />}
              </button>
            </div>
          </div>

          {/* 原文/译文分屏区：vertical=上下分屏，horizontal=左右分屏 */}
          <div className={`flex-1 min-h-0 ${isHorizontalLayout ? 'flex flex-row' : 'flex flex-col'}`}>
            {/* Input area */}
            <div className={`${isHorizontalLayout ? 'pl-4 pr-2' : 'px-4'} flex-1 flex flex-col min-h-0`}>
              <div
                className={`flex-1 flex flex-col min-h-0 relative group rounded-md transition-all input-glow ${
                  inputFocused ? 'input-focused' : ''
                } ${
                  isDragOver ? 'ring-2 ring-icon bg-icon/05' : ''
                } ${errorShake ? 'animate-shake ring-2 ring-red-500/40' : ''}`}
                onDragEnter={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault()
                    setIsDragOver(true)
                  }
                }}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault()
                    setIsDragOver(true)
                  }
                }}
                onDragLeave={(e) => {
                  // 仅在真正离开容器时清除（不是进入子元素）
                  if (e.currentTarget === e.target) {
                    setIsDragOver(false)
                  }
                }}
                onDrop={(e) => {
                  setIsDragOver(false)
                  handleDrop(e)
                }}
              >
                <div className="flex-1 min-h-0 relative px-1 py-2 flex flex-col">
                  {pastedImage && (
                    <button
                      type="button"
                      className="absolute inset-0 flex items-center justify-center p-3 rounded-md overflow-hidden"
                      onClick={() => textareaRef.current?.focus()}
                      onDoubleClick={() => setLightboxImage(pastedImage)}
                      title="单击后可直接输入，双击放大"
                    >
                      <div className="relative w-full h-full flex items-center justify-center rounded-md overflow-hidden bg-themed-03 border border-themed-08">
                        <img
                          src={pastedImage}
                          alt="pasted"
                          className="max-w-full max-h-full object-contain select-none cursor-pointer"
                          onContextMenu={(e) => {
                            e.preventDefault()
                            setImageContextMenu({ x: e.clientX, y: e.clientY, src: pastedImage })
                          }}
                        />
                        {isImageTranslating && (
                          <div className="absolute inset-0 bg-black/35 flex items-center justify-center gap-2">
                            <Loader2 size={14} className="animate-spin text-white" />
                            <span className="text-[13px] text-white/90">图片翻译中...</span>
                          </div>
                        )}
                      </div>
                    </button>
                  )}

                  <textarea
                    ref={textareaRef}
                    value={inputText}
                    onChange={handleInputChange}
                    onFocus={() => {
                      setActivePane('input')
                      setInputFocused(true)
                    }}
                    onBlur={() => setInputFocused(false)}
                    onClick={() => setActivePane('input')}
                    placeholder={
                      pastedImage ? '输入新文字会直接覆盖当前图片...' : '输入文字以开始翻译...  (可直接粘贴图片)'
                    }
                    className={`w-full bg-transparent resize-none text-themed-90 placeholder-themed leading-[1.6] focus:outline-none theme-transition ${
                      pastedImage ? 'absolute inset-0 opacity-0 pointer-events-none' : 'flex-1 min-h-0'
                    }`}
                    style={{ fontSize: 'var(--theme-font-size)' }}
                    spellCheck={false}
                    maxLength={6000}
                  />
                </div>
                {isDragOver && (
                  <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                    <div className="px-3 py-1.5 rounded-md bg-themed-10 backdrop-blur-sm border border-themed-20 text-[13px] text-themed-80">
                      松开以粘贴图片
                    </div>
                  </div>
                )}
                {(inputText || pastedImage) && !isDragOver && (
                  <button
                    onClick={pastedImage ? handleClearPastedImage : handleClearInput}
                    className="absolute top-2 right-1 w-5 h-5 flex items-center justify-center rounded text-themed-30 hover:text-themed-80 hover:bg-themed-06 transition-all"
                    title="清空 (Esc)"
                  >
                    <X size={11} />
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between py-1.5 text-[12px] tracking-wide">
                <span
                  className={`transition-colors ${
                    inputText.length > 5800
                      ? 'text-themed-90 font-semibold'
                      : inputText.length > 5000
                        ? 'text-themed-70'
                        : 'text-themed-30'
                  }`}
                  title={inputText.length > 5000 ? '百度 API 单次最多 6000 字符' : ''}
                >
                  {inputText.length}/6000 字符
                  {inputText.length > 5800 && ' ⚠'}
                </span>
                {isTranslating && (
                  <span className="flex items-center gap-1.5" style={{ color: `${theme.primaryColor}CC` }}>
                    <span
                      className="w-1 h-1 rounded-full animate-pulseDot"
                      style={{ backgroundColor: theme.primaryColor }}
                    ></span>
                    TRANSLATING
                  </span>
                )}
              </div>
            </div>

            {/* Divider */}
            <div className={isHorizontalLayout ? 'py-2 flex' : 'px-4'}>
              <div className={isHorizontalLayout ? 'divider-gradient-v' : 'divider-gradient'}></div>
            </div>

            {/* Output area */}
            <div className={`${isHorizontalLayout ? 'pl-2 pr-4' : 'px-4'} flex-1 flex flex-col min-h-0`}>
              <div ref={outputRef} className="flex-1 flex flex-col min-h-0 transition-all duration-200">
                {isTranslating ? (
                  <div className="flex-1 flex items-center justify-center">
                    <div className="flex items-center gap-2 text-themed-30">
                      <div
                        className="w-3 h-3 border border-themed/20 rounded-full animate-spin"
                        style={{ borderTopColor: theme.primaryColor }}
                      />
                      <span className="text-[13px] tracking-wide uppercase">翻译中</span>
                    </div>
                  </div>
                ) : (
                  <>
                    {phonetic && (
                      <div className="flex items-baseline gap-2 mb-1.5 pt-2.5">
                        <span className="text-[11px] uppercase tracking-wider text-themed-30 font-medium">IPA</span>
                        <span className="text-[14px] text-themed-50 leading-none">/{phonetic}/</span>
                      </div>
                    )}

                    {/* 图片翻译结果：译文贴合图 */}
                    {translatedImage && (
                      <div className="pt-2 pb-2 flex-1 min-h-0 flex flex-col">
                        <div className="flex items-center justify-between gap-3 mb-1.5">
                          <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.12em] text-themed-40 font-medium">
                            <Image size={10} className="text-icon" />
                            <span>TRANSLATED RESULT</span>
                          </div>
                          <div className="flex items-center gap-1 rounded-md p-0.5 bg-themed-04 border border-themed-06">
                            <button
                              onClick={() => setImageResultView('image')}
                              className={`px-2.5 py-1 rounded text-[12px] transition-colors ${imageResultView === 'image' ? 'text-themed bg-themed-10' : 'text-themed-40 hover:text-themed-70'}`}
                            >
                              贴合图
                            </button>
                            <button
                              onClick={() => setImageResultView('text')}
                              className={`px-2.5 py-1 rounded text-[12px] transition-colors ${imageResultView === 'text' ? 'text-themed bg-themed-10' : 'text-themed-40 hover:text-themed-70'}`}
                            >
                              识别文字
                            </button>
                          </div>
                        </div>
                        {imageResultView === 'image' ? (
                          <div className="flex-1 min-h-0 overflow-auto bg-white/[0.02] border border-themed-08 rounded-md">
                            <div className="p-2">
                              <img
                                src={translatedImage}
                                alt="translated"
                                className="block max-w-full h-auto rounded mx-auto cursor-pointer select-none"
                                onDoubleClick={() => setLightboxImage(translatedImage)}
                                onContextMenu={(e) => {
                                  e.preventDefault()
                                  setImageContextMenu({ x: e.clientX, y: e.clientY, src: translatedImage })
                                }}
                              />
                            </div>
                          </div>
                        ) : (
                          <div
                            className="flex-1 min-h-0 overflow-auto bg-white/[0.02] border border-themed-08 rounded-md px-3 py-3 space-y-2"
                            onMouseDown={() => setActivePane('output')}
                          >
                            <div className="px-2.5 py-2 bg-themed-04 rounded-md">
                              <div className="text-[11px] uppercase tracking-[0.12em] text-themed-40 mb-1">原文</div>
                              <div
                                className="text-themed-70 whitespace-pre-wrap leading-relaxed"
                                style={{ fontSize: 'var(--theme-font-size)' }}
                              >
                                {imageOriginalText || '暂无原文'}
                              </div>
                            </div>
                            <div className="px-2.5 py-2 bg-themed-04 rounded-md">
                              <div className="text-[11px] uppercase tracking-[0.12em] text-themed-40 mb-1">译文</div>
                              <div
                                ref={setOutputTextRef}
                                className="text-themed-90 whitespace-pre-wrap leading-relaxed outline-none"
                                style={{ fontSize: 'var(--theme-font-size)' }}
                                tabIndex={-1}
                              >
                                {imageTranslatedText || outputText || '暂无文字结果'}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 普通文本翻译结果 */}
                    {!translatedImage && (
                      <div
                        ref={setOutputTextRef}
                        tabIndex={-1}
                        onMouseDown={() => setActivePane('output')}
                        className={`relative flex-1 text-themed-85 leading-[1.65] transition-opacity duration-200 overflow-y-auto py-2 outline-none whitespace-pre-wrap ${
                          isAnimating ? 'opacity-50' : 'opacity-100'
                        }`}
                        style={{ fontSize: 'var(--theme-font-size)' }}
                      >
                        {outputText ? (
                          outputText.startsWith('⚠') ? (
                            <div className="text-themed-90 whitespace-pre-wrap">{outputText}</div>
                          ) : (
                            <div className="animate-resultFadeIn">{outputText}</div>
                          )
                        ) : (
                          <div className="flex items-center justify-center h-full">
                            <span className="text-themed-15">译文将显示在这里</span>
                          </div>
                        )}

                        {/* 新结果"高亮淡出"覆盖层 —— 替代之前强制重挂载 + slideUp 的硬切换 */}
                        {resultKey > 0 && (
                          <div
                            key={resultKey}
                            aria-hidden="true"
                            className="absolute inset-0 pointer-events-none rounded-md animate-resultFlash"
                            style={{
                              background: `linear-gradient(180deg, ${theme.primaryColor}26 0%, ${theme.primaryColor}00 100%)`,
                            }}
                          />
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between py-1.5 text-[12px] text-themed-40 tracking-wide">
                      <span>{translatedImage ? '图片翻译' : `${outputText.length} 字符`}</span>
                      <span className="uppercase">
                        {targetInfo.flag} {targetInfo.name}
                      </span>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {lightboxImage && (
        <div
          className="fixed inset-0 z-[100] bg-black/80 backdrop-blur-sm flex items-center justify-center p-6"
          onClick={() => setLightboxImage(null)}
        >
          <img
            src={lightboxImage}
            alt="preview"
            className="max-w-full max-h-full object-contain rounded-lg shadow-2xl"
            onClick={() => setLightboxImage(null)}
          />
        </div>
      )}

      {imageContextMenu && (
        <div
          ref={imageContextMenuRef}
          className="fixed z-[110] min-w-[120px] rounded-lg border border-themed-08 shadow-2xl overflow-hidden"
          style={{
            left: imageContextMenu.x,
            top: imageContextMenu.y,
            backgroundColor: 'var(--theme-bg-elevated)',
          }}
        >
          <button
            onClick={() => handleCopyImage(imageContextMenu.src)}
            className="w-full px-3 py-2 text-left text-[13px] text-themed-90 hover:bg-themed-06"
          >
            复制图片
          </button>
          <button
            onClick={() => handleSaveImage(imageContextMenu.src)}
            className="w-full px-3 py-2 text-left text-[13px] text-themed-90 hover:bg-themed-06"
          >
            保存图片
          </button>
        </div>
      )}

      {/* 首次启动引导卡 */}
      <OnboardingCard hotkeyShow={config.hotkeyShow} hotkeyScreenshot={config.hotkeyScreenshot} />
    </div>
  )
}

export default App
