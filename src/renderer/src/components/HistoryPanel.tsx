import { useState } from 'react'
import { ArrowLeft, Image as ImageIcon, Trash2, Type } from 'lucide-react'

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

interface Props {
  history: HistoryItem[]
  onSelect: (item: HistoryItem) => void
  onClear: () => void
  onClose: () => void
}

function HistoryPanel({ history, onSelect, onClear, onClose }: Props) {
  const [showConfirm, setShowConfirm] = useState(false)

  return (
    <div className="w-full h-full flex flex-col text-themed animate-fadeIn relative">
      <div className="flex items-center justify-between px-4 h-10 border-b border-themed-06 flex-shrink-0">
        <button
          onClick={onClose}
          className="flex items-center gap-2 text-themed-50 hover:text-themed-80 transition-colors"
        >
          <ArrowLeft size={13} />
          <span className="text-[14px] font-medium tracking-wide uppercase">历史记录</span>
        </button>
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-themed-30 font-mono tracking-wide">{history.length} 条</span>
          <button
            onClick={() => setShowConfirm(true)}
            className="w-7 h-7 flex items-center justify-center rounded-md text-themed-30 hover:text-red-400 hover:bg-themed-04 transition-colors"
            title="清空历史"
            aria-label="清空历史"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>

      {/* 自定义确认弹窗（窗口内、absolute 定位，不会触发主窗口失焦）
          点击遮罩关闭，点击卡片内不关闭 */}
      {showConfirm && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] animate-fadeIn"
          onClick={() => setShowConfirm(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-clear-title"
            className="mx-4 w-[320px] max-w-[calc(100%-32px)] rounded-xl border border-themed-08 bg-themed p-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3 mb-3">
              <div className="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center bg-red-500/15 text-red-400">
                <Trash2 size={15} />
              </div>
              <div className="flex-1 min-w-0">
                <div id="confirm-clear-title" className="text-[14px] font-medium text-themed mb-1">
                  清空历史记录
                </div>
                <div className="text-[13px] text-themed-50 leading-relaxed">
                  确认清空所有 {history.length} 条历史记录吗？此操作无法撤销。
                </div>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 mt-2">
              <button
                onClick={() => setShowConfirm(false)}
                className="px-3 py-1.5 rounded-md text-[13px] text-themed-60 hover:text-themed-90 hover:bg-themed-04 transition-colors"
                autoFocus
              >
                取消
              </button>
              <button
                onClick={() => {
                  setShowConfirm(false)
                  onClear()
                }}
                className="px-3 py-1.5 rounded-md text-[13px] font-medium text-white bg-red-500 hover:bg-red-600 active:scale-[0.98] transition-all"
              >
                清空
              </button>
            </div>
          </div>
        </div>
      )}

      {history.length === 0 ? (
        <div className="flex-1 flex items-center justify-center text-[13px] text-themed-30 tracking-wide">
          暂无历史记录
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-3 py-3">
          <div className="space-y-2.5">
            {history.map((item) => {
              const sourceText =
                item.type === 'image' ? item.imageOriginalText || item.sourceText || '图片翻译' : item.sourceText
              const targetText =
                item.type === 'image'
                  ? item.imageTranslatedText || item.translatedText || '暂无译文'
                  : item.translatedText

              return (
                <button
                  key={item.id}
                  onClick={() => onSelect(item)}
                  className="w-full rounded-xl border border-themed-06 bg-themed-03 hover:bg-themed-04 transition-colors text-left p-3 history-card"
                >
                  <div className="flex items-center justify-between gap-3 mb-2">
                    <div className="flex items-center gap-2 text-[12px] text-themed-40">
                      {item.type === 'image' ? <ImageIcon size={12} /> : <Type size={12} />}
                      <span>{item.type === 'image' ? '图片翻译' : '文本翻译'}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-full bg-themed-04 text-[12px] text-themed-60 font-mono">
                        {normalizeLang(item.sourceLang)}→{normalizeLang(item.targetLang)}
                      </span>
                      <span className="text-[12px] text-themed-30 font-mono">{formatTime(item.timestamp)}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-lg border border-themed-06 bg-themed-04/60 p-3 min-h-[96px]">
                      <div className="text-[11px] uppercase tracking-[0.12em] text-themed-40 mb-1.5">原文</div>
                      {item.type === 'image' && item.sourceImage && (
                        <div className="w-full h-20 rounded-md overflow-hidden border border-themed-06 bg-themed-04 mb-2">
                          <img src={item.sourceImage} alt="source" className="w-full h-full object-cover" />
                        </div>
                      )}
                      <div className="text-[14px] text-themed-85 whitespace-pre-wrap leading-relaxed line-clamp-4">
                        {sourceText || '暂无内容'}
                      </div>
                    </div>

                    <div className="rounded-lg border border-themed-06 bg-themed-04/60 p-3 min-h-[96px]">
                      <div className="text-[11px] uppercase tracking-[0.12em] text-themed-40 mb-1.5">译文</div>
                      {item.type === 'image' && item.translatedImage && (
                        <div className="w-full h-20 rounded-md overflow-hidden border border-themed-06 bg-themed-04 mb-2">
                          <img src={item.translatedImage} alt="translated" className="w-full h-full object-cover" />
                        </div>
                      )}
                      <div className="text-[14px] text-themed-90 whitespace-pre-wrap leading-relaxed line-clamp-4">
                        {targetText || '暂无内容'}
                      </div>
                    </div>
                  </div>
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function normalizeLang(code: string): string {
  const map: Record<string, string> = {
    auto: '检测',
    zh: '中',
    en: '英',
    ja: '日',
    jp: '日',
    ko: '韩',
    kor: '韩',
    fr: '法',
    fra: '法',
    de: '德',
    es: '西',
    spa: '西',
    ru: '俄',
    pt: '葡',
    it: '意',
    ar: '阿',
    ara: '阿',
    th: '泰',
    vi: '越',
    vie: '越',
  }
  return map[code] || code.toUpperCase()
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const diff = now.getTime() - timestamp

  if (diff < 60 * 1000) return '刚刚'
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / (60 * 1000))} 分钟前`
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / (60 * 60 * 1000))} 小时前`
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export default HistoryPanel
