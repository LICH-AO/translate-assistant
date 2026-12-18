// 翻译服务 - 双厂商适配层
//
// 分工（刻意做成互补，不是冗余）：
//   - 百度：通用文本翻译（MD5 签名，毫秒级，免费额度大）、语种识别、图片翻译
//   - DeepSeek：大模型翻译（Bearer Token，chat/completions，质量与上下文理解更好）
//
// 接口地址（endpoint）全部从用户配置读取，不写死。
// 本文件负责：1) 组装请求 payload 与鉴权凭据 2) 把响应解析为统一的
// TranslateResponse / ImageTranslateResult 3) 顶层 dispatch。

import { md5, md5Bytes } from '../utils/md5'
import logger from '../utils/logger'
import { HttpError, strToBytes, tauriFetch, tauriFetchStream, uint8ArrayToBase64 } from './http'
import { createSseParser } from './sse'
import { buildDeepSeekRequest } from './prompts'
import type { ApiConfigShape, FunctionKey, Provider, ProviderCreds } from '../config/types'

// ============ 语种映射 ============

// 内部语种 code：zh/en/ja/ko/fr/de/es/ru/pt/it/ar/th/vi
export const BAIDU_LANG_MAP: Record<string, string> = {
  zh: 'zh',
  en: 'en',
  ja: 'jp',
  ko: 'kor',
  fr: 'fra',
  de: 'de',
  es: 'spa',
  ru: 'ru',
  pt: 'pt',
  it: 'it',
  ar: 'ara',
  th: 'th',
  vi: 'vie',
}
export const BAIDU_LANG_DETECT_MAP: Record<string, string> = {
  zh: 'zh',
  en: 'en',
  jp: 'ja',
  kor: 'ko',
  fra: 'fr',
  de: 'de',
  spa: 'es',
  ru: 'ru',
  pt: 'pt',
  it: 'it',
  ara: 'ar',
  th: 'th',
  vie: 'vi',
  auto: 'auto',
}
export function baiduLangToInternal(lang: string): string {
  return BAIDU_LANG_DETECT_MAP[lang] || lang
}
export function internalToBaiduLang(lang: string): string {
  if (lang === 'auto') return 'auto'
  return BAIDU_LANG_MAP[lang] || lang
}

// DeepSeek 的语种名映射与提示词统一放在 ./prompts.ts

// ============ 公共类型 ============

export interface TranslateResponse {
  translatedText: string
  phonetic?: string
  detectedSource?: string
}

export interface ImageTranslateResult {
  originalText: string
  translatedText: string
  from: string
  to: string
  pasteImg?: string
  srcImg?: string
  segments?: Array<{ src: string; dst: string; rect?: string }>
}

export type ApiConfig = ApiConfigShape

interface BaiduTextSegment {
  dst?: string
  dst_str?: string
}

interface BaiduTextResponse {
  error_code?: string | number
  error_msg?: string
  from?: string
  trans_result?: BaiduTextSegment[]
}

interface BaiduDetectResponse {
  error_code?: string | number
  error_msg?: string
  data?: { src?: string }
}

interface BaiduImageSegment {
  src?: string
  src_str?: string
  srcStr?: string
  dst?: string
  dst_str?: string
  dstStr?: string
  rect?: string
  paste_img?: string
  pasteImg?: string
  src_img?: string
  srcImg?: string
}

interface BaiduImageData {
  from?: string
  to?: string
  sumSrc?: string
  sum_src?: string
  sumDst?: string
  sum_dst?: string
  paste_img?: string
  pasteImg?: string
  src_img?: string
  srcImg?: string
  trans_result?: BaiduImageSegment[]
  content?: BaiduImageSegment[]
}

interface BaiduImageResponse {
  error_code?: string | number
  error_msg?: string
  from?: string
  to?: string
  data?: BaiduImageData
}

