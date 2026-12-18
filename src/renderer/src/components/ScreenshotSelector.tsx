import { useEffect, useMemo, useRef, useState } from 'react'
import { convertFileSrc } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { ChevronDown, Copy, Download, Image as ImageIcon, LogOut, X } from 'lucide-react'
import { recognizeOCRWithTranslation } from '../services/ocrService'
import { detectLanguageLocally } from '../services/translationService'
import logger from '../utils/logger'
import { hexToRgba } from '../utils/color'
import { toDisplayableImage } from '../utils/image'
import { RequestGate } from '../utils/requestGate'
import type { Config } from '../hooks/useConfig'

interface Props {
  /**
   * v1.0.27：保留字段但已不再使用。
   *
   * 退出逻辑完全由组件内的 `handleExit` 承担（后端 cancel + 前端直连隐藏）。
   * 暖窗口复用下组件不会卸载，不存在"路由收起"这回事 —— 此前外部传进来的
   * onClose 本身就是 screenshotCancelled，两边都调会让后端收尾跑两遍。
   */
  onClose?: () => void
  config: Config
  updateConfig?: (patch: Partial<Config>) => void
}

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
type Action =
  | { type: 'select'; startX: number; startY: number; currentX: number; currentY: number }
  | { type: 'move'; startX: number; startY: number; rect: Rect }
  | { type: 'resize'; startX: number; startY: number; rect: Rect; handle: ResizeHandle }
  | null

const LANGUAGES = [
  { code: 'auto', name: '检测', flag: '✦' },
  { code: 'zh', name: '中文', flag: '中' },
  { code: 'en', name: '英语', flag: 'EN' },
  { code: 'ja', name: '日语', flag: '日' },
  { code: 'ko', name: '韩语', flag: '한' },
  { code: 'fr', name: '法语', flag: 'FR' },
  { code: 'de', name: '德语', flag: 'DE' },
  { code: 'es', name: '西语', flag: 'ES' },
  { code: 'ru', name: '俄语', flag: 'RU' },
  { code: 'pt', name: '葡语', flag: 'PT' },
  { code: 'it', name: '意语', flag: 'IT' },
  { code: 'ar', name: '阿语', flag: 'عر' },
  { code: 'th', name: '泰语', flag: 'TH' },
  { code: 'vi', name: '越语', flag: 'VI' },
]

function clampRect(rect: Rect): Rect {
  const width = Math.max(10, rect.width)
  const height = Math.max(10, rect.height)
  return {
    x: rect.x,
    y: rect.y,
    width,
    height,
  }
}

function normalizeRectFromPoints(startX: number, startY: number, currentX: number, currentY: number): Rect {
  return {
    x: Math.min(startX, currentX),
    y: Math.min(startY, currentY),
    width: Math.abs(currentX - startX),
    height: Math.abs(currentY - startY),
  }
}

function updateResizeRect(rect: Rect, handle: ResizeHandle, dx: number, dy: number): Rect {
  let { x, y, width, height } = rect

  if (handle.includes('e')) width += dx
  if (handle.includes('s')) height += dy
  if (handle.includes('w')) {
    x += dx
    width -= dx
  }
  if (handle.includes('n')) {
    y += dy
    height -= dy
  }

  if (width < 10) {
    if (handle.includes('w')) x -= 10 - width
    width = 10
  }
  if (height < 10) {
    if (handle.includes('n')) y -= 10 - height
    height = 10
  }

  return { x, y, width, height }
}

function clampPoint(value: number, max: number): number {
  return Math.max(0, Math.min(max, value))
}

function constrainRect(rect: Rect): Rect {
  const maxWidth = window.innerWidth
  const maxHeight = window.innerHeight
  const width = Math.max(10, Math.min(rect.width, maxWidth))
  const height = Math.max(10, Math.min(rect.height, maxHeight))
  const x = clampPoint(rect.x, Math.max(0, maxWidth - width))
  const y = clampPoint(rect.y, Math.max(0, maxHeight - height))
  return { x, y, width, height }
}

/**
 * 截图选择器（Snipaste 式显示 + 截图翻译）：
 * 定格画面铺满全屏 → 框选 → 翻译 / 复制 / 保存 → Esc 退出。
 *
 * v1.0.24 暖窗口复用：本组件所在窗口常驻不销毁。后端每次新截图会话
 * 会 emit「screenshot-session-start」，组件收到后重置状态、重取定格帧、
 * 重新走 reveal 流程（窗口此时在隐藏态，用户无感知）。
 */
