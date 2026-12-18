// 错误分类：把厂商/网络抛出的原始错误翻译成用户能看懂、并且知道下一步做什么的提示。
//
// 背景：适配器抛出的错误形如
//   "Error: 百度翻译错误 54003: 访问频率受限\n  at async performTranslate (App.tsx:452)"
// 直接展示给用户，既看不懂也解决不了任何问题。
//
// 约定：本模块只做"翻译"，不做重试 / 不修改配置。

import { HttpError } from './http'

export type ErrorKind =
  | 'credentials' // 密钥错 / 未授权
  | 'signature' // 签名计算不匹配
  | 'quota' // 限流 / 余额不足 / 欠费
  | 'network' // 连不上
  | 'service' // 厂商侧故障
  | 'config' // 用户还没填配置
  | 'unsupported' // 该厂商不支持此能力
  | 'unknown'

export interface FriendlyError {
  kind: ErrorKind
  /** 一句话结论，用于界面标题 */
  title: string
  /** 具体说明 */
  message: string
  /** 建议动作（有则展示） */
  action?: string
  /** 原始错误，供"复制详情"排查，不直接展示给用户 */
  raw: string
}

/** 取错误的原始文本，兼容 Error / 字符串 / 未知类型 */
function rawTextOf(error: unknown): string {
  if (error instanceof Error) return error.message || String(error)
  if (typeof error === 'string') return error
  return String(error ?? '')
}

/**
 * 已知错误码 → 人话。
 * 顺序敏感：越具体的模式放前面（先匹配具体 code，再匹配泛化关键词）。
 */
interface ErrorHint {
  pattern: RegExp
  kind: ErrorKind
  title: string
  message: string
  action?: string
}

const HINTS: ErrorHint[] = [
  // ---------- 百度 ----------
  {
    pattern: /52003|未授权用户|90107|认证未通过/,
    kind: 'credentials',
    title: '百度账号未通过认证',
    message: 'APPID 或密钥不正确，也可能是该应用尚未通过开发者认证。',
    action: '前往百度翻译开放平台检查应用状态与密钥',
  },
  {
    pattern: /54001|签名错误/,
    kind: 'signature',
    title: '百度签名校验失败',
    message: '通常是密钥填写错误，或复制时混入了空格。',
    action: '重新复制密钥并粘贴，注意去掉首尾空格',
  },
  {
    pattern: /54003|54005|访问频率受限|请求过于频繁/,
    kind: 'quota',
    title: '百度接口调用过于频繁',
    message: '已触发百度翻译的 QPS 限制。',
    action: '稍等几秒再试；标准版免费额度为 1 QPS',
  },
  {
    pattern: /54004|余额不足/,
    kind: 'quota',
    title: '百度账户余额不足',
    message: '账户免费额度已用完或余额不足。',
    action: '前往百度翻译开放平台充值或等待额度重置',
  },
  {
    pattern: /58000|客户端IP非法/,
    kind: 'credentials',
    title: '百度拒绝了当前 IP',
    message: '该应用设置了 IP 白名单，当前网络不在其中。',
    action: '在控制台把本机 IP 加入白名单，或清空白名单限制',
  },
  {
    pattern: /58002|服务已关闭/,
    kind: 'service',
    title: '百度翻译服务已关闭',
    message: '该应用的服务被停用。',
    action: '前往控制台重新开通服务',
  },
  {
    pattern: /52001|请求超时/,
    kind: 'network',
    title: '百度接口请求超时',
    message: '网络较慢或百度服务响应超时。',
    action: '检查网络后重试',
  },

  {
    pattern: /UnsupportedOperation|不支持的|暂未实现/,
    kind: 'unsupported',
    title: '该厂商不支持此功能',
    message: '当前选择的厂商没有开通这项能力。',
    action: '在设置中为此功能换一个厂商',
  },

  // ---------- DeepSeek ----------
  {
    pattern: /Authentication Fails|invalid api key|DeepSeek 请求失败（HTTP 401）/i,
    kind: 'credentials',
    title: 'DeepSeek API Key 无效',
    message: 'API Key 不正确、已被删除，或复制时混入了空格。',
    action: '前往 platform.deepseek.com/api_keys 重新生成并粘贴',
  },
  {
    pattern: /Insufficient Balance|余额不足|DeepSeek 请求失败（HTTP 402）/,
    kind: 'quota',
    title: 'DeepSeek 余额不足',
    message: '账户余额已用尽，请求被拒绝。',
    action: '前往 DeepSeek 开放平台充值后重试',
  },
  {
    pattern: /Rate Limit|rate_limit|Too Many Requests|DeepSeek 请求失败（HTTP 429）/i,
    kind: 'quota',
    title: 'DeepSeek 触发限流',
    message: '请求频率超过账号配额。',
    action: '稍等片刻再试',
  },
  {
    pattern: /Model Not Exist|model.*not.*(exist|found)|Invalid model/i,
    kind: 'config',
    title: 'DeepSeek 模型型号不正确',
    message: '当前填写的模型型号不被支持。',
    action: '把模型型号改回 deepseek-flash',
  },
  {
    pattern: /DeepSeek 返回空译文/,
    kind: 'service',
    title: 'DeepSeek 返回了空译文',
    message: '模型没有输出内容，通常是输入过长被截断或触发了内容过滤。',
    action: '把原文拆短一些后重试',
  },

  // ---------- 通用配置缺失（各适配器自抛的提示）----------
  {
    pattern: /请先在设置中配置|请先填写|未填写/,
    kind: 'config',
    title: '还缺几项配置',
    message: '该厂商的必要凭据尚未填写完整。',
    action: '打开设置 → API，补全凭据',
  },
  {
    pattern: /暂未实现|不支持的翻译厂商/,
    kind: 'unsupported',
    title: '该厂商不支持此功能',
    message: '当前组合暂未实现。',
    action: '在设置中为此功能换一个厂商',
  },
  {
    pattern: /响应不是合法 JSON|Unexpected token|JSON\.parse/,
    kind: 'service',
    title: '返回内容无法解析',
    message: '厂商返回了非预期内容（常见于接口地址填错，返回了 HTML 页面）。',
    action: '检查该功能的接口地址是否正确',
  },
]