interface DeepSeekResponse {
  error?: { message?: string }
  model?: string
  usage?: unknown
  choices?: Array<{
    finish_reason?: string
    message?: { content?: string }
  }>
}

// 从共享厂商凭据 + 功能 endpoint 组合出请求上下文；兼容旧结构读取。
// 合并优先级（低 → 高）：遗留凭据 < 共享凭据 < 功能级 settings（模型/region）
// export 仅供 scripts/verifyPickCreds.mjs 单元测试使用
export function pickCreds(
  api: ApiConfig,
  fnKey: keyof Pick<ApiConfig, 'textGeneral' | 'textLLM' | 'detect' | 'image'>,
): { provider: Provider; creds: ProviderCreds } {
  const fn = api[fnKey]
  const provider = fn.current
  const shared = (api.providers?.[provider] || {}) as ProviderCreds
  const legacy = (fn[provider] || {}) as ProviderCreds
  // 功能级参数（模型型号等）由配置页写进 fn.settings[provider]，
  // 必须参与合并 —— 否则改了模型后请求仍用共享层默认值（静默失效）。
  const settings = (fn.settings?.[provider] || {}) as ProviderCreds
  const endpoint = fn.endpoints?.[provider] ?? legacy.endpoint
  return {
    provider,
    creds: { ...legacy, ...shared, ...settings, ...(endpoint !== undefined ? { endpoint } : {}) },
  }
}

export function isChinese(text: string): boolean {
  return /[\u4e00-\u9fa5]/.test(text)
}

// ============ 百度适配器 ============

async function baiduGeneralTranslate(
  text: string,
  from: string,
  to: string,
  creds: ProviderCreds,
): Promise<TranslateResponse> {
  if (!creds.appId || !creds.key) throw new Error('请先在设置中配置百度 APPID 和 密钥')
  const url = creds.endpoint || 'https://fanyi-api.baidu.com/api/trans/vip/translate'
  const salt = Date.now().toString()
  const sign = md5(creds.appId + text + salt + creds.key)
  const params = new URLSearchParams({ q: text, from, to, appid: creds.appId, salt, sign })

  logger.info('translate.baidu.general', '→ 请求', {
    url,
    from,
    to,
    textLength: text.length,
  })
  const startTime = Date.now()
  let data: BaiduTextResponse
  try {
    const r = await tauriFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    })
    data = r.json<BaiduTextResponse>()
  } catch (e: unknown) {
    logger.error('translate.baidu.general', '网络异常', {
      error: e instanceof Error ? e.message : String(e),
    })
    throw e
  }
  logger.info('translate.baidu.general', '← 响应', {
    cost: `${Date.now() - startTime}ms`,
    resultCount: Array.isArray(data.trans_result) ? data.trans_result.length : 0,
    detectedSource: data.from,
  })

  if (data.error_code) throw new Error(`百度翻译错误 ${data.error_code}: ${data.error_msg || ''}`)
  if (!data.trans_result || data.trans_result.length === 0) throw new Error('翻译结果为空')
  return { translatedText: data.trans_result.map((i) => i.dst).join('\n'), detectedSource: data.from }
}

