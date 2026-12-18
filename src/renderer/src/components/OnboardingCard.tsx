import { useEffect, useState } from 'react'
import { ChevronRight, X } from 'lucide-react'

const STORAGE_KEY = 't:onboarding-v1-done'

type SlideId = 'input' | 'shortcuts' | 'screenshot'

interface Slide {
  id: SlideId
  /** 主色（按钮渐变、激活点、外圈光晕） */
  accent: string
  /** RGB 字符串，用于 rgba() 拼接 */
  rgb: string
  /** 标题 */
  title: string
  /** 副描述 */
  desc: string
  /** 底部小贴士（keycap 风格） */
  hint: string
}

const SLIDES: Slide[] = [
  {
    id: 'input',
    accent: '#4F8AFF',
    rgb: '79, 138, 255',
    title: '输入或粘贴',
    desc: '输入文字或粘贴图片，自动识别语种完成翻译。',
    hint: '使用Ctrl + V 粘贴截图直接翻译',
  },
  {
    id: 'shortcuts',
    accent: '#22C55E',
    rgb: '34, 197, 94',
    title: '快捷翻译',
    desc: '两个核心快捷键唤出窗口和截图。',
    // 实际显示在底部 hint：见下方渲染处的 slide.id === 'shortcuts' 分支
    hint: '唤出窗口  ·  截图',
  },
  {
    id: 'screenshot',
    accent: '#F97316',
    rgb: '249, 115, 22',
    title: '截图，所见即所得',
    desc: '框选屏幕上任意区域，把截取的画面复制到剪贴板或保存为图片。',
    hint: '默认快捷键  Alt + 2',
  },
]

export interface OnboardingCardProps {
  /** 唤出窗口快捷键（与 config.hotkeyShow 对齐，未传时用默认 'Ctrl + Q'） */
  hotkeyShow?: string
  /** 截图翻译快捷键（与 config.hotkeyScreenshot 对齐，未传时用默认 'Alt + 2'） */
  hotkeyScreenshot?: string
}