/** 按 HTTP 状态码归类（优先于文本匹配，更可靠） */
function classifyByStatus(status: number, raw: string): FriendlyError | null {
  if (status === 401 || status === 403) {
    return {
      kind: 'credentials',
      title: '密钥不被接受',
      message: '厂商拒绝了这次请求（HTTP ' + status + '），通常是密钥错误、过期或未授权。',
      action: '检查该厂商的密钥是否填写正确',
      raw,
    }
  }
  if (status === 429) {
    return {
      kind: 'quota',
      title: '调用太频繁了',
      message: '已触发厂商的限流（HTTP 429）。',
      action: '稍等片刻再试',
      raw,
    }
  }
  if (status >= 500) {
    return {
      kind: 'service',
      title: '厂商服务暂时不可用',
      message: '厂商服务端返回错误（HTTP ' + status + '），不是本机配置问题。',
      action: '稍后重试；若持续失败可查看厂商服务状态页',
      raw,
    }
  }
  if (status === 404) {
    return {
      kind: 'config',
      title: '接口地址不存在',
      message: '请求的地址返回 404，多半是接口地址填写有误。',
      action: '在设置中点击地址右侧的恢复默认按钮',
      raw,
    }
  }
  return null
}

/**
 * 把任意抛出的错误转为可展示的友好提示。
 *
 * 判定顺序：
 *  1. HttpError 且是网络层失败 → network
 *  2. HttpError 且状态码可归类 → 按状态码
 *  3. 错误文本命中已知错误码表 → 对应的人话
 *  4. 兜底 → unknown（仍保留原始信息供复制排查）
 */
export function classifyError(error: unknown): FriendlyError {
  const raw = rawTextOf(error)

  if (error instanceof HttpError) {
    if (error.isNetworkError) {
      return {
        kind: 'network',
        title: '连不上服务器',
        message: '请求没有到达厂商服务端，通常是网络断开、代理拦截或域名无法解析。',
        action: '检查网络连接；若在办公网络下，确认允许访问该厂商域名',
        raw: raw || error.responseBody || '无详细信息',
      }
    }
    const byStatus = classifyByStatus(error.status, raw)
    // 状态码归类后，再用文本匹配看能否给出更具体的厂商提示
    if (byStatus) {
      const hint = HINTS.find((h) => h.pattern.test(raw) || h.pattern.test(error.responseBody))
      if (hint) {
        return {
          kind: hint.kind,
          title: hint.title,
          message: hint.message,
          action: hint.action,
          raw,
        }
      }
      return byStatus
    }
  }

  const hint = HINTS.find((h) => h.pattern.test(raw))
  if (hint) {
    return {
      kind: hint.kind,
      title: hint.title,
      message: hint.message,
      action: hint.action,
      raw,
    }
  }

  return {
    kind: 'unknown',
    title: '翻译失败',
    // 不把整段 stack 甩给用户，只保留首行有效信息
    message: raw.split('\n')[0]?.trim() || '发生了未知错误。',
    action: '可复制详情以便排查',
    raw,
  }
}

/**
 * 把友好错误渲染成纯文本块，用于塞进译文区这类只接受字符串的展示位。
 * 只保留"结论 + 原因 + 建议"，原始 stack 一律不进入界面。
 */
export function formatFriendlyError(e: FriendlyError): string {
  const lines = [`⚠ ${e.title}`, '', e.message]
  if (e.action) lines.push('', `→ ${e.action}`)
  lines.push('', '（完整错误已写入应用日志，可在设置页测试接口时查看详情）')
  return lines.join('\n')
}

/** 供 UI 决定配色 */
export const ERROR_KIND_COLOR: Record<ErrorKind, string> = {
  credentials: '#E8912D',
  signature: '#E8912D',
  quota: '#D4703F',
  network: '#5B8DEF',
  service: '#8A8F98',
  config: '#B07CE0',
  unsupported: '#8A8F98',
  unknown: '#C4473C',
}