async function baiduLLMTranslate(
  text: string,
  from: string,
  to: string,
  creds: ProviderCreds,
): Promise<TranslateResponse> {
  if (!creds.llmApiKey) throw new Error('请先在设置中配置百度大模型 API_KEY')
  const appId = creds.appId || ''
  const url = creds.endpoint || 'https://fanyi-api.baidu.com/ait/api/aiTextTranslate'
  const startTime = Date.now()
  logger.info('translate.baidu.llm', '→ 请求', {
    url,
    from,
    to,
    textLength: text.length,
  })
  let data: BaiduTextResponse
  try {
    const r = await tauriFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${creds.llmApiKey}` },
      body: JSON.stringify({ q: text, from, to, appid: appId }),
    })
    data = r.json<BaiduTextResponse>()
  } catch (e: unknown) {
    logger.error('translate.baidu.llm', '网络异常', {
      error: e instanceof Error ? e.message : String(e),
    })
    throw e
  }
  logger.info('translate.baidu.llm', '← 响应', {
    cost: `${Date.now() - startTime}ms`,
    resultCount: Array.isArray(data.trans_result) ? data.trans_result.length : 0,
    detectedSource: data.from,
  })
  if (data.error_code && data.error_code !== 0)
    throw new Error(`百度大模型翻译错误 ${data.error_code}: ${data.error_msg || ''}`)
  if (!data.trans_result || data.trans_result.length === 0) throw new Error('大模型翻译结果为空')
  const translatedText = data.trans_result.map((i) => i.dst || i.dst_str || '').join('\n')
  return { translatedText, detectedSource: data.from }
}

async function baiduDetect(text: string, creds: ProviderCreds): Promise<string | null> {
  if (!creds.appId || !creds.key) return null
  const url = creds.endpoint || 'https://fanyi-api.baidu.com/api/trans/vip/language'
  const salt = Date.now().toString()
  const sign = md5(creds.appId + text + salt + creds.key)
  const params = new URLSearchParams({ q: text, appid: creds.appId, salt, sign })
  logger.info('translate.baidu.detect', '→ 请求', { url, textLength: text.length })
  const startTime = Date.now()
  try {
    const r = await tauriFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    })
    const data = r.json<BaiduDetectResponse>()
    logger.info('translate.baidu.detect', '← 响应', {
      cost: `${Date.now() - startTime}ms`,
      detectedSource: data.data?.src ?? null,
    })
    if (data.error_code) {
      logger.warn('translate.baidu.detect', '百度语种识别错误', { error_code: data.error_code })
      return null
    }
    if (data.data && data.data.src) return baiduLangToInternal(data.data.src)
  } catch (error) {
    console.error('百度语种识别失败:', error)
  }
  return null
}

async function baiduImageTranslate(
  imageBase64: string,
  from: string,
  to: string,
  creds: ProviderCreds,
): Promise<ImageTranslateResult> {
  if (!creds.appId || !creds.key) throw new Error('图片翻译需要配置百度 APPID 和 密钥')
  const url = creds.endpoint || 'https://fanyi-api.baidu.com/api/trans/sdk/picture'
  const cleanBase64 = imageBase64.replace(/^data:image\/[a-zA-Z0-9+]+;base64,/, '')
  const imageBytes = Uint8Array.from(atob(cleanBase64), (c) => c.charCodeAt(0))

  const salt = Date.now().toString()
  const cuid = 'APICUID'
  const mac = 'mac'
  const imageMd5 = md5Bytes(imageBytes)
  const sign = md5Bytes(strToBytes(creds.appId + imageMd5 + salt + cuid + mac + creds.key))

  const boundary = '----TauriFormBoundary' + Math.random().toString(36).slice(2)
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  const addField = (name: string, value: string) => {
    parts.push(encoder.encode(`--${boundary}\r\n`))
    parts.push(encoder.encode(`Content-Disposition: form-data; name="${name}"\r\n\r\n`))
    parts.push(encoder.encode(value))
    parts.push(encoder.encode('\r\n'))
  }
  const addFile = (name: string, filename: string, mime: string, data: Uint8Array) => {
    parts.push(encoder.encode(`--${boundary}\r\n`))
    parts.push(encoder.encode(`Content-Disposition: form-data; name="${name}"; filename="${filename}"\r\n`))
    parts.push(encoder.encode(`Content-Type: ${mime}\r\n\r\n`))
    // 二进制直接作为 Uint8Array 推入（最后统一拼接），不走 TextEncoder
    parts.push(data)
    parts.push(encoder.encode('\r\n'))
  }
  addField('from', from)
  addField('to', to)
  addField('appid', creds.appId)
  addField('salt', salt)
  addField('cuid', cuid)
  addField('mac', mac)
  addField('version', '3')
  addField('paste', '1')
  addField('sign', sign)
  addFile('image', 'screenshot.png', 'image/png', imageBytes)
  parts.push(encoder.encode(`--${boundary}--\r\n`))

  const totalLen = parts.reduce((s, p) => s + p.length, 0)
  const body = new Uint8Array(totalLen)
  let offset = 0
  for (const p of parts) {
    body.set(p, offset)
    offset += p.length
  }

  logger.info('translate.baidu.image', '→ 请求', {
    url,
    from,
    to,
    imageBytesLength: imageBytes.length,
  })
  const startTime = Date.now()
  const r = await tauriFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    bodyBase64: uint8ArrayToBase64(body),
  })
  const data = r.json<BaiduImageResponse>()
  logger.info('translate.baidu.image', '← 响应', {
    cost: `${Date.now() - startTime}ms`,
    hasResult: Boolean(data.data),
  })
  if (data.error_code && data.error_code !== '0' && data.error_code !== 0) {
    throw new Error(`百度图片翻译错误 ${data.error_code}: ${data.error_msg || ''}`)
  }
  if (!data.data) throw new Error(`图片翻译响应缺少 data 字段: ${JSON.stringify(data).slice(0, 200)}`)
  const result = data.data
  const rawSegments: BaiduImageSegment[] = Array.isArray(result.trans_result)
    ? result.trans_result
    : Array.isArray(result.content)
      ? result.content
      : []
  const segments: Array<{ src: string; dst: string; rect?: string }> = []
  let originalText = '',
    translatedText = ''
  for (const seg of rawSegments) {
    const src = seg.src || seg.src_str || seg.srcStr || ''
    const dst = seg.dst || seg.dst_str || seg.dstStr || ''
    segments.push({ src, dst, rect: seg.rect })
    if (src) originalText += (originalText ? '\n' : '') + src
    if (dst) translatedText += (translatedText ? '\n' : '') + dst
  }
  originalText = result.sumSrc || result.sum_src || originalText
  translatedText = result.sumDst || result.sum_dst || translatedText
  const firstSeg = rawSegments.find((s) => s.paste_img || s.pasteImg || s.src_img || s.srcImg)
  return {
    originalText,
    translatedText,
    from: result.from || data.from || from,
    to: result.to || data.to || to,
    pasteImg: result.paste_img || result.pasteImg || firstSeg?.paste_img || firstSeg?.pasteImg,
    srcImg: result.src_img || result.srcImg || firstSeg?.src_img || firstSeg?.srcImg,
    segments,
  }
}

// ============ DeepSeek 适配器（chat/completions，Bearer Token） ============
// 提示词与请求体在 ./prompts.ts（与传输层解耦，便于回归脚本复用同一份提示词）

/** 剥掉模型偶尔仍会包上的 ``` 代码块围栏 */
function stripFence(text: string): string {
  const trimmed = text.trim()
  const m = trimmed.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/)
  return (m ? m[1] : trimmed).trim()
}

/** 行数错位不会报错，但会让后续上下文错位 —— 留一条日志便于排查，不打断用户 */
function warnLineMismatch(src: string, dst: string) {
  const srcLines = src.split('\n').length
  const dstLines = dst.split('\n').length
  if (srcLines > 1 && srcLines !== dstLines) {
    logger.warn('translate.deepseek.llm', '译文行数与原文不一致', { srcLines, dstLines })
  }
}

async function deepseekTranslate(
  text: string,
  from: string,
  to: string,
  creds: ProviderCreds,
): Promise<TranslateResponse> {
  const req = buildDeepSeekRequest(text, from, to, creds, false)

  logger.info('translate.deepseek.llm', '→ 请求', {
    url: req.url,
    request: { model: req.model, from, to, textLength: text.length },
  })
  const startTime = Date.now()
  let data: DeepSeekResponse
  try {
    const r = await tauriFetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
    })
    data = r.json<DeepSeekResponse>()
  } catch (e: unknown) {
    // 401/402/429 的正文里带着人能看懂的原因，别让用户只看到"HTTP 401"
    if (e instanceof HttpError && e.responseBody) {
      let apiMsg = ''
      try {
        apiMsg = JSON.parse(e.responseBody)?.error?.message || ''
      } catch {
        /* 非 JSON 正文，忽略 */
      }
      throw new Error(`DeepSeek 请求失败（HTTP ${e.status}）${apiMsg ? '：' + apiMsg : ''}`, { cause: e })
    }
    logger.error('translate.deepseek.llm', '网络异常', {
      error: e instanceof Error ? e.message : String(e),
    })
    throw e
  }
  logger.info('translate.deepseek.llm', '← 响应', {
    cost: `${Date.now() - startTime}ms`,
    model: data?.model,
    usage: data?.usage,
    finishReason: data?.choices?.[0]?.finish_reason,
  })

  if (data?.error) throw new Error(`DeepSeek 翻译错误：${data.error.message || JSON.stringify(data.error)}`)
  const choice = data?.choices?.[0]
  const content = choice?.message?.content
  if (typeof content !== 'string' || !content.trim()) {
    throw new Error(`DeepSeek 返回空译文（finish_reason: ${choice?.finish_reason || '未知'}）`)
  }

  const translatedText = stripFence(content)
  warnLineMismatch(text, translatedText)
  return { translatedText, detectedSource: from !== 'auto' ? from : undefined }
}

