// DeepSeek 提示词与请求体组装
//
// 为什么单独成文件：提示词是译文质量的核心资产，需要能被
// scripts/toneRegression.mjs 直接复用做回归测试。留在 translationService.ts 里
// 就得连带打包 Tauri 传输层，测试脚本跑不起来 —— 那样测试和线上迟早漂移。
//
// 本文件不依赖任何 Tauri API，可在 Node 中直接执行。

import type { ProviderCreds } from '../config/types'

export const DEEPSEEK_DEFAULT_ENDPOINT = 'https://api.deepseek.com/chat/completions'
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-flash'

/** 内部语种 code → 提示词里的中文语种名 */
export const LANG_NAMES: Record<string, string> = {
  zh: '简体中文',
  en: '英语',
  ja: '日语',
  ko: '韩语',
  fr: '法语',
  de: '德语',
  es: '西班牙语',
  ru: '俄语',
  pt: '葡萄牙语',
  it: '意大利语',
  ar: '阿拉伯语',
  th: '泰语',
  vi: '越南语',
}

/**
 * 系统提示词的每条规则都对应一类真实翻车：
 *  - 只输出译文        → 模型爱加"以下是翻译："这类前缀
 *  - 行数对齐          → 截图分段按行拼接，行数错位会让上下文错位
 *  - 力度对齐          → "请避免"被升级成"Never"（最常见、也最伤业务的一条）
 *  - 礼貌不逐字搬运    → 中文"请"逐字译成 please，英文读起来反而奇怪
 *  - 不增不减          → 模型擅自补充主语、理由、后果
 *  - 格式保持          → UI 短标签被扩写成完整句子
 *
 * 三条对照示例是刻意放的：抽象规则告诉模型"要小心"，对照示例告诉它"往哪边小心"。
 * 模型对"错例/正例"的模仿比对规则的理解可靠得多。
 */
export const DEEPSEEK_SYSTEM_PROMPT = [
  '你是一个专业翻译引擎。只输出译文，不要解释、不要引号、不要 Markdown、不要任何前缀或后缀。',
  '',
  '必须遵守：',
  '1. 行数对齐：原文有几行，译文就有几行，逐行对应；空行保持为空行。',
  '2. 原样保留：数字、专有名词、变量占位符（{0}、%s、{name}）、URL、代码与单位。',
  '3. 力度对齐：译文的情态强度必须与原文一致，这是最容易出错的一条。',
  '   弱（建议/提醒：请避免、建议、尽量、最好）→ please avoid / try to avoid / it is best not to / it is recommended to',
  '   强（禁止/警告：禁止、严禁、切勿、不得）→ do not / must not / never',
  '   中（应当/需要）→ should / need to',
  '   既不要把弱提醒升级成禁令，也不要把禁令弱化成建议。',
  '4. 礼貌标记不逐字搬运：中文的"请"多数只是软化语气，英文未必需要 please；',
  '   但原文确实是在请求对方做事时，保留 Please。',
  '5. 不增不减：不扩写、不解释、不补充原文没有的主语、责任方、后果或理由。',
  '6. 保持原有格式：全大写标语仍全大写，短标签仍保持短标签（不要改写成完整句子）。',
  '7. 某行只有符号或无法翻译时，原样输出该行。',
  '',
  '力度对照示例（只学习映射关系，不要照抄内容）：',
  '原文：请避免将大地毯放进小洗衣机清洗。',
  '过强（错）：Never wash large rugs in a small washing machine.',
  '过弱（错）：Large rugs can be washed in a small washing machine.',
  '正确：Please avoid washing large rugs in a small washing machine.',
  '',
  '原文：禁止将本产品浸入水中。',
  '正确：Do not immerse this product in water.',
  '错误（被弱化）：Please try to avoid immersing this product in water.',
  '',
  '原文：建议每两周清洗一次滤网。',
  '正确：It is recommended to clean the filter every two weeks.',
  '错误（被强化）：You must clean the filter every two weeks.',
].join('\n')

/** 组装用户消息（把语种说清楚，模型才不会靠猜） */
export function buildDeepSeekUserPrompt(text: string, from: string, to: string): string {
  const targetName = LANG_NAMES[to] || to
  const sourceName = from && from !== 'auto' ? LANG_NAMES[from] || from : ''
  return sourceName
    ? `把下面的文本翻译成${targetName}（源语言：${sourceName}）：\n\n${text}`
    : `把下面的文本翻译成${targetName}（源语言请自动判断）：\n\n${text}`
}

/**
 * 翻译用的采样温度。
 *
 * DeepSeek 官方对翻译场景推荐 1.3，那是为了"译文更自然"；
 * 但高温度同样放大了情态漂移 —— 同一句"请避免"这次译成 avoid、
 * 下次译成 never。工具类应用优先要一致性，所以压到 0.3。
 * 如果发现译文偏生硬、过于贴原文语序，可以回到 0.7~1.0。
 */
export function defaultDeepSeekTemperature(): number {
  return 0.3
}

/** 组装 DeepSeek 请求（流式与非流式共用，避免两份提示词漂移） */
export function buildDeepSeekRequest(
  text: string,
  from: string,
  to: string,
  creds: ProviderCreds,
  stream: boolean,
  temperature: number = defaultDeepSeekTemperature(),
) {
  if (!creds.deepseekApiKey) throw new Error('请先在设置中配置 DeepSeek API Key')

  const model = creds.deepseekModel || DEEPSEEK_DEFAULT_MODEL
  const body = {
    model,
    messages: [
      { role: 'system', content: DEEPSEEK_SYSTEM_PROMPT },
      { role: 'user', content: buildDeepSeekUserPrompt(text, from, to) },
    ],
    // 翻译不需要思维链：关掉思考模式，延迟和费用都能省一大截。
    // 注意：开启思考后 temperature 会失效，下面这个稳定性参数也就不起作用了。
    thinking: { type: 'disabled' },
    temperature,
    stream,
  }

  return {
    url: creds.endpoint || DEEPSEEK_DEFAULT_ENDPOINT,
    model,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${creds.deepseekApiKey}`,
    },
    body: JSON.stringify(body),
  }
}
