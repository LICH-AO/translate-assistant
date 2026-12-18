import { BaiduProvider } from './providers/baidu'
import { DeepSeekProvider } from './providers/deepseek'
import type { ProviderProfile } from './provider'
import type { FunctionKey, Provider } from './types'

/** 厂商在切换器中的排列顺序：百度 → DeepSeek */
export const PROVIDER_ORDER: Provider[] = ['baidu', 'deepseek']

/** 迁移时遇到已移除/非法厂商的兜底目标 */
export const FALLBACK_PROVIDER: Provider = 'baidu'

/**
 * 厂商注册表：按 id 或功能检索厂商档案。
 * 新增厂商只需写好 Profile 并加进下面的数组，UI 与迁移逻辑自动跟进。
 */
export class ProviderRegistry {
  private readonly map = new Map<Provider, ProviderProfile>()

  constructor(profiles: ProviderProfile[]) {
    for (const p of profiles) this.map.set(p.id, p)
  }

  get(id: Provider): ProviderProfile {
    return this.map.get(id) ?? this.map.get(FALLBACK_PROVIDER)!
  }

  has(id: string): boolean {
    return this.map.has(id as Provider)
  }

  /** 按 PROVIDER_ORDER 返回全部厂商 */
  all(): ProviderProfile[] {
    return PROVIDER_ORDER.map((id) => this.get(id)).filter((p) => this.map.has(p.id))
  }

  /** 某功能下可选的厂商（不具备该能力的自动不出现） */
  forFunction(fn: FunctionKey): ProviderProfile[] {
    return this.all().filter((p) => p.supports(fn))
  }

  /** 厂商 id 的合法集合，用于配置迁移时剥离已移除的厂商 */
  validIds(): Provider[] {
    return this.all().map((p) => p.id)
  }
}

export const providers = new ProviderRegistry([new BaiduProvider(), new DeepSeekProvider()])