export function OnboardingCard(props: OnboardingCardProps = {}) {
  const { hotkeyShow = 'Ctrl+Q', hotkeyScreenshot = 'Alt+2' } = props
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState(0)
  const [direction, setDirection] = useState<'next' | 'prev'>('next')

  // 首次启动检查
  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!window.localStorage.getItem(STORAGE_KEY)) {
      const t = window.setTimeout(() => setOpen(true), 500)
      return () => window.clearTimeout(t)
    }
  }, [])

  // Esc 跳过（capture 阶段，确保优先于 App.tsx 的 keydown 监听器）
  // 注意：当前引导的遮罩是 pointer-events-none，Esc 是唯一可靠的关闭方式（点击 X / 跳过按钮也可）
  useEffect(() => {
    if (!open) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        handleClose()
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [open])

  if (!open) return null

  const slide = SLIDES[current]
  const isFirst = current === 0
  const isLast = current === SLIDES.length - 1

  function handleClose() {
    try {
      window.localStorage.setItem(STORAGE_KEY, '1')
    } catch {
      /* localStorage 不可用时忽略 */
    }
    setOpen(false)
  }

  function handleNext() {
    if (isLast) {
      handleClose()
    } else {
      setDirection('next')
      setCurrent((c) => c + 1)
    }
  }

  function handlePrev() {
    if (!isFirst) {
      setDirection('prev')
      setCurrent((c) => c - 1)
    }
  }

  function handleJump(i: number) {
    setDirection(i > current ? 'next' : 'prev')
    setCurrent(i)
  }

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center p-4 pointer-events-none"
      role="dialog"
      aria-modal="true"
      aria-label="新手引导"
    >
      {/* 遮罩：半透明 + 不阻挡鼠标点击（pointer-events-none），用户可与底层 app 交互。
          alpha 由 0.62 降到 0.18，blur 由 10px 降到 4px，仅作"轻提示"不抢戏。 */}
      <div
        className="absolute inset-0 animate-onboardBackdrop pointer-events-none"
        style={{
          background: 'rgba(0, 0, 0, 0.18)',
          backdropFilter: 'blur(4px) saturate(140%)',
          WebkitBackdropFilter: 'blur(4px) saturate(140%)',
        }}
        aria-hidden="true"
      />

      {/* 卡片：pointer-events-auto，确保内部按钮（关闭/跳过/上一步/下一步/进度点）可点击 */}
      <div
        className="relative animate-onboardIn pointer-events-auto"
        style={{
          width: 460,
          maxWidth: 'calc(100vw - 32px)',
          borderRadius: 20,
          background: 'linear-gradient(180deg, rgba(28, 28, 32, 0.96) 0%, rgba(16, 16, 20, 0.95) 100%)',
          backdropFilter: 'blur(20px) saturate(180%)',
          WebkitBackdropFilter: 'blur(20px) saturate(180%)',
          boxShadow:
            '0 24px 64px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.05) inset, 0 1px 0 rgba(255, 255, 255, 0.08) inset',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          overflow: 'hidden',
        }}
      >
        {/* 顶部装饰光晕：跟随 accent 色 */}
        <div
          aria-hidden="true"
          className="absolute -top-32 left-1/2 -translate-x-1/2 w-[420px] h-[200px] pointer-events-none"
          style={{
            background: `radial-gradient(ellipse at center, rgba(${slide.rgb}, 0.18) 0%, rgba(${slide.rgb}, 0) 65%)`,
            transition: 'background 0.5s ease',
          }}
        />

        {/* 顶部：步骤 + 关闭 */}
        <div className="relative flex items-center justify-between px-6 pt-5">
          <div
            className="text-[12px] tracking-[0.2em] uppercase font-medium"
            style={{ color: `rgba(${slide.rgb}, 0.7)` }}
          >
            {String(current + 1).padStart(2, '0')}
            <span className="opacity-40 mx-1">/</span>
            {String(SLIDES.length).padStart(2, '0')}
          </div>
          <button
            onClick={handleClose}
            className="w-7 h-7 flex items-center justify-center rounded-full text-white/30 hover:text-white hover:bg-white/[0.06] active:scale-90 transition-all duration-200"
            aria-label="关闭引导"
          >
            <X size={14} strokeWidth={2.2} />
          </button>
        </div>

        {/* 主内容区（按 current 切换 + 滑动入场） */}
        <div key={current} className={direction === 'next' ? 'animate-pageInRight' : 'animate-pageInLeft'}>
          {/* Hero SVG 区域 */}
          <div className="my-5 flex items-center justify-center" style={{ height: 200 }}>
            <HeroSVG slideId={slide.id} />
          </div>

          {/* 标题 + 描述 */}
          <div className="px-7">
            <h2
              className="text-[30px] leading-[1.15] mb-3"
              style={{
                fontFamily: '"Noto Serif SC", "Source Han Serif SC", Georgia, serif',
                fontWeight: 500,
                letterSpacing: '-0.02em',
                color: '#FFFFFF',
              }}
            >
              {slide.title}
            </h2>
            <p
              className="text-[14px] leading-[1.65]"
              style={{
                fontFamily:
                  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
                color: 'rgba(255, 255, 255, 0.62)',
                letterSpacing: '-0.005em',
              }}
            >
              {slide.desc}
            </p>

            {/* 底部 hint：keycap 风格小贴士 */}
            <div
              className="mt-5 inline-flex items-center gap-2 px-3 py-1.5 rounded-md"
              style={{
                fontFamily: '"Cascadia Code", "SF Mono", Menlo, Consolas, monospace',
                fontSize: 11.5,
                fontWeight: 500,
                color: `rgba(${slide.rgb}, 0.95)`,
                background: `rgba(${slide.rgb}, 0.08)`,
                border: `1px solid rgba(${slide.rgb}, 0.18)`,
                letterSpacing: '0.01em',
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: slide.accent, boxShadow: `0 0 8px ${slide.accent}` }}
              />
              {slide.id === 'shortcuts' ? `${hotkeyShow} 唤出窗口  ·  ${hotkeyScreenshot} 截图` : slide.hint}
            </div>
          </div>
        </div>

        {/* 底部：进度点 + 操作 */}
        <div className="flex items-center justify-between px-7 pt-7 pb-5">
          {/* 进度点 */}
          <div className="flex items-center gap-1.5">
            {SLIDES.map((s, i) => (
              <button
                key={s.id}
                onClick={() => handleJump(i)}
                className="rounded-full transition-all duration-300"
                style={{
                  width: i === current ? 26 : 8,
                  height: 8,
                  background:
                    i === current
                      ? slide.accent
                      : i < current
                        ? `rgba(${slide.rgb}, 0.4)`
                        : 'rgba(255, 255, 255, 0.13)',
                  boxShadow: i === current ? `0 0 12px rgba(${slide.rgb}, 0.5)` : 'none',
                }}
                aria-label={`跳到第 ${i + 1} 步`}
              />
            ))}
          </div>

          {/* 操作按钮 */}
          <div className="flex items-center gap-1.5">
            <button
              onClick={handleClose}
              className="text-[14px] text-white/35 hover:text-white/70 px-2.5 py-1.5 transition-colors duration-200"
            >
              跳过
            </button>
            {!isFirst && (
              <button
                onClick={handlePrev}
                className="text-[14px] text-white/55 hover:text-white px-3 py-2 rounded-lg hover:bg-white/[0.05] transition-all duration-200"
              >
                上一步
              </button>
            )}
            <button
              onClick={handleNext}
              className="text-[14px] font-medium text-white pl-3.5 pr-3 py-2 rounded-lg flex items-center gap-1 transition-all duration-200 hover:scale-[1.03] active:scale-95"
              style={{
                background: `linear-gradient(135deg, ${slide.accent} 0%, ${slide.accent}DD 100%)`,
                boxShadow: `0 4px 18px rgba(${slide.rgb}, 0.32), 0 0 0 1px rgba(${slide.rgb}, 0.3) inset`,
              }}
            >
              {isLast ? '开始使用' : '下一步'}
              <ChevronRight size={13} strokeWidth={2.6} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ──────────────────────────────────────────────────────────────────── */
/* 3 张定制 SVG 插画 —— 拒绝 stock 感，editorial + multilingual         */
/* ──────────────────────────────────────────────────────────────────── */

function HeroSVG({ slideId }: { slideId: SlideId }) {
  if (slideId === 'input') return <InputCloud />
  if (slideId === 'shortcuts') return <ShortcutKeys />
  return <ScreenshotFrame />
}

/** 卡片 1：多语种文字气泡云（"语言万花筒"） */
function InputCloud() {
  return (
    <svg viewBox="0 0 280 200" xmlns="http://www.w3.org/2000/svg" className="w-full h-full" aria-hidden="true">
      <defs>
        <radialGradient id="ic-bg" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#4F8AFF" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#4F8AFF" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="280" height="200" fill="url(#ic-bg)" />

      {/* 气泡们 —— 静态旋转由内层 g 承担，CSS float 动画作用于外层 g */}
      <g className="float-bubble" style={{ ['--delay' as never]: '0s' }}>
        <g transform="translate(24 38) rotate(-4)">
          <rect
            x="0"
            y="0"
            width="74"
            height="32"
            rx="9"
            fill="rgba(79, 138, 255, 0.12)"
            stroke="rgba(79, 138, 255, 0.45)"
            strokeWidth="1"
          />
          <text
            x="37"
            y="21"
            textAnchor="middle"
            fontSize="13.5"
            fill="#7AA8FF"
            fontWeight="500"
            fontFamily="Georgia, serif"
          >
            Hello
          </text>
        </g>
      </g>

      <g className="float-bubble-slow" style={{ ['--delay' as never]: '0.4s' }}>
        <g transform="translate(118 24) rotate(3)">
          <rect
            x="0"
            y="0"
            width="74"
            height="32"
            rx="9"
            fill="rgba(168, 85, 247, 0.12)"
            stroke="rgba(168, 85, 247, 0.45)"
            strokeWidth="1"
          />
          <text
            x="37"
            y="22"
            textAnchor="middle"
            fontSize="13.5"
            fill="#C084FC"
            fontWeight="500"
            fontFamily="Georgia, serif"
          >
            你好
          </text>
        </g>
      </g>

      <g className="float-bubble" style={{ ['--delay' as never]: '0.8s' }}>
        <g transform="translate(208 50) rotate(-2)">
          <rect
            x="0"
            y="0"
            width="58"
            height="32"
            rx="9"
            fill="rgba(34, 197, 94, 0.12)"
            stroke="rgba(34, 197, 94, 0.45)"
            strokeWidth="1"
          />
          <text
            x="29"
            y="22"
            textAnchor="middle"
            fontSize="13.5"
            fill="#4ADE80"
            fontWeight="500"
            fontFamily="Georgia, serif"
          >
            안녕
          </text>
        </g>
      </g>

      <g className="float-bubble-slow" style={{ ['--delay' as never]: '1.2s' }}>
        <g transform="translate(48 100) rotate(2)">
          <rect
            x="0"
            y="0"
            width="104"
            height="32"
            rx="9"
            fill="rgba(236, 72, 153, 0.12)"
            stroke="rgba(236, 72, 153, 0.45)"
            strokeWidth="1"
          />
          <text
            x="52"
            y="22"
            textAnchor="middle"
            fontSize="12.5"
            fill="#F472B6"
            fontWeight="500"
            fontFamily='"Noto Serif SC", serif'
          >
            こんにちは
          </text>
        </g>
      </g>

      <g className="float-bubble" style={{ ['--delay' as never]: '0.6s' }}>
        <g transform="translate(170 100) rotate(-3)">
          <rect
            x="0"
            y="0"
            width="80"
            height="32"
            rx="9"
            fill="rgba(251, 191, 36, 0.12)"
            stroke="rgba(251, 191, 36, 0.45)"
            strokeWidth="1"
          />
          <text
            x="40"
            y="22"
            textAnchor="middle"
            fontSize="13"
            fill="#FCD34D"
            fontWeight="500"
            fontFamily="Georgia, serif"
          >
            مرحبا
          </text>
        </g>
      </g>

      <g className="float-bubble-slow" style={{ ['--delay' as never]: '1.4s' }}>
        <g transform="translate(80 152) rotate(1)">
          <rect
            x="0"
            y="0"
            width="118"
            height="32"
            rx="9"
            fill="rgba(96, 165, 250, 0.12)"
            stroke="rgba(96, 165, 250, 0.45)"
            strokeWidth="1"
          />
          <text
            x="59"
            y="22"
            textAnchor="middle"
            fontSize="12.5"
            fill="#60A5FA"
            fontWeight="500"
            fontFamily="Georgia, serif"
          >
            Bonjour
          </text>
        </g>
      </g>
    </svg>
  )
}

/** 卡片 2：错落排布的键盘键帽 */
function ShortcutKeys() {
  return (
    <svg viewBox="0 0 280 200" xmlns="http://www.w3.org/2000/svg" className="w-full h-full" aria-hidden="true">
      <defs>
        <radialGradient id="sk-bg" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#22C55E" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#06B6D4" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="280" height="200" fill="url(#sk-bg)" />

      {/* 主键：高亮的 ⌃ A —— 中心位置 */}
      <g className="float-bubble" style={{ ['--delay' as never]: '0s' }}>
        <g transform="translate(108 70)">
          <rect
            x="0"
            y="0"
            width="64"
            height="64"
            rx="12"
            fill="rgba(34, 197, 94, 0.18)"
            stroke="rgba(34, 197, 94, 0.7)"
            strokeWidth="1.5"
          />
          <rect
            x="3"
            y="3"
            width="58"
            height="58"
            rx="10"
            fill="none"
            stroke="rgba(34, 197, 94, 0.25)"
            strokeWidth="0.5"
          />
          <text x="32" y="39" textAnchor="middle" fontSize="17" fill="#4ADE80" fontWeight="600" fontFamily="monospace">
            ⌃ A
          </text>
        </g>
      </g>

      {/* 副键：散落在周围 */}
      <g className="float-bubble-slow" style={{ ['--delay' as never]: '0.3s' }}>
        <g transform="translate(28 38) rotate(-6)">
          <rect
            x="0"
            y="0"
            width="50"
            height="50"
            rx="10"
            fill="rgba(255, 255, 255, 0.04)"
            stroke="rgba(255, 255, 255, 0.18)"
            strokeWidth="1"
          />
          <text
            x="25"
            y="31"
            textAnchor="middle"
            fontSize="12"
            fill="rgba(255, 255, 255, 0.75)"
            fontWeight="500"
            fontFamily="monospace"
          >
            Esc
          </text>
        </g>
      </g>

      <g className="float-bubble" style={{ ['--delay' as never]: '0.5s' }}>
        <g transform="translate(202 38) rotate(5)">
          <rect
            x="0"
            y="0"
            width="50"
            height="50"
            rx="10"
            fill="rgba(255, 255, 255, 0.04)"
            stroke="rgba(255, 255, 255, 0.18)"
            strokeWidth="1"
          />
          <text
            x="25"
            y="31"
            textAnchor="middle"
            fontSize="12"
            fill="rgba(255, 255, 255, 0.75)"
            fontWeight="500"
            fontFamily="monospace"
          >
            ⌃ Q
          </text>
        </g>
      </g>

      <g className="float-bubble-slow" style={{ ['--delay' as never]: '0.7s' }}>
        <g transform="translate(34 138) rotate(4)">
          <rect
            x="0"
            y="0"
            width="50"
            height="50"
            rx="10"
            fill="rgba(255, 255, 255, 0.04)"
            stroke="rgba(255, 255, 255, 0.18)"
            strokeWidth="1"
          />
          <text
            x="25"
            y="31"
            textAnchor="middle"
            fontSize="12"
            fill="rgba(255, 255, 255, 0.75)"
            fontWeight="500"
            fontFamily="monospace"
          >
            ⌥ 2
          </text>
        </g>
      </g>

      <g className="float-bubble" style={{ ['--delay' as never]: '0.9s' }}>
        <g transform="translate(202 138) rotate(-4)">
          <rect
            x="0"
            y="0"
            width="50"
            height="50"
            rx="10"
            fill="rgba(255, 255, 255, 0.04)"
            stroke="rgba(255, 255, 255, 0.18)"
            strokeWidth="1"
          />
          <text
            x="25"
            y="31"
            textAnchor="middle"
            fontSize="14"
            fill="rgba(255, 255,  0.75)"
            fontWeight="500"
            fontFamily="monospace"
          >
            ⌘V
          </text>
        </g>
      </g>

      {/* 中央键的辉光 */}
      <circle
        cx="140"
        cy="102"
        r="48"
        fill="none"
        stroke="rgba(34, 197, 94, 0.25)"
        strokeWidth="1"
        strokeDasharray="2 3"
        opacity="0.6"
      />
    </svg>
  )
}

/** 卡片 3：截图框 + 中英对照 + 扫描线 */
function ScreenshotFrame() {
  return (
    <svg viewBox="0 0 280 200" xmlns="http://www.w3.org/2000/svg" className="w-full h-full" aria-hidden="true">
      <defs>
        <radialGradient id="sf-bg" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#F97316" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#EC4899" stopOpacity="0" />
        </radialGradient>
        <clipPath id="sf-clip">
          <rect x="0" y="0" width="200" height="140" rx="8" />
        </clipPath>
      </defs>
      <rect width="280" height="200" fill="url(#sf-bg)" />

      {/* 截图框本体（轻微浮动） */}
      <g className="float-bubble" style={{ ['--delay' as never]: '0s' }}>
        <g transform="translate(40 30)">
          {/* 框底色（截图占位） */}
          <rect
            x="0"
            y="0"
            width="200"
            height="140"
            rx="8"
            fill="rgba(0, 0, 0, 0.28)"
            stroke="rgba(249, 115, 22, 0.5)"
            strokeWidth="1.5"
            strokeDasharray="5 4"
          />

          {/* 框内内容：原文 + 译文对照 */}
          <g clipPath="url(#sf-clip)">
            {/* 原文 */}
            <text
              x="100"
              y="48"
              textAnchor="middle"
              fontSize="11"
              fill="rgba(255, 255, 255, 0.5)"
              fontFamily="Georgia, serif"
              fontStyle="italic"
            >
              Hello, World.
            </text>

            {/* 翻译箭头 */}
            <g transform="translate(100 75)" opacity="0.65">
              <line x1="-12" y1="0" x2="12" y2="0" stroke="#F97316" strokeWidth="1.2" />
              <path
                d="M 8 -3 L 12 0 L 8 3"
                stroke="#F97316"
                strokeWidth="1.2"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </g>

            {/* 译文 */}
            <text
              x="100"
              y="100"
              textAnchor="middle"
              fontSize="15"
              fill="#F97316"
              fontWeight="500"
              fontFamily="Georgia, serif"
            >
              你好，世界。
            </text>

            {/* 扫描线 —— 在 clipPath 内横扫 */}
            <g clipPath="url(#sf-clip)">
              <line
                x1="0"
                y1="0"
                x2="0"
                y2="140"
                stroke="url(#sf-sweep)"
                strokeWidth="28"
                opacity="0.35"
                className="sweep-line"
                style={{ transformOrigin: 'center' }}
              />
            </g>
          </g>

          {/* 四角手柄（脉冲动画） */}
          <g className="corner-pulse">
            <circle cx="0" cy="0" r="5" fill="#F97316" />
          </g>
          <g className="corner-pulse" style={{ animationDelay: '0.4s' }}>
            <circle cx="200" cy="0" r="5" fill="#F97316" />
          </g>
          <g className="corner-pulse" style={{ animationDelay: '0.8s' }}>
            <circle cx="0" cy="140" r="5" fill="#F97316" />
          </g>
          <g className="corner-pulse" style={{ animationDelay: '1.2s' }}>
            <circle cx="200" cy="140" r="5" fill="#F97316" />
          </g>
        </g>
      </g>

      <defs>
        <linearGradient id="sf-sweep" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#F97316" stopOpacity="0" />
          <stop offset="50%" stopColor="#FBBF24" stopOpacity="1" />
          <stop offset="100%" stopColor="#F97316" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  )
}
