// 渲染进程日志模块
// 通过 IPC 把日志发到主进程，主进程按天写入日志文件

type Level = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG'

interface ElectronLogAPI {
  log: (level: Level, module: string, message: string, data?: unknown) => void
}

function getElectron(): ElectronLogAPI | null {
  if (typeof window === 'undefined') return null
  return (window as Window & { electron?: ElectronLogAPI }).electron ?? null
}

const SENSITIVE_KEY = /api[-_]?key|apikey|secret|token|password|passwd|authorization|cookie|appid|sign/i

function sanitize(data: unknown, maxLen = 512): unknown {
  if (data === null || data === undefined) return data
  if (typeof data === 'string') {
    // 截断大字符串（base64、翻译结果等），避免日志文件膨胀
    if (data.length > maxLen) {
      return data.slice(0, maxLen) + `...[truncated,total=${data.length}]`
    }
    return data
  }
  if (Array.isArray(data)) return data.map((d) => sanitize(d, maxLen))
  if (typeof data === 'object') {
    const out: Record<string, unknown> = {}
    const input = data as Record<string, unknown>
    for (const k of Object.keys(input)) {
      if (SENSITIVE_KEY.test(k)) {
        out[k] = '[redacted]'
        continue
      }
      const v = input[k]
      out[k] = sanitize(v, maxLen)
    }
    return out
  }
  return data
}

const logger = {
  info(module: string, message: string, data?: unknown) {
    const e = getElectron()
    if (e) e.log('INFO', module, message, data !== undefined ? sanitize(data) : undefined)
    console.log(`[${module}]`, message, data !== undefined ? sanitize(data) : '')
  },
  warn(module: string, message: string, data?: unknown) {
    const e = getElectron()
    if (e) e.log('WARN', module, message, data !== undefined ? sanitize(data) : undefined)
    console.warn(`[${module}]`, message, data !== undefined ? sanitize(data) : '')
  },
  error(module: string, message: string, data?: unknown) {
    const e = getElectron()
    if (e) e.log('ERROR', module, message, data !== undefined ? sanitize(data) : undefined)
    console.error(`[${module}]`, message, data !== undefined ? sanitize(data) : '')
  },
  debug(module: string, message: string, data?: unknown) {
    const e = getElectron()
    if (e) e.log('DEBUG', module, message, data !== undefined ? sanitize(data) : undefined)
    console.debug(`[${module}]`, message, data !== undefined ? sanitize(data) : '')
  },
}

export default logger