/**
 * 流式翻译：服务端每吐一段就回调一次（回调的是累积文本，不是增量，
 * 这样 UI 直接 setState 即可，不必自己维护拼接）。
 *
 * SSE 解析放在这里而不是 http.ts：http.ts 只负责字节到文本，
 * "事件怎么切" 属于厂商协议（OpenAI 兼容格式），该跟着适配器走。
 */
async function deepseekTranslateStream(
  text: string,
  from: string,
  to: string,
  creds: ProviderCreds,
  onDelta: (partial: string) => void,
): Promise<TranslateResponse> {
  const req = buildDeepSeekRequest(text, from, to, creds, true)

  logger.info('translate.deepseek.stream', '→ 请求', {
    url: req.url,
    request: { model: req.model, from, to, textLength: text.length },
  })
  const startTime = Date.now()

  let apiError = ''
  let firstTokenAt = 0
  let lastEmitAt = 0

  const parser = createSseParser(
    (fullText) => {
      if (!firstTokenAt) firstTokenAt = Date.now()
      // 每个 token 都 setState 会让长译文疯狂重渲染；40ms 一帧（约 25fps）肉眼已连续。
      // 最后一段不会漏：调用方在 Promise 结束后会用完整译文再写一次。
      const now = Date.now()
      if (now - lastEmitAt >= 40) {
        lastEmitAt = now
        onDelta(fullText)
      }
    },
    (message) => {
      apiError = message
    },
  )

  await tauriFetchStream(req.url, {
    method: 'POST',
    headers: req.headers,
    body: req.body,
    onChunk: (chunk) => parser.push(chunk),
  })
  // 收尾：最后一段可能没有以空行结束
  parser.flush()

  if (apiError) throw new Error(`DeepSeek 翻译错误：${apiError}`)
  const translatedText = stripFence(parser.text())
  if (!translatedText.trim()) throw new Error('DeepSeek 返回空译文（流式）')

  logger.info('translate.deepseek.stream', '← 完成', {
    cost: `${Date.now() - startTime}ms`,
    firstTokenMs: firstTokenAt ? firstTokenAt - startTime : null,
    length: translatedText.length,
  })
  warnLineMismatch(text, translatedText)
  return { translatedText, detectedSource: from !== 'auto' ? from : undefined }
}

