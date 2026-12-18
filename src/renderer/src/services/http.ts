// HTTP 与编码基础设施
//
// 桌面端没有浏览器 fetch 的自由度：翻译厂商的接口普遍没有 CORS 头，
// 所以所有请求都经 Rust 后端的 http_request 命令代理。
//
// 这个模块只提供"怎么发请求 + 怎么编码字节"，不含任何厂商的业务语义。
// 百度的 MD5 签名与响应解析在 translationService.ts 里。
//
// 两条通道：
//   tauriFetch       —— 常规请求，等响应收完一次性返回（百度接口用这条）
//   tauriFetchStream —— SSE 流式请求，逐块回调（DeepSeek 大模型翻译用这条）
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

/** 后端 http_request 返回的原始载荷 */
interface RawHttpResponse {
  status: number
  ok: boolean
  headers: Record<string, string>
  body: string
}

/**
 * 请求失败的统一错误类型。
 *
 * 关键设计：携带 status 与响应体。以前所有失败都是一句 "HTTP 请求失败: ..."，
 * 401（密钥错）和 429（配额耗尽）长得一模一样，用户无从判断该改密码还是该充钱。
 */
export class HttpError extends Error {
  readonly status: number
  readonly responseBody: string
  readonly kind: 'network' | 'http'

  constructor(message: string, options: { status: number; body?: string; kind: 'network' | 'http' }) {
    super(message)
    this.name = 'HttpError'
    this.status = options.status
    this.responseBody = options.body ?? ''
    this.kind = options.kind
  }

  /** 是否为网络层失败（连不上、超时、DNS），与服务端返回错误码区分开 */
  get isNetworkError(): boolean {
    return this.kind === 'network'
  }
}

/** 成功响应：body 是原始文本，json() 做一次惰性解析 */
export interface HttpResponse {
  readonly ok: true
  readonly status: number
  readonly headers: Record<string, string>
  readonly body: string
  /** 解析为 JSON；响应体不是合法 JSON 时抛出带片段的中文错误 */
  json<T = unknown>(): T
}

export interface HttpRequestOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
  /** 二进制请求体（图片 multiform-data），以 base64 传递避免 UTF-8 破坏字节 */
  bodyBase64?: string
}

/**
 * 经 Rust 代理发起 HTTP 请求。
 *
 * 约定：
 *  - 网络层失败 / 非 2xx → 抛 HttpError（带 status 与响应体，供上层分类）
 *  - 2xx → 返回 HttpResponse。注意厂商常在 200 里返回业务错误码（如 error_code），
 *    那属于业务语义，由各厂商适配器解析，不在这里判定。
 */
export async function tauriFetch(url: string, options: HttpRequestOptions = {}): Promise<HttpResponse> {
  let raw: RawHttpResponse
  try {
    raw = await invoke<RawHttpResponse>('http_request', {
      url,
      method: options.method || 'GET',
      headers: options.headers || {},
      body: options.body ?? null,
      bodyBase64: options.bodyBase64 ?? null,
    })
  } catch (e) {
    // invoke 被拒绝 = 请求根本没到达服务端（连不上 / DNS / 超时 / TLS）
    const msg = typeof e === 'string' ? e : (e as Error)?.message || String(e)
    throw new HttpError(msg, { status: 0, kind: 'network' })
  }

  if (!raw.ok) {
    throw new HttpError(`服务端返回 HTTP ${raw.status}`, {
      status: raw.status,
      body: raw.body,
      kind: 'http',
    })
  }

  // 用箭头函数避免 TS 把 this 推断成 HttpResponse | PromiseLike<HttpResponse>；
  // 在返回的 plain object 上没法靠 this 参数声明绕过。
  const response = {
    ok: true,
    status: raw.status,
    headers: raw.headers || {},
    body: raw.body,
    json<T = unknown>(): T {
      try {
        return JSON.parse(response.body) as T
      } catch {
        const snippet = response.body.slice(0, 200).replace(/\s+/g, ' ').trim()
        throw new Error(`响应不是合法 JSON（HTTP ${raw.status}）：${snippet || '空响应体'}`)
      }
    },
  } as HttpResponse
  return response
}

// ============ 流式请求（SSE） ============

/** base64 → 原始字节；atob 出来的是 latin1 字符串，逐字符取码点即可还原 */
function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

export interface StreamRequestOptions {
  method?: string
  headers?: Record<string, string>
  body?: string
  /** 增量解码后的文本（已在 UTF-8 边界上切好，可直接拼接） */
  onChunk: (text: string) => void
  /** 响应头到达时回调一次 */
  onStatus?: (status: number) => void
}

