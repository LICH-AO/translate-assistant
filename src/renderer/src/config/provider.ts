import type { CredField } from './fields'
import type { FunctionKey, Provider, ProviderCreds } from './types'

// ============================================================
// 厂商档案：把"一个厂商"建模成对象
//
// 以前厂商的信息散落在 4 张常量表里（选项表、字段表、帮助链接表、
// 默认地址表），新增厂商要同时改多处，还容易出现"某功能下渲染出
// 用不到的字段"。现在一个厂商 = 一个 ProviderProfile 实例：
// 它支持哪些功能、每个功能要填什么、默认地址是什么，全由它自己回答。
// ============================================================
export abstract class ProviderProfile {
  abstract readonly id: Provider
  abstract readonly label: string
  /** 官方控制台地址，展示在凭据卡片底部 */
  abstract readonly helpUrl: string | undefined
  /** 该厂商支持的功能列表 */
  abstract readonly capabilities: FunctionKey[]

  supports(fn: FunctionKey): boolean {
    return this.capabilities.includes(fn)
  }

  /** 该功能下的官方默认接口地址 */
  abstract defaultEndpoint(fn: FunctionKey): string

  /**
   * 该功能下真正需要用户填写的字段。
   * 关键点：按功能裁剪 —— 通用翻译不再出现大模型密钥，
   * 大模型翻译不再出现用不到的 AK/SK。
   */
  abstract fieldsFor(fn: FunctionKey): CredField[]

  /** 哪些字段属于厂商认证，默认排除功能级 endpoint / 模型型号。 */
  isSharedField(key: string): boolean {
    return !['endpoint', 'deepseekModel'].includes(key)
  }

  /** 同一厂商的共享凭据字段，跨功能去重；功能级参数留在当前功能。 */
  sharedFields(): CredField[] {
    const seen = new Set<string>()
    const result: CredField[] = []
    for (const fn of this.capabilities) {
      for (const item of this.fieldsFor(fn)) {
        if (!this.isSharedField(item.key) || seen.has(item.key)) continue
        seen.add(item.key)
        result.push(item)
      }
    }
    return result
  }

  /** 新建配置时的初始凭据：默认地址 + 各字段默认值（如 region、模型型号） */
  defaultCreds(fn: FunctionKey): ProviderCreds {
    const creds: ProviderCreds = { endpoint: this.defaultEndpoint(fn) }
    for (const f of this.fieldsFor(fn)) {
      if (f.defaultValue !== undefined) {
        Object.assign(creds, { [f.key]: f.defaultValue })
      }
    }
    return { ...creds, ...this.prefillCreds(fn) }
  }

  /**
   * 可选的厂商预填扩展点；目前没有厂商提供预填凭据，默认返回空对象。
   * 注意：用户清空后不得回填 —— 该约束由 useConfig 的合并逻辑保证。
   */
  prefillCreds(_fn: FunctionKey): ProviderCreds {
    return {}
  }

  /** 该功能下尚未填写的必填项，返回人话提示列表；全部齐备时返回空数组 */
  missingRequired(fn: FunctionKey, creds: ProviderCreds): string[] {
    return this.fieldsFor(fn)
      .map((f) => f.validate(creds[f.key] as string | undefined))
      .filter((msg): msg is string => msg !== null)
  }

  /** 该厂商在该功能下是否可以直接使用 */
  isReady(fn: FunctionKey, creds: ProviderCreds): boolean {
    return this.supports(fn) && this.missingRequired(fn, creds).length === 0
  }

  /** 共享凭据的校验：统一检查该厂商所有可能用到的认证字段。 */
  missingSharedRequired(creds: ProviderCreds): string[] {
    const unique = new Map<string, CredField>()
    for (const item of this.sharedFields()) unique.set(item.key, item)
    return [...unique.values()]
      .map((item) => item.validate(creds[item.key] as string | undefined))
      .filter((msg): msg is string => msg !== null)
  }
}

/** 大部分厂商的能力是"全支持"，抽个基类省掉重复声明 */
export abstract class FullCapabilityProvider extends ProviderProfile {
  readonly capabilities: FunctionKey[] = ['textGeneral', 'textLLM', 'detect', 'image']
}
