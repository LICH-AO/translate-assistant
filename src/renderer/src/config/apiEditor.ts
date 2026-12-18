import { providers } from './registry'
import type { ProviderProfile } from './provider'
import type {
  ApiConfigShape,
  CredKey,
  FunctionConfig,
  FunctionKey,
  Provider,
  ProviderCreds,
  TextApiType,
} from './types'

/**
 * API 配置的领域门面。
 * 认证凭据属于“厂商”对象；endpoint 属于“厂商 × 功能”关系。
 * 因此同一厂商的 key 只保存一份，不会因为切换功能而重复填写。
 */
export class ApiConfigEditor {
  constructor(private readonly api: ApiConfigShape) {}

  static from(api: ApiConfigShape): ApiConfigEditor {
    return new ApiConfigEditor(api)
  }

  get textApiType(): TextApiType {
    return this.api.textApiType || 'general'
  }

  providerOf(fn: FunctionKey): Provider {
    return this.api[fn].current
  }

  profileOf(fn: FunctionKey, provider?: Provider): ProviderProfile {
    return providers.get(provider ?? this.providerOf(fn))
  }

  /** 返回共享认证凭据 + 当前功能参数，供表单直接绑定。 */
  credsOf(fn: FunctionKey, provider?: Provider): ProviderCreds {
    const p = provider ?? this.providerOf(fn)
    const shared = this.api.providers?.[p] || {}
    const settings = this.api[fn].settings?.[p] || {}
    const endpoint = this.endpointOf(fn, p)
    return { ...shared, ...settings, endpoint }
  }

  sharedCredsOf(provider: Provider): ProviderCreds {
    return { ...(this.api.providers?.[provider] || {}) }
  }

  /** 当前功能和厂商的功能级参数，例如 Region / 模型型号。 */
  settingsOf(fn: FunctionKey, provider?: Provider): ProviderCreds {
    const p = provider ?? this.providerOf(fn)
    return { ...(this.api[fn].settings?.[p] || {}) }
  }

  endpointOf(fn: FunctionKey, provider: Provider): string {
    const configured = this.api[fn].endpoints?.[provider]
    if (configured !== undefined) return configured
    // 兼容尚未迁移的内存对象：读取旧的按功能凭据 endpoint
    const legacy = this.api[fn][provider]?.endpoint
    return legacy !== undefined ? legacy : providers.get(provider).defaultEndpoint(fn)
  }

  isReady(fn: FunctionKey, provider?: Provider): boolean {
    return this.profileOf(fn, provider).isReady(fn, this.credsOf(fn, provider))
  }

  missingOf(fn: FunctionKey, provider?: Provider): string[] {
    const profile = this.profileOf(fn, provider)
    const creds = this.credsOf(fn, provider)
    return profile.missingRequired(fn, creds)
  }

  missingSharedOf(provider: Provider): string[] {
    const profile = providers.get(provider)
    return profile.missingSharedRequired(this.sharedCredsOf(provider))
  }

  withTextApiType(type: TextApiType): ApiConfigEditor {
    return this.patch({ textApiType: type })
  }

  /** 切换功能厂商；共享凭据始终保留，首次使用新厂商时仅创建其默认 endpoint。 */
  withProvider(fn: FunctionKey, provider: Provider): ApiConfigEditor {
    const current = this.api[fn]
    const next: FunctionConfig = { ...current, current: provider }
    const profile = providers.get(provider)
    if (!profile.supports(fn)) return this
    const nextProviders = { ...(this.api.providers || {}) }
    if (!nextProviders[provider]) {
      const defaults = profile.defaultCreds(fn)
      const { endpoint: _endpoint, ...defaultValues } = defaults
      const sharedDefaults: ProviderCreds = {}
      for (const [key, value] of Object.entries(defaultValues)) {
        if (profile.isSharedField(key) && typeof value === 'string') {
          sharedDefaults[key as CredKey] = value
        }
      }
      nextProviders[provider] = sharedDefaults
    }
    const endpoints = { ...(next.endpoints || {}) }
    if (endpoints[provider] === undefined) endpoints[provider] = profile.defaultEndpoint(fn)
    next.endpoints = endpoints

    // 功能级默认值（如 DeepSeek 的模型型号）也要落到 settings，
    // 否则用户切过来看到的是空输入框，得自己猜该填什么。
    const fnDefaults = profile.defaultCreds(fn)
    const settings = { ...(next.settings || {}) }
    const currentSettings = { ...(settings[provider] || {}) }
    for (const [key, value] of Object.entries(fnDefaults)) {
      if (
        !profile.isSharedField(key) &&
        key !== 'endpoint' &&
        typeof value === 'string' &&
        currentSettings[key as CredKey] === undefined
      ) {
        currentSettings[key as CredKey] = value
      }
    }
    if (Object.keys(currentSettings).length) settings[provider] = currentSettings
    next.settings = settings

    return this.patch({ [fn]: next, providers: nextProviders })
  }

  /** 修改厂商共享凭据；endpoint / region / 模型等特殊处理为功能级配置。 */
  withCred(fn: FunctionKey, provider: Provider, key: CredKey, value: string): ApiConfigEditor {
    if (key === 'endpoint') {
      const current = this.api[fn]
      const endpoints = { ...(current.endpoints || {}), [provider]: value }
      return this.patch({ [fn]: { ...current, endpoints } })
    }
    const profile = providers.get(provider)
    if (!profile.isSharedField(key)) {
      const current = this.api[fn]
      const settings = { ...(current.settings || {}) }
      settings[provider] = { ...(settings[provider] || {}), [key]: value }
      return this.patch({ [fn]: { ...current, settings } })
    }
    const shared = { ...(this.api.providers?.[provider] || {}), [key]: value } as ProviderCreds
    return this.patch({ providers: { ...(this.api.providers || {}), [provider]: shared } })
  }

  withDefaultEndpoint(fn: FunctionKey, provider: Provider): ApiConfigEditor {
    return this.withCred(fn, provider, 'endpoint', providers.get(provider).defaultEndpoint(fn))
  }

  /** 写厂商的 shared 凭据（写到 api.providers[provider] 顶层，不绑特定 function） */
  withSharedCred(provider: Provider, key: CredKey, value: string): ApiConfigEditor {
    const shared = { ...(this.api.providers?.[provider] || {}), [key]: value } as ProviderCreds
    return this.patch({ providers: { ...(this.api.providers || {}), [provider]: shared } })
  }

  toApi(): ApiConfigShape {
    return this.api
  }

  private patch(partial: Partial<ApiConfigShape>): ApiConfigEditor {
    return new ApiConfigEditor({ ...this.api, ...partial } as ApiConfigShape)
  }
}