// ============ 语种识别：本地兜底 ============

function localDetect(text: string): string {
  if (/[\u4e00-\u9fa5]/.test(text)) return 'zh'
  if (/[\u3040-\u309f\u30a0-\u30ff]/.test(text)) return 'ja'
  if (/[\uac00-\ud7af]/.test(text)) return 'ko'
  if (/[\u0400-\u04ff]/.test(text)) return 'ru'
  if (/[\u0600-\u06ff]/.test(text)) return 'ar'
  if (/[\u0e00-\u0e7f]/.test(text)) return 'th'
  return 'en'
}
export function detectLanguageLocally(text: string): string {
  return localDetect(text)
}

// ============ 公共入口：dispatch ============

export interface TranslateOptions {
  /**
   * 提供后走流式：每收到一段增量就回调一次，参数是**累积文本**（不是增量），
   * UI 直接 setState 即可。不提供则走原有的整段返回。
   */
  onDelta?: (partial: string) => void
}

export async function translateText(
  text: string,
  sourceLang: string,
  targetLang: string,
  apiConfig: ApiConfig,
  explicitFnKey?: FunctionKey,
  options?: TranslateOptions,
): Promise<TranslateResponse> {
  if (!text.trim()) return { translatedText: '' }
  if (sourceLang === targetLang && sourceLang !== 'auto') {
    return { translatedText: text, detectedSource: sourceLang }
  }

  // 走哪个功能区由调用方说了算：配置页点"测试通用/大模型"时必须测对应那条路径。
  // 不传则退回按全局开关 textApiType 推断（主流程翻译就是这么用的）。
  const fnKey: FunctionKey = explicitFnKey ?? (apiConfig.textApiType === 'llm' ? 'textLLM' : 'textGeneral')
  const useLLM = fnKey === 'textLLM'
  const { provider, creds } = pickCreds(apiConfig, fnKey)

  switch (provider) {
    case 'baidu': {
      const from = internalToBaiduLang(sourceLang)
      const to = internalToBaiduLang(targetLang)
      return useLLM
        ? await baiduLLMTranslate(text, from, to, creds)
        : await baiduGeneralTranslate(text, from, to, creds)
    }
    case 'deepseek':
      // DeepSeek 只有大模型翻译这一条路径，不受 textApiType 开关影响。
      // 调用方给了 onDelta 就走流式（首字更早出现），否则整段返回（便于自检脚本调用）。
      return options?.onDelta
        ? await deepseekTranslateStream(text, sourceLang, targetLang, creds, options.onDelta)
        : await deepseekTranslate(text, sourceLang, targetLang, creds)
    default:
      throw new Error(`不支持的翻译厂商: ${String(provider)}`)
  }
}