/**
 * 经 Rust 代理发起 SSE 流式请求。
 *
 * 分片以 base64 传回，这里用 TextDecoder(stream: true) 增量解码 ——
 * 汉字跨分片时不会变成乱码。
 *
 * 非 2xx：正文不交给 onChunk，而是收集起来以 HttpError 抛出，
 * 这样上层可以复用现成的错误分类（余额不足 / 密钥无效 / 限流）。
 */
export async function tauriFetchStream(url: string, options: StreamRequestOptions): Promise<void> {
  const id = `stream-${Date.now()}-${Math.random().toString(36).slice(2)}`
  const decoder = new TextDecoder('utf-8')

  let status = 0
  let errorBody = ''
  let streamError = ''
  let settled = false
  let resolveDone: () => void = () => {}

  // 状态码事件理论上先于数据块到达，但两个事件是异步分发的。
  // 在状态未知时先把文本攒着，避免把 402 的错误正文当成译文喷到界面上。
  let queued = ''
  const acceptText = (text: string) => {
    if (status >= 300) errorBody += text
    else options.onChunk(text)
  }
  const drainQueue = () => {
    if (!queued) return
    const text = queued
    queued = ''
    acceptText(text)
  }

  // 后端命令在整条流读完才返回，事件可能先到 —— 先挂监听再发请求。
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const finish = () => {
    if (settled) return
    settled = true
    resolveDone()
  }

  const unlisteners: UnlistenFn[] = []
  unlisteners.push(
    await listen<{ id: string; b64: string }>('http-stream-chunk', (event) => {
      if (event.payload.id !== id) return
      let text: string
      try {
        text = decoder.decode(base64ToBytes(event.payload.b64), { stream: true })
      } catch {
        return // 单个分片解不出来不该打断整条流
      }
      if (!text) return
      if (status === 0) queued += text
      else acceptText(text)
    }),
  )
  unlisteners.push(
    await listen<{ id: string; status: number }>('http-stream-status', (event) => {
      if (event.payload.id !== id) return
      status = event.payload.status
      options.onStatus?.(status)
      drainQueue()
    }),
  )
  unlisteners.push(
    await listen<{ id: string; message: string }>('http-stream-error', (event) => {
      if (event.payload.id !== id) return
      streamError = event.payload.message
      finish()
    }),
  )
  unlisteners.push(
    await listen<{ id: string }>('http-stream-done', (event) => {
      if (event.payload.id !== id) return
      // 极端情况：状态事件丢了，但数据已经收到了。按 200 处理，
      // 总比把已经收下的译文整段丢掉强。
      if (status === 0) {
        status = 200
        drainQueue()
      }
      finish()
    }),
  )

  // 后端请求本身有 120s 超时；前端再多留 10s 兜底。必须和 invoke 一起 race，
  // 否则 invoke 永不返回时单独 finish(done) 并不能解除 await。
  let guard: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<never>((_, reject) => {
    guard = setTimeout(() => {
      reject(new HttpError('翻译请求超时，请稍后重试', { status, kind: 'network' }))
    }, 130_000)
  })

  try {
    const invokePromise = invoke('http_request_stream', {
      id,
      url,
      method: options.method || 'POST',
      headers: options.headers || {},
      body: options.body ?? null,
    })
    await Promise.race([
      (async () => {
        await invokePromise
        await done
      })(),
      timeout,
    ])
  } catch (e) {
    if (e instanceof HttpError) throw e
    const msg = typeof e === 'string' ? e : (e as Error)?.message || String(e)
    throw new HttpError(msg, { status, body: errorBody, kind: 'network' })
  } finally {
    if (guard !== null) clearTimeout(guard)
    for (const un of unlisteners) un()
  }

  if (streamError) {
    throw new HttpError(streamError, { status, body: errorBody, kind: 'network' })
  }
  if (status >= 300) {
    let apiMsg = ''
    try {
      apiMsg = JSON.parse(errorBody)?.error?.message || ''
    } catch {
      /* 非 JSON 正文 */
    }
    throw new HttpError(`服务端返回 HTTP ${status}${apiMsg ? '：' + apiMsg : ''}`, {
      status,
      body: errorBody,
      kind: 'http',
    })
  }
}

// ============ 字节与编码工具 ============

export function strToBytes(s: string): Uint8Array {
  return new TextEncoder().encode(s)
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}