function ScreenshotSelector({ config, updateConfig }: Props) {
  const [action, setAction] = useState<Action>(null)
  const [rect, setRect] = useState<Rect | null>(null)
  const [sourceLang, setSourceLang] = useState(config?.sourceLang || 'auto')
  const [targetLang, setTargetLang] = useState(config?.targetLang || 'zh')
  const [detectedLang, setDetectedLang] = useState<string | null>(null)
  const [showSourceLangList, setShowSourceLangList] = useState(false)
  const [showTargetLangList, setShowTargetLangList] = useState(false)
  const [originalText, setOriginalText] = useState('')
  const [translation, setTranslation] = useState('')
  const [pasteImg, setPasteImg] = useState('')
  const [isProcessing, setIsProcessing] = useState(false)
  const [showTextResult, setShowTextResult] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  // 贴合图右键菜单状态
  const [imgContextMenu, setImgContextMenu] = useState<{ x: number; y: number } | null>(null)
  // 原文/译文区分割比例（0-100，表示原文区占比百分比）
  const [splitRatio, setSplitRatio] = useState(config?.textSplitRatio ?? 50)
  // 跟踪最新 splitRatio，供 pointerup 闭包读取（避免闭包过期）
  const splitRatioRef = useRef(splitRatio)
  splitRatioRef.current = splitRatio
  // 跟踪最新 sourceLang / targetLang，供 handleTranslate 异步执行时读取（避免 setTimeout + setState 时序问题）
  const sourceLangRef = useRef(sourceLang)
  sourceLangRef.current = sourceLang
  const targetLangRef = useRef(targetLang)
  targetLangRef.current = targetLang

  // ===== v1.0.28：划区完成 → 自动检测区域内语种并翻译 =====
  // 为什么"检测"必然伴随一次翻译：语种识别没有独立接口，真实检测结果（from）
  // 只在图片翻译的返回里，且部分厂商会把它回落成请求参数。既然请求已经发了，
  // 译文就一并呈现，用户划完区直接看到结果。
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // 最新选区：setTimeout 回调里读 ref，避免闭包过期
  const rectRef = useRef<Rect | null>(rect)
  rectRef.current = rect
  const requestGateRef = useRef(new RequestGate())
  // 用户是否手动指定过源语言 —— 指定过就不再被自动检测结果覆盖（尊重用户选择）
  const manualSourceRef = useRef(false)
  // 始终指向最新一次 render 的 handleTranslate。setTimeout 回调里绝不能直接用
  // 闭包里的 handleTranslate：它捕获的是 setRect 之前那次 render 的 rect（旧选区）。
  const translateRef = useRef<((opts?: { auto?: boolean }) => void) | null>(null)
  const scheduleAutoTranslateRef = useRef<(() => void) | null>(null)

  /**
   * 安排一次自动翻译（划区完成 / 选区调整结束后调用）。
   *
   * 防抖 320ms：拖动与缩放会连续产生 pointerup，只在用户停手后发一次请求。
   * 若上一次翻译还在飞行中，等它落地后再补发一次 —— 用户改了选区就该看到新结果。
   */
  const scheduleAutoTranslate = () => {
    if (!(config?.autoTranslateOnSelect ?? true)) return
    if (autoTimerRef.current) clearTimeout(autoTimerRef.current)
    autoTimerRef.current = setTimeout(() => {
      autoTimerRef.current = null
      if (!mountedRef.current) return
      const r = rectRef.current
      if (!r || r.width <= 10 || r.height <= 10) return
      logger.info('screenshot.translate', '划区完成，自动检测语种并翻译', { rect: r })
      translateRef.current?.({ auto: true })
    }, 320)
  }
  // 跟踪最新 onClose：避免外层每次 render 传新箭头函数导致下面 keydown listener
  // 反复解绑/重绑，期间用户按的 Esc 会被丢掉。

  // ===== 定格画面（Snipaste 显示架构 + v1.0.24 暖窗口复用）=====
  // 按快捷键后屏幕立刻被"定格帧"（预抓的那一张图）盖住：用户框选的是图片，
  // 无论怎么点，活弹窗收不收起都无所谓 —— 它已经印在图里了。
  // onLoad 后再等两个 rAF（跨过一次完整合成周期），定格图真正出现在屏幕
  // 帧缓冲里，后端才 show——消除"半成品帧"闪动。
  // v1.0.27：定格图不再进 React state —— 改用 ref 直接操作 <img>。
  // 详见 loadSnapshot 顶部的性能说明。
  const imgRef = useRef<HTMLImageElement | null>(null)
  const overlayRevealedRef = useRef(false)
  const focusTakenRef = useRef(false)
  // 加载兜底计时器。每次换帧前必须清掉上一轮的 —— 否则上一会话残留的 timer
  // 会在新会话里提前把遮罩显示出来（露出的还是未换帧的旧画面）。
  const revealTimerRef = useRef<number | null>(null)

  // 拿到定格帧并渲染完成后才让后端显示遮罩（img onload 触发 reveal）。
  const revealOverlay = () => {
    if (overlayRevealedRef.current) return
    overlayRevealedRef.current = true
    if (revealTimerRef.current !== null) {
      clearTimeout(revealTimerRef.current)
      revealTimerRef.current = null
    }
    // v1.0.27：一轮 rAF 即可。此前是两轮（"跨过一次完整合成周期"），
    // 而 onload 已意味着图片数据就绪且解码完成，第二轮纯属白等 16ms。
    requestAnimationFrame(() => {
      window.electron?.showScreenshotOverlay?.()
    })
  }

  // 兜底通道：base64 data URL（asset 协议不可用时自动回退到这里）。
  const loadSnapshotFallback = () => {
    window.electron
      ?.getSnapshotPreview?.()
      .then((preview) => {
        const img = imgRef.current
        if (!preview?.dataUrl || !img) {
          // 抓屏失败时不要卡住不显示，退化成"透传实时屏幕"
          logger.warn('screenshot', '无可用预抓帧，退化为实时屏幕')
          revealOverlay()
          return
        }
        img.onload = revealOverlay
        img.onerror = revealOverlay
        img.src = preview.dataUrl
      })
      .catch((e) => {
        logger.error('screenshot', '获取预抓帧失败', { error: String(e) })
        revealOverlay()
      })
  }

  // 拉取定格帧（组件挂载 + 每个新截图会话都会调用）。
  //
  // v1.0.27 性能要点 —— **图片数据完全不进 JS 堆**：
  // 主通道走后端落盘的本地文件 + asset 协议，`<img>` 的 src 直接指向文件 URL，
  // 由 WebView2 原生图片管线加载。对比旧路径的 data URL：1.5~2MB 的字符串要
  // 穿过「IPC 序列化 → WebView2 跨进程拷贝 → JS 字符串解析 → setState →
  // 整树 re-render → data: 解码」六道关，实测 400~850ms（即日志里
  // 「抓屏完成 → 遮罩显示」的间隔）—— 正是"退出后重开要等 1 秒"的最大头。
  // asset 通道只剩"改一个 DOM 属性 + 原生解码"，通常几十毫秒。
  const loadSnapshot = () => {
    if (revealTimerRef.current !== null) {
      clearTimeout(revealTimerRef.current)
      revealTimerRef.current = null
    }
    const img = imgRef.current
    // 新会话先把旧图摘掉：此刻窗口还在隐藏态（reveal 之前用户看不见），
    // 不摘的话 src 换新期间浏览器会继续渲染旧图 —— 那才是真的"闪"。
    if (img) img.removeAttribute('src')

    const t0 = performance.now()
    window.electron
      ?.getSnapshotFrame?.()
      .then((frame) => {
        const el = imgRef.current
        if (!frame?.filePath || !el) {
          loadSnapshotFallback()
          return
        }
        el.onload = () => {
          logger.info('screenshot', `定格帧就绪（asset 通道）${Math.round(performance.now() - t0)}ms`)
          revealOverlay()
        }
        el.onerror = () => {
          logger.warn('screenshot', 'asset 通道加载失败，回退 base64 通道')
          loadSnapshotFallback()
        }
        el.src = convertFileSrc(frame.filePath)
      })
      .catch(() => loadSnapshotFallback())

    // 兜底：万一两条通道都卡住，800ms 后也显示遮罩 ——
    // 用户至少能框实时屏幕，绝不会"按了没反应"。
    revealTimerRef.current = window.setTimeout(revealOverlay, 800)
  }

  // 首次挂载拉帧
  useEffect(() => {
    loadSnapshot()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // v1.0.24：暖窗口复用 —— 后端每个新截图会话 emit 本事件。
  // 组件重置全部会话状态（选区/翻译结果/语言列表），重取新定格帧，重新 reveal。
  useEffect(() => {
    const gate = requestGateRef.current
    let unlisten: (() => void) | null = null
    let cancelled = false
    listen('screenshot-session-start', () => {
      if (cancelled) return
      gate.invalidate()
      if (pendingTranslateRef.current) {
        clearTimeout(pendingTranslateRef.current)
        pendingTranslateRef.current = null
      }
      overlayRevealedRef.current = false
      focusTakenRef.current = false
      setAction(null)
      setRect(null)
      setCopied(false)
      setError('')
      setOriginalText('')
      setTranslation('')
      setPasteImg('')
      setShowTextResult(false)
      setIsProcessing(false)
      setImgContextMenu(null)
      setDetectedLang(null)
      setShowSourceLangList(false)
      setShowTargetLangList(false)
      // v1.0.28：清掉上一会话残留的自动翻译定时器与"手动源语言"标记
      if (autoTimerRef.current) {
        clearTimeout(autoTimerRef.current)
        autoTimerRef.current = null
      }
      manualSourceRef.current = false
      loadSnapshot()
    })
      .then((fn) => {
        if (cancelled) fn?.()
        else unlisten = fn ?? null
      })
      .catch(() => {})
    return () => {
      cancelled = true
      gate.invalidate()
      unlisten?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // 任何阶段 ESC 都直接退出截图模式（capture 阶段确保在 textarea / 下拉之前处理）
        e.preventDefault()
        e.stopPropagation()
        handleExit()
      }
    }
    // capture: true 优先于 textarea / div 的 keydown，确保任何焦点下都能响应
    window.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true })
  }, [])

  // 点击外部 / 滚动时关闭贴合图右键菜单
  useEffect(() => {
    if (!imgContextMenu) return
    const close = () => setImgContextMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [imgContextMenu])

  // 修复 P1-6：组件卸载守卫 + 清理 pending timer，避免卸载后 setTimeout 仍触发 setState
  const mountedRef = useRef(true)
  const pendingTranslateRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    const gate = requestGateRef.current
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      gate.invalidate()
      if (pendingTranslateRef.current) {
        clearTimeout(pendingTranslateRef.current)
        pendingTranslateRef.current = null
      }
      if (autoTimerRef.current) {
        clearTimeout(autoTimerRef.current)
        autoTimerRef.current = null
      }
      if (revealTimerRef.current !== null) {
        clearTimeout(revealTimerRef.current)
        revealTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    if (!action) return

    // rAF 合帧：pointermove 触发频率可达 120Hz+，而 React 渲染 + 全屏遮罩
    // 合成开销大；不节流时每次移动都全量重渲染（8 个手柄/工具栏/遮罩），
    // 表现为拖动掉帧。合并到每帧一次 setState，视觉无差异。
    let rafId: number | null = null
    let pendingEvent: PointerEvent | null = null

    const handlePointerMove = (e: PointerEvent) => {
      pendingEvent = e
      if (rafId !== null) return
      rafId = requestAnimationFrame(applyPending)
    }

    const applyPending = () => {
      rafId = null
      const ev = pendingEvent
      pendingEvent = null
      if (!ev) return
      if (action.type === 'select') {
        setAction({
          ...action,
          currentX: clampPoint(ev.clientX, window.innerWidth),
          currentY: clampPoint(ev.clientY, window.innerHeight),
        })
        return
      }

      if (action.type === 'move') {
        const dx = ev.clientX - action.startX
        const dy = ev.clientY - action.startY
        setRect(
          constrainRect({
            ...action.rect,
            x: action.rect.x + dx,
            y: action.rect.y + dy,
          }),
        )
        return
      }

      if (action.type === 'resize') {
        const dx = ev.clientX - action.startX
        const dy = ev.clientY - action.startY
        setRect(constrainRect(clampRect(updateResizeRect(action.rect, action.handle, dx, dy))))
      }
    }

    const handlePointerUp = () => {
      if (action.type === 'select') {
        const nextRect = constrainRect(
          normalizeRectFromPoints(action.startX, action.startY, action.currentX, action.currentY),
        )
        if (nextRect.width > 10 && nextRect.height > 10) {
          setRect(nextRect)
          // v1.0.28：划区完成 → 自动检测区域内语种并翻译
          scheduleAutoTranslateRef.current?.()
        }
      } else if (action.type === 'move' || action.type === 'resize') {
        // 移动 / 缩放后选区内容变了，同样自动重跑（防抖保证连续拖动只发一次请求）
        scheduleAutoTranslateRef.current?.()
      }
      setAction(null)
    }

    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
    return () => {
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      // 清掉未执行的 rAF，避免卸载后 setState
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [action])

  const clearResult = () => {
    requestGateRef.current.invalidate()
    if (pendingTranslateRef.current) {
      clearTimeout(pendingTranslateRef.current)
      pendingTranslateRef.current = null
    }
    if (autoTimerRef.current) {
      clearTimeout(autoTimerRef.current)
      autoTimerRef.current = null
    }
    setIsProcessing(false)
    setOriginalText('')
    setTranslation('')
    setPasteImg('')
    setShowTextResult(false)
    setError('')
    setDetectedLang(null)
  }

  /**
   * 退出截图会话。
   *
   * 这是「一定要能退出去」的保命通道：Esc 全局热键依赖 RegisterHotKey
   * 注册成功，一旦被系统/其他软件抢占就失效；本窗口又带 WS_EX_NOACTIVATE
   * 拿不到键盘焦点，前端 keydown 同样收不到 —— 两条路都断时，用户必须有
   * 一个能用鼠标点的出口。
   *
   * v1.0.27：屏幕上只保留**右上角一个**常驻退出按钮（用户反馈"一个就够了"）。
   * 此前顶部提示条与选区工具栏里各有一个，但那两处容器都有渲染条件
   * （翻译处理中 / 拖动中会隐藏），存在按钮全都不可见的时刻 —— 对"必须能
   * 退出去"来说反而是缺陷；右上角这个无条件渲染，覆盖所有状态。
   *
   * 注意：这里**不再调 onClose**。App 层传进来的 onClose 本身就是
   * screenshotCancelled，两边都调会让后端收尾流程跑两遍（日志里会出现
   * 两条"会话收尾开始"，白做一次注销热键 + 隐藏）。
   */
  const handleExit = () => {
    logger.info('screenshot', '用户触发退出截图')

    // 退出即取消：使在飞请求失效，并清掉所有已排队的补译定时器。
    requestGateRef.current.invalidate()
    setIsProcessing(false)
    if (autoTimerRef.current) {
      clearTimeout(autoTimerRef.current)
      autoTimerRef.current = null
    }
    if (pendingTranslateRef.current) {
      clearTimeout(pendingTranslateRef.current)
      pendingTranslateRef.current = null
    }

    // 通道 ①：通知后端收尾（隐藏窗口 + 归还 Esc 热键 + 清缓存）
    window.electron?.screenshotCancelled?.()

    // 通道 ②：前端直连隐藏 —— 完全绕过后端命令，两条通道互不依赖，
    // 任一条生效用户都能退出去。需要 capabilities 里的
    // core:window:allow-hide 权限（已加）。
    import('@tauri-apps/api/window')
      .then(({ getCurrentWindow }) => getCurrentWindow().hide())
      .catch((e) => logger.warn('screenshot', '前端直连隐藏失败', { error: String(e) }))
  }

  const activeRect =
    action?.type === 'select'
      ? normalizeRectFromPoints(action.startX, action.startY, action.currentX, action.currentY)
      : rect

  const overlayColor = config?.screenshot?.overlayColor || 'transparent'
  const overlayOpacity = config?.screenshot?.overlayOpacity ?? 0.5
  // 用 useMemo 缓存遮罩背景色计算
  const overlayBg = useMemo(
    () => (overlayColor === 'transparent' ? 'transparent' : hexToRgba(overlayColor, overlayOpacity)),
    [overlayColor, overlayOpacity],
  )

  const handleRootPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement
    if (target.closest('[data-control="true"]')) return

    // 用户开始框选 = 明确要操作遮罩了，此刻才正式接管前台焦点（键盘才能用：
    // 改原文、Enter 翻译）。放在这里而不是遮罩显示时，是为了不在弹出的
    // 一瞬间打断用户正在其他程序里的输入。定格帧已到手，目标程序的浮层
    // 就算因为失去焦点而收起，也不影响框选与裁剪。
    if (!focusTakenRef.current) {
      focusTakenRef.current = true
      window.electron?.focusScreenshotOverlay?.()
    }

    clearResult()
    setShowSourceLangList(false)
    setShowTargetLangList(false)
    setAction({
      type: 'select',
      startX: clampPoint(e.clientX, window.innerWidth),
      startY: clampPoint(e.clientY, window.innerHeight),
      currentX: clampPoint(e.clientX, window.innerWidth),
      currentY: clampPoint(e.clientY, window.innerHeight),
    })
  }

  const handleTranslate = async (opts?: { auto?: boolean }) => {
    const currentRect = rect
    if (!currentRect) return
    const token = requestGateRef.current.begin()
    if (pendingTranslateRef.current) {
      clearTimeout(pendingTranslateRef.current)
      pendingTranslateRef.current = null
    }
    const auto = Boolean(opts?.auto)
    setIsProcessing(true)
    setError('')

    try {
      logger.info('screenshot.translate', '开始截图翻译', { rect: currentRect, auto })
      // rect 是 CSS 像素，后端按快照实际尺寸换算成物理像素。
      const tempPath = await window.electron.screenshotCompleted(currentRect, {
        width: window.innerWidth,
        height: window.innerHeight,
      })
      if (!requestGateRef.current.isCurrent(token)) return
      if (!tempPath) {
        logger.error('screenshot.translate', '截图失败，未拿到临时文件路径', { rect: currentRect })
        throw new Error('未获取到截图')
      }

      logger.info('screenshot.translate', '截图已生成临时文件', { tempPath })

      let actualSourceLang = sourceLangRef.current
      if (auto && !manualSourceRef.current) actualSourceLang = 'auto'
      let actualTargetLang = targetLangRef.current

      let result = await recognizeOCRWithTranslation(tempPath, config.api, actualSourceLang, actualTargetLang)
      if (!requestGateRef.current.isCurrent(token)) return
      if ((!result.text || !result.text.trim()) && !result.pasteImg) {
        throw new Error('未识别到文字')
      }

      let detected = result.detectedLang || ''
      if ((!detected || detected === 'auto') && result.text?.trim()) {
        detected = detectLanguageLocally(result.text)
        logger.info('screenshot.translate', '厂商未回传检测语种，本地启发式判定', { detected })
      }

      // 自翻纠正：目标语言与原文语种相同或译文与原文完全一致时，换目标重试一次。
      const isSameLang = Boolean(detected && actualTargetLang === detected)
      const looksUntranslated = Boolean(
        result.text && result.translatedText && result.translatedText.trim() === result.text.trim(),
      )
      if (isSameLang || (looksUntranslated && actualTargetLang !== 'zh')) {
        const next = pickPreferredTarget(detected)
        if (next !== actualTargetLang) {
          const wastedTarget = actualTargetLang
          actualTargetLang = next
          targetLangRef.current = next
          setTargetLang(next)
          logger.info('screenshot.translate', '检测到自翻，自动切换目标语言并重翻译', {
            detected,
            wastedTarget,
            nextTarget: next,
          })
          result = await recognizeOCRWithTranslation(tempPath, config.api, actualSourceLang, actualTargetLang)
          if (!requestGateRef.current.isCurrent(token)) return
          if ((!result.text || !result.text.trim()) && !result.pasteImg) {
            throw new Error('未识别到文字')
          }
          if (result.detectedLang && result.detectedLang !== 'auto') {
            detected = result.detectedLang
          }
        }
      }

      logger.info('screenshot.translate', '图片翻译接口返回', {
        hasPasteImg: Boolean(result.pasteImg),
        textLength: result.text?.length || 0,
        translatedLength: result.translatedText?.length || 0,
        detectedLang: detected || 'auto',
      })

      // 所有 await 都结束后才提交，旧请求不会写入任何中间状态。
      setDetectedLang(detected && detected !== 'auto' ? detected : null)
      setOriginalText(result.text)
      setTranslation(result.translatedText || '（无翻译结果）')
      setPasteImg(toDisplayableImage(result.pasteImg))
      setShowTextResult(!result.pasteImg)
      if (
        detected &&
        detected !== 'auto' &&
        auto &&
        !manualSourceRef.current &&
        LANGUAGES.some((l) => l.code === detected)
      ) {
        sourceLangRef.current = detected
        setSourceLang(detected)
        logger.info('screenshot.translate', '自动检测语种已回填源语言', { detected })
      }
    } catch (err) {
      if (!requestGateRef.current.isCurrent(token)) return
      logger.error('screenshot.translate', '截图翻译失败', {
        error: err instanceof Error ? err.message : String(err),
      })
      setError(err instanceof Error ? err.message : String(err) || '翻译失败')
      setPasteImg('')
      setShowTextResult(true)
    } finally {
      if (requestGateRef.current.isCurrent(token)) setIsProcessing(false)
    }
  }

  // 让「划区完成自动翻译」的 setTimeout 回调始终拿到最新一次 render 的
  // handleTranslate（否则会用到 setRect 之前那次 render 的旧选区闭包）
  translateRef.current = handleTranslate
  scheduleAutoTranslateRef.current = scheduleAutoTranslate

  const queueTranslation = () => {
    if (pendingTranslateRef.current) clearTimeout(pendingTranslateRef.current)
    pendingTranslateRef.current = setTimeout(() => {
      pendingTranslateRef.current = null
      if (mountedRef.current) translateRef.current?.()
    }, 50)
  }

  const getLangInfo = (code: string) => {
    return LANGUAGES.find((lang) => lang.code === code) || LANGUAGES[0]
  }

  const pickPreferredTarget = (langCode: string) => {
    if (langCode === 'zh') return 'en'
    if (langCode === 'en') return 'zh'
    if (targetLang !== langCode && targetLang !== 'auto') return targetLang
    return 'zh'
  }

  const handleSourceLangSelect = (langCode: string) => {
    // 用户手动指定源语言 → 之后的自动检测结果不再覆盖它；
    // 选回「检测」（auto）则恢复自动回填
    manualSourceRef.current = langCode !== 'auto'
    if (langCode !== 'auto' && langCode === targetLang) {
      const nextTarget = pickPreferredTarget(langCode)
      setTargetLang(nextTarget)
      targetLangRef.current = nextTarget
    }
    sourceLangRef.current = langCode
    setSourceLang(langCode)
    setShowSourceLangList(false)
    // 切语言后即时重翻译：rect 存在且当前有翻译结果（或图片翻译）
    if (rect && (originalText || pasteImg)) {
      queueTranslation()
    }
  }

  const handleTargetLangSelect = (langCode: string) => {
    if (sourceLang !== 'auto' && sourceLang === langCode) {
      setSourceLang('auto')
      sourceLangRef.current = 'auto'
      // 源语言被退回「检测」→ 恢复自动回填检测结果
      manualSourceRef.current = false
    }
    setTargetLang(langCode)
    targetLangRef.current = langCode
    setShowTargetLangList(false)
    if (rect && (originalText || pasteImg)) {
      queueTranslation()
    }
  }

  const handleCopy = async () => {
    // 文字模式（默认）→ 复制翻译文本
    // 图片模式（贴合图）→ 复制翻译后的图片到剪贴板
    if (pasteImg && !showTextResult) {
      try {
        // dataURL → Blob → 写入剪贴板
        const blob = await (await fetch(pasteImg)).blob()
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      } catch (e) {
        console.error('Copy image failed:', e)
        // 降级：尝试复制 dataURL 文本
        try {
          await navigator.clipboard.writeText(pasteImg)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch {
          // 两种系统剪贴板 API 都不可用时没有其他可用通道
        }
      }
      return
    }
    try {
      await navigator.clipboard.writeText(translation)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch (e) {
      console.error('Copy failed:', e)
    }
  }

  const renderResizeHandle = (handle: ResizeHandle, className: string) => (
    <button
      key={handle}
      data-control="true"
      onPointerDown={(e) => {
        e.stopPropagation()
        if (!rect) return
        setAction({
          type: 'resize',
          startX: e.clientX,
          startY: e.clientY,
          rect,
          handle,
        })
      }}
      className={`absolute w-3.5 h-3.5 rounded-full border border-white shadow ${className}`}
      style={{ cursor: `${handle}-resize`, backgroundColor: primaryColor }}
    />
  )

  const toolbarPosition = rect
    ? (() => {
        // 固定在截图框下方右对齐，不跟随鼠标位置
        let right = window.innerWidth - (rect.x + rect.width)
        let top = rect.y + rect.height + 12
        if (right < 12) right = 12
        // 空间不够时翻到框上方
        if (top + 92 > window.innerHeight - 12) {
          top = Math.max(12, rect.y - 92 - 12)
        }
        return { right, top }
      })()
    : null

  const sourceInfo = getLangInfo(sourceLang)
  const targetInfo = getLangInfo(targetLang)
  const effectiveDetectedInfo = detectedLang ? getLangInfo(detectedLang) : null

  // 文字模式（showTextResult=true）或 贴合图模式（pasteImg 显示）→ 用户在看内容/选字/右键图片，不能拖动 rect
  const isViewingContent = (showTextResult && (originalText || translation || error)) || (pasteImg && !showTextResult)
  // 根光标：可拖动时显示 'move'（十字箭头）；查看内容时显示 'default'；空白处 'crosshair'
  const rootCursor = isViewingContent
    ? 'default'
    : action?.type === 'move'
      ? 'move'
      : action?.type === 'resize'
        ? `${action.handle}-resize`
        : rect
          ? 'move'
          : 'crosshair'

  // 从配置中提取主题色，用于截图框和工具栏
  const primaryColor = config?.theme?.primaryColor || '#4F8AFF'
  const textColor = config?.theme?.textColor || '#000000'
  const bgColor = config?.theme?.backgroundColor || '#ffffff'
  const bgStyle = config?.theme?.backgroundStyle || 'solid'

  return (
    <div
      className="w-full h-screen relative select-none"
      style={{ cursor: rootCursor }}
      onPointerDown={handleRootPointerDown}
    >
      {/* v1.0.27：**全屏唯一的退出按钮**（用户反馈"一个就够了"）。
          无条件渲染 —— 拖拽框选中 / 翻译处理中 / 无选区 / 有选区全覆盖。
          此前另有两只分别挂在"顶部提示条"和"选区工具栏"里，但那两个容器
          都有渲染条件（isProcessing 时提示条隐藏、拖动中工具栏隐藏），
          存在按钮全部不可见的时刻 —— 对一个"必须能退出去"的操作而言
          这是设计缺陷。右上角这只没有条件，是最终保命出口。 */}
      <button
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          handleExit()
        }}
        className="fixed top-3 right-3 z-[999] flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[13px] text-white/80 hover:text-white hover:brightness-125 transition-all"
        style={{
          backgroundColor: 'rgba(0,0,0,0.55)',
          border: '1px solid rgba(255,255,255,0.15)',
          backdropFilter: 'blur(8px)',
        }}
        title="退出截图（ESC）"
      >
        <LogOut size={13} />
        退出
      </button>

      {/* 定格画面：把预抓的那一帧铺满整个屏幕。
          用户框选的是这张图：怎么点都不会让"活弹窗"收起，因为它已印在图里。
          object-fill 让图片像素与屏幕像素一一对应，框选坐标精确落到裁剪上。
          v1.0.27：src 由 loadSnapshot 通过 ref 命令式赋值（不走 React state /
          onLoad），图片数据完全不进 JS 堆 —— 见 loadSnapshot 注释。
          加载完成（onload）后才通知后端显示遮罩，避免露出未渲染的窗口。 */}
      <img
        ref={imgRef}
        alt=""
        draggable={false}
        className="fixed inset-0 w-full h-full object-fill pointer-events-none select-none z-0"
      />

      {/* 遮罩：只在没画框时全屏遮罩（让用户感觉在截图模式），
          画框后用 box-shadow 9999px 做选区外遮罩（z-50 选区元素上），
          避免与 z-40 全屏遮罩双层叠加导致选区外接近 0.75 透明度（看着像全黑）。 */}
      {overlayBg !== 'transparent' && !activeRect && (
        <div className="fixed inset-0 pointer-events-none z-40" style={{ backgroundColor: overlayBg }} />
      )}

      {activeRect && (
        <div
          className="fixed z-50 pointer-events-auto"
          style={{
            left: activeRect.x,
            top: activeRect.y,
            width: activeRect.width,
            height: activeRect.height,
            boxShadow:
              overlayBg === 'transparent'
                ? `0 0 0 2px ${primaryColor}`
                : `0 0 0 9999px ${overlayBg}, 0 0 0 2px ${primaryColor}`,
          }}
          onPointerDown={(e) => {
            if (action || !rect) return
            // 仅跳过工具栏（缩放手柄）；内容区（textarea / 分隔线）允许长按触发拖动
            const target = e.target as HTMLElement
            if (target.closest('[data-control="true"]')) return
            // 阻止冒泡到 root（root 的 onPointerDown 会开启新截图区域，覆盖 move action）
            e.stopPropagation()
            // 文字模式 / 贴合图模式：禁用 rect 拖动（用户想选字 / 看图 / 右键图片）
            if (isViewingContent) return
            // 长按 + 拖动检测：
            //   - 250ms 内未移动超 5px → 短按，交给 textarea 处理（focus / 选字）
            //   - 250ms 后仍在按住 / 移动超 5px → 进入移动模式，移动 rect
            const startX = e.clientX
            const startY = e.clientY
            const startRect = rect
            let triggered = false
            const triggerMove = () => {
              if (triggered || action) return
              triggered = true
              setAction({
                type: 'move',
                startX,
                startY,
                rect: startRect,
              })
            }
            const longPressTimer = window.setTimeout(triggerMove, 250)
            const onMove = (ev: PointerEvent) => {
              if (triggered) return
              const dx = ev.clientX - startX
              const dy = ev.clientY - startY
              if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
                triggerMove()
              }
            }
            const onUp = () => {
              clearTimeout(longPressTimer)
              window.removeEventListener('pointermove', onMove)
              window.removeEventListener('pointerup', onUp)
            }
            window.addEventListener('pointermove', onMove)
            window.addEventListener('pointerup', onUp)
          }}
        >
          {pasteImg && !showTextResult ? (
            <div
              className="absolute inset-[1px] pointer-events-auto overflow-hidden"
              data-content="true"
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                setImgContextMenu({ x: e.clientX, y: e.clientY })
              }}
            >
              <img
                src={pasteImg}
                alt="translated"
                className="w-full h-full object-fill select-none"
                draggable={false}
              />
            </div>
          ) : null}

          {/* 贴合图右键菜单 */}
          {imgContextMenu && pasteImg && (
            <div
              className="fixed z-[200] min-w-[160px] rounded-lg border shadow-2xl overflow-hidden animate-fadeIn"
              style={{
                left: imgContextMenu.x,
                top: imgContextMenu.y,
                backgroundColor: bgColor,
                borderColor: `${primaryColor}40`,
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                onClick={async () => {
                  setImgContextMenu(null)
                  try {
                    const blob = await (await fetch(pasteImg)).blob()
                    await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })])
                    setCopied(true)
                    setTimeout(() => setCopied(false), 1500)
                  } catch (e) {
                    console.error('Copy image failed:', e)
                  }
                }}
                className="w-full px-3 py-2 text-left text-[14px] hover:bg-themed-06 transition-colors flex items-center gap-2"
                style={{ color: textColor }}
              >
                <Copy size={13} /> 复制图片
              </button>
              <button
                onClick={() => {
                  setImgContextMenu(null)
                  const link = document.createElement('a')
                  link.href = pasteImg
                  link.download = `translated-${Date.now()}.png`
                  document.body.appendChild(link)
                  link.click()
                  document.body.removeChild(link)
                }}
                className="w-full px-3 py-2 text-left text-[14px] hover:bg-themed-06 transition-colors flex items-center gap-2"
                style={{ color: textColor }}
              >
                <Download size={13} /> 保存图片
              </button>
            </div>
          )}

          {showTextResult && (originalText || translation || error) ? (
            <div
              className="absolute inset-0 bg-black/80 text-white flex flex-col pointer-events-auto"
              data-content="true"
            >
              {error ? (
                <div className="flex-1 p-4 overflow-auto">
                  <div className="text-[15px] text-red-300 leading-relaxed">{error}</div>
                </div>
              ) : (
                <>
                  {/* 原文输入区 - 可编辑；textarea 撑满整个原文区，标签浮在顶部 */}
                  <div style={{ flex: splitRatio }} className="min-h-[60px] relative overflow-hidden">
                    <span className="absolute top-2.5 left-4 z-10 text-[11px] uppercase tracking-[0.12em] text-white/55 pointer-events-none">
                      原文
                    </span>
                    <textarea
                      className="absolute inset-0 w-full h-full bg-transparent text-white/82 leading-relaxed pl-4 pr-4 pt-9 pb-2 resize-none focus:outline-none overflow-y-auto placeholder:text-white/30 select-text"
                      style={{ overscrollBehavior: 'contain', fontSize: 'var(--theme-font-size)' }}
                      value={originalText}
                      maxLength={6000}
                      onChange={(e) => setOriginalText(e.target.value)}
                      placeholder="在此编辑或输入原文..."
                      autoFocus
                      aria-label="原文编辑"
                    />
                  </div>

                  {/* 可拖动分隔线（命中区 24px，视觉条 4px，键盘可达） */}
                  <div
                    className="h-6 shrink-0 flex items-center justify-center cursor-row-resize hover:bg-blue-400/15 transition-colors"
                    role="separator"
                    aria-orientation="horizontal"
                    aria-valuenow={splitRatio}
                    aria-valuemin={15}
                    aria-valuemax={85}
                    aria-label="调整原文/译文占比"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      // 方向键步进 2%；Home/End 跳到极值；PageUp/PageDown 步进 10%
                      const step = e.key === 'PageUp' || e.key === 'PageDown' ? 10 : 2
                      if (e.key === 'ArrowUp' || e.key === 'PageUp') {
                        e.preventDefault()
                        setSplitRatio((r: number) => Math.min(85, r + step))
                      } else if (e.key === 'ArrowDown' || e.key === 'PageDown') {
                        e.preventDefault()
                        setSplitRatio((r: number) => Math.max(15, r - step))
                      } else if (e.key === 'Home') {
                        e.preventDefault()
                        setSplitRatio(15)
                      } else if (e.key === 'End') {
                        e.preventDefault()
                        setSplitRatio(85)
                      }
                    }}
                    onBlur={() => {
                      if (updateConfig) updateConfig({ textSplitRatio: splitRatioRef.current })
                    }}
                    onPointerDown={(e) => {
                      e.preventDefault()
                      const container = e.currentTarget.parentElement as HTMLElement
                      if (!container) return
                      const startY = e.clientY
                      const startH = container.clientHeight
                      const startRatio = splitRatioRef.current

                      const onMove = (ev: PointerEvent) => {
                        ev.preventDefault()
                        const delta = ev.clientY - startY
                        const next = Math.round((((startRatio / 100) * startH + delta) / startH) * 100)
                        setSplitRatio(Math.max(15, Math.min(85, next)))
                      }
                      const onUp = () => {
                        window.removeEventListener('pointermove', onMove)
                        window.removeEventListener('pointerup', onUp)
                        if (updateConfig) {
                          updateConfig({ textSplitRatio: splitRatioRef.current })
                        }
                      }
                      window.addEventListener('pointermove', onMove)
                      window.addEventListener('pointerup', onUp)
                    }}
                  >
                    <div
                      className="w-full h-1 pointer-events-none"
                      style={{ backgroundColor: 'rgba(255,255,255,0.08)' }}
                    />
                  </div>

                  {/* 译文展示区 - 只读 textarea（可全选、复制，但不能编辑） */}
                  <div style={{ flex: 100 - splitRatio }} className="min-h-[60px] flex flex-col overflow-hidden">
                    <div className="px-4 pt-2.5 pb-1 flex-shrink-0">
                      <span className="text-[11px] uppercase tracking-[0.12em] text-blue-300/80">译文</span>
                    </div>
                    <textarea
                      readOnly
                      value={translation}
                      tabIndex={-1}
                      onClick={(e) => {
                        // 阻止冒泡到 activeRect 触发长按检测 / 移动
                        e.stopPropagation()
                      }}
                      onMouseDown={(e) => e.stopPropagation()}
                      className="flex-1 w-full bg-transparent text-white/85 leading-relaxed px-4 pb-2 resize-none focus:outline-none overflow-y-auto select-text whitespace-pre-wrap"
                      style={{ overscrollBehavior: 'contain', cursor: 'text', fontSize: 'var(--theme-font-size)' }}
                      aria-label="译文（只读，可全选复制）"
                      placeholder="（无翻译结果）"
                    />
                  </div>
                </>
              )}
            </div>
          ) : null}

          {!action && rect && (
            <>
              {renderResizeHandle('nw', '-left-1.5 -top-1.5 pointer-events-auto')}
              {renderResizeHandle('ne', '-right-1.5 -top-1.5 pointer-events-auto')}
              {renderResizeHandle('sw', '-left-1.5 -bottom-1.5 pointer-events-auto')}
              {renderResizeHandle('se', '-right-1.5 -bottom-1.5 pointer-events-auto')}
              {renderResizeHandle('n', 'left-1/2 -top-1.5 -translate-x-1/2 pointer-events-auto')}
              {renderResizeHandle('s', 'left-1/2 -bottom-1.5 -translate-x-1/2 pointer-events-auto')}
              {renderResizeHandle('w', '-left-1.5 top-1/2 -translate-y-1/2 pointer-events-auto')}
              {renderResizeHandle('e', '-right-1.5 top-1/2 -translate-y-1/2 pointer-events-auto')}
            </>
          )}
        </div>
      )}

      {rect && !action && (
        <div
          data-control="true"
          className="fixed z-[60] flex flex-col gap-1.5 rounded-xl px-2 py-2 backdrop-blur-xl shadow-2xl min-w-[320px]"
          style={{
            ...(toolbarPosition || undefined),
            fontFamily: 'inherit',
            // 背景样式同步主题
            ...(bgStyle === 'gradient'
              ? {
                  background: `linear-gradient(135deg, ${bgColor}EE, ${config?.theme?.accentColor || primaryColor}CC)`,
                  border: `1px solid ${primaryColor}40`,
                }
              : {
                  backgroundColor: bgColor,
                  border: `1px solid ${primaryColor}25`,
                }),
            color: textColor,
          }}
        >
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <button
                onClick={() => {
                  setShowSourceLangList((prev) => !prev)
                  setShowTargetLangList(false)
                }}
                disabled={isProcessing}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[14px] hover:opacity-80 transition-all disabled:opacity-50 whitespace-nowrap"
                style={{ backgroundColor: `${primaryColor}12`, color: textColor }}
              >
                <span className="flex items-center gap-1.5">
                  <span
                    className="text-[12px] font-semibold px-1.5 py-0.5 rounded min-w-[20px] text-center"
                    style={{ color: `${primaryColor}CC`, backgroundColor: `${primaryColor}18` }}
                  >
                    {sourceInfo.flag}
                  </span>
                  <span>
                    {sourceLang === 'auto'
                      ? detectedLang
                        ? `检测到 ${effectiveDetectedInfo?.name}`
                        : '自动检测'
                      : sourceInfo.name}
                  </span>
                </span>
                <ChevronDown size={12} style={{ color: `${primaryColor}66` }} />
              </button>
              {showSourceLangList && (
                <div
                  className="absolute left-0 top-full mt-1 w-full max-h-64 overflow-y-auto rounded-xl p-1 shadow-2xl"
                  style={{ backgroundColor: `${bgColor}F2`, border: `1px solid ${primaryColor}25` }}
                >
                  {LANGUAGES.map((lang) => {
                    // 源 = target 是同语种翻译，置灰禁选（auto 始终可点）
                    const isDisabled = lang.code !== 'auto' && lang.code === targetLang
                    return (
                      <button
                        key={lang.code}
                        onClick={() => !isDisabled && handleSourceLangSelect(lang.code)}
                        disabled={isDisabled}
                        title={isDisabled ? '与目标语言相同' : undefined}
                        className={`w-full px-2.5 py-2 rounded-lg text-left text-[14px] ${isDisabled ? 'cursor-not-allowed' : ''}`}
                        style={
                          isDisabled
                            ? { color: `${textColor}40` }
                            : sourceLang === lang.code
                              ? { backgroundColor: `${primaryColor}22`, color: textColor, fontWeight: 500 }
                              : { color: `${textColor}BB` }
                        }
                      >
                        {lang.name}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            <span style={{ color: `${primaryColor}55` }} className="text-[14px]">
              →
            </span>
            <div className="relative flex-1">
              <button
                onClick={() => {
                  setShowTargetLangList((prev) => !prev)
                  setShowSourceLangList(false)
                }}
                disabled={isProcessing}
                className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-[14px] hover:opacity-80 transition-all disabled:opacity-50 whitespace-nowrap min-w-[100px]"
                style={{ backgroundColor: `${primaryColor}12`, color: textColor }}
              >
                <span className="flex items-center gap-1.5">
                  <span
                    className="text-[12px] font-semibold px-1.5 py-0.5 rounded min-w-[20px] text-center"
                    style={{ color: `${primaryColor}CC`, backgroundColor: `${primaryColor}18` }}
                  >
                    {targetInfo.flag}
                  </span>
                  <span>{targetInfo.name}</span>
                </span>
                <ChevronDown size={12} style={{ color: `${primaryColor}66` }} />
              </button>
              {showTargetLangList && (
                <div
                  className="absolute left-0 top-full mt-1 w-full max-h-64 overflow-y-auto rounded-xl p-1 shadow-2xl"
                  style={{ backgroundColor: `${bgColor}F2`, border: `1px solid ${primaryColor}25` }}
                >
                  {LANGUAGES.filter((lang) => lang.code !== 'auto').map((lang) => {
                    // source=auto 时不置灰任何项；source 显式选定时，与其相同的 target 置灰禁选
                    const isDisabled = sourceLang !== 'auto' && lang.code === sourceLang
                    return (
                      <button
                        key={lang.code}
                        onClick={() => !isDisabled && handleTargetLangSelect(lang.code)}
                        disabled={isDisabled}
                        title={isDisabled ? '与源语言相同' : undefined}
                        className={`w-full px-2.5 py-2 rounded-lg text-left text-[14px] ${isDisabled ? 'cursor-not-allowed' : ''}`}
                        style={
                          isDisabled
                            ? { color: `${textColor}40` }
                            : targetLang === lang.code
                              ? { backgroundColor: `${primaryColor}22`, color: textColor, fontWeight: 500 }
                              : { color: `${textColor}BB` }
                        }
                      >
                        {lang.name}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            <button
              onClick={() => handleTranslate()}
              disabled={isProcessing}
              className="px-3 py-1.5 rounded-lg text-[14px] font-medium text-white transition-all hover:opacity-90 active:scale-[0.97] disabled:opacity-50"
              style={{ backgroundColor: primaryColor }}
            >
              {isProcessing ? '翻译中...' : '翻译'}
            </button>
          </div>

          <div className="flex items-center justify-end gap-1">
            {pasteImg && (
              <>
                <button
                  onClick={() => setShowTextResult(false)}
                  className={`px-2.5 py-1 rounded-md text-[13px] transition-all`}
                  style={
                    !showTextResult
                      ? { backgroundColor: `${primaryColor}18`, color: textColor }
                      : { color: `${textColor}55` }
                  }
                >
                  贴合图
                </button>
                <button
                  onClick={() => setShowTextResult(true)}
                  className={`px-2.5 py-1 rounded-md text-[13px] transition-all`}
                  style={
                    showTextResult
                      ? { backgroundColor: `${primaryColor}18`, color: textColor }
                      : { color: `${textColor}55` }
                  }
                >
                  文字
                </button>
              </>
            )}
            {translation && !error && (
              <button
                onClick={handleCopy}
                className="px-2.5 py-1 rounded-md text-[13px] transition-all"
                style={copied ? { backgroundColor: '#22C55E18', color: '#22C55E' } : { color: `${textColor}88` }}
                title={pasteImg && !showTextResult ? '复制翻译后的图片' : '复制翻译后的文本'}
              >
                {copied ? '已复制' : pasteImg && !showTextResult ? '复制图片' : '复制'}
              </button>
            )}
            <button
              onClick={() => {
                setRect(null)
                clearResult()
              }}
              className="w-6 h-6 flex items-center justify-center rounded-md transition-colors"
              style={{ color: `${textColor}55` }}
              title="清除框选"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {!rect && !action && !isProcessing && (
        <div className="absolute top-5 left-1/2 -translate-x-1/2 flex items-center gap-2 bg-black/72 backdrop-blur-xl border border-white/10 px-4 py-1.5 rounded-xl text-[14px] text-white/85 tracking-wide shadow-xl">
          <ImageIcon size={13} className="text-blue-400" />
          拖拽选择截图区域
          <span className="text-white/40 ml-1.5 text-[13px]">ESC 取消</span>
        </div>
      )}
    </div>
  )
}

export default ScreenshotSelector