export async function detectLanguage(text: string, apiConfig?: ApiConfig): Promise<string> {
  if (apiConfig) {
    const { provider, creds } = pickCreds(apiConfig, 'detect')
    try {
      if (provider === 'baidu') {
        const r = await baiduDetect(text, creds)
        if (r) return r
      }
      // DeepSeek 不提供独立的语种识别接口，直接走本地字符集判断
    } catch (error) {
      console.error('语种识别失败，回退本地检测:', error)
    }
  }
  const local = localDetect(text)
  return local === 'en' && !isChinese(text) ? 'auto' : local
}

export async function imageTranslate(
  imageBase64: string,
  sourceLang: string,
  targetLang: string,
  apiConfig: ApiConfig,
): Promise<ImageTranslateResult> {
  const { provider, creds } = pickCreds(apiConfig, 'image')

  switch (provider) {
    case 'baidu':
      return await baiduImageTranslate(
        imageBase64,
        internalToBaiduLang(sourceLang),
        internalToBaiduLang(targetLang),
        creds,
      )
    default:
      throw new Error('图片翻译目前仅支持百度（需在图片翻译区选择百度并配置 APPID/密钥）')
  }
}

// 兼容旧调用入口（已弃用，新代码请用 imageTranslate）
export const baiduImageTranslateV2 = imageTranslate

// 重新导出 FunctionKey 方便外部按功能编排测试
export type { FunctionKey }
