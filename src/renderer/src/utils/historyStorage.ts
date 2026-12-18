const HISTORY_KEY = 'translation_history'
const MAX_HISTORY = 20

// 单调递增 id：Date.now() 在同毫秒连续两条翻译时会碰撞（React key 重复）。
// 组合时间戳 + 进程内计数器，跨重启靠时间戳部分保持趋势唯一。
let idCounter = 0
export function nextHistoryId(): string {
  return `${Date.now()}-${++idCounter}`
}

export interface HistoryItem {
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

export function getHistory(): HistoryItem[] {
  try {
    const data = localStorage.getItem(HISTORY_KEY)
    if (!data) return []
    return JSON.parse(data)
  } catch (error) {
    console.error('Failed to read history:', error)
    return []
  }
}

// 写入 localStorage；超配额（QuotaExceededError）返回 false，由调用方降级重试
function persist(items: HistoryItem[]): boolean {
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(items))
    return true
  } catch {
    return false
  }
}

/** 去掉条目里体积最大的图片 base64 字段（保留文本内容） */
function stripImages(items: HistoryItem[]): HistoryItem[] {
  return items.map(({ sourceImage: _sourceImage, translatedImage: _translatedImage, ...rest }) => rest)
}

export function addHistory(item: HistoryItem): HistoryItem[] {
  try {
    const history = getHistory()
    const filtered = history.filter((h) => {
      if ((h.type || 'text') !== (item.type || 'text')) return true
      if ((item.type || 'text') === 'image') {
        return h.sourceImage !== item.sourceImage || h.translatedImage !== item.translatedImage
      }
      return h.sourceText !== item.sourceText || h.translatedText !== item.translatedText
    })
    // Add new item at the beginning
    filtered.unshift(item)
    // Limit to MAX_HISTORY
    let limited = filtered.slice(0, MAX_HISTORY)
    if (persist(limited)) return limited

    // localStorage 超配额（带图片的历史一条可达数 MB）：
    // 逐级降级，保证「纯文本历史」永远能存 —— 之前直接静默吞掉 QuotaExceededError，
    // 爆一次之后连纯文本历史都永远存不上了。
    // 1) 从最旧的开始逐条淘汰，直到能存下
    while (limited.length > 1) {
      limited = limited.slice(0, limited.length - 1)
      if (persist(limited)) return limited
    }
    // 2) 还不行：丢弃所有条目的图片字段（只保留文本）
    const stripped = stripImages(limited)
    if (persist(stripped)) return stripped
    // 3) 最后手段：只存本条的文本部分
    const lastResort = stripImages([item])
    persist(lastResort)
    return lastResort
  } catch (error) {
    console.error('Failed to save history:', error)
    return [item]
  }
}

export function clearHistory(): void {
  try {
    localStorage.removeItem(HISTORY_KEY)
  } catch (error) {
    console.error('Failed to clear history:', error)
  }
}
