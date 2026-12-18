// 配置领域模型的公共类型
// 这里是整个配置体系的"词汇表"：厂商、凭据、功能。
// 依赖方向：hooks / components → config，反向不允许。

/**
 * 支持的厂商。
 * 精简为两家：百度继续承担通用翻译、语种识别与图片翻译（快、便宜、有免费额度）；
 * DeepSeek 只承担大模型翻译（一个 Bearer Token，无需签名）。
 */
export type Provider = 'baidu' | 'deepseek'

/** 文本翻译走通用接口还是大模型接口 */
export type TextApiType = 'general' | 'llm'

/**
 * 单个厂商在某功能下的凭据。
 * 字段按厂商使用，未用到的留空 —— 各厂商真正需要哪些字段由
 * ProviderProfile.fieldsFor(fn) 声明，UI 不再硬编码。
 */
export interface ProviderCreds {
  endpoint?: string // 接口地址（用户可改，预填官方默认）
  // 百度（APPID + 密钥 + MD5 签名；大模型另用 Bearer Token）
  appId?: string
  key?: string
  llmApiKey?: string // 百度大模型 Bearer Token
  // DeepSeek（Bearer Token，OpenAI 兼容协议）
  deepseekApiKey?: string
  deepseekModel?: string // 模型型号，默认 deepseek-flash
}

export type CredKey = keyof ProviderCreds

/** 四个可独立配置的功能 */
export type FunctionKey = 'textGeneral' | 'textLLM' | 'detect' | 'image'

/** 一个功能的配置：当前厂商 + 各厂商的接口地址。凭据不再按功能重复保存。 */
export interface FunctionConfig {
  current: Provider
  /** 同一厂商可为不同功能使用不同 endpoint；API key 等凭据在 api.providers 中共享。 */
  endpoints?: Partial<Record<Provider, string>>
  /** region、模型、额外请求体等属于功能关系，不与认证凭据混在一起。 */
  settings?: Partial<Record<Provider, ProviderCreds>>
  /** 兼容 v4/v5 及更早配置读取；写回时会被迁移到 api.providers。 */
  baidu?: ProviderCreds
  deepseek?: ProviderCreds
}

/** 所有功能共享的厂商凭据：同一厂商只需填写一次。 */
export type ProviderConfigMap = Partial<Record<Provider, ProviderCreds>>

/** api 配置块的整体形状 */
export interface ApiConfigShape {
  /** schema 版本，用于迁移（当前 6） */
  apiVersion: number
  textApiType: TextApiType
  providers: ProviderConfigMap
  textGeneral: FunctionConfig
  textLLM: FunctionConfig
  detect: FunctionConfig
  image: FunctionConfig
}
