import type { ApiConfig } from './translationService'
import { detectLanguage, imageTranslate, translateText } from './translationService'
import type { FunctionKey, Provider } from '../config/types'
import { PROVIDER_ORDER } from '../config/registry'

export interface ProviderSmokeResult {
  provider: Provider
  functionKey: FunctionKey
  status: 'passed' | 'failed' | 'skipped'
  message: string
  durationMs: number
  /** 翻译/识别接口拿到的一句样本输出，便于人工核对 */
  sampleOutput?: string
}

const CASES: Array<{ functionKey: FunctionKey; input: string }> = [
  { functionKey: 'textGeneral', input: 'Hello' },
  { functionKey: 'textLLM', input: 'Translate this sentence.' },
  { functionKey: 'detect', input: 'Hello' },
]

/** 一次跑通所有厂商 × 所有功能的组合。未配置凭据的组合标记为 skipped。 */
export async function runProviderSmokeTests(apiConfig: ApiConfig): Promise<ProviderSmokeResult[]> {
  const results: ProviderSmokeResult[] = []
  const providers: Provider[] = [...PROVIDER_ORDER]

  for (const provider of providers) {
    for (const item of CASES) {
      const fn = apiConfig[item.functionKey]
      if (!fn || fn.current !== provider) {
        results.push({
          provider,
          functionKey: item.functionKey,
          status: 'skipped',
          message: '该功能当前未选择此厂商',
          durationMs: 0,
        })
        continue
      }
      const single = await runSingleTest(provider, item.functionKey, item.input, apiConfig)
      results.push(single)
    }
  }
  return results
}

/** 跑通当前用户配置下、实际生效的厂商路径（每功能跑一次，共 3 次：通用/大模型/语种识别）。 */
export async function runCurrentConfigTests(apiConfig: ApiConfig): Promise<ProviderSmokeResult[]> {
  const results: ProviderSmokeResult[] = []
  for (const item of CASES) {
    const provider = apiConfig[item.functionKey].current
    const single = await runSingleTest(provider, item.functionKey, item.input, apiConfig)
    results.push(single)
  }
  return results
}

/** 单个厂商 × 单个功能的精准测试。便于在配置页点"测试此厂商"。 */
export async function runSingleTest(
  provider: Provider,
  functionKey: FunctionKey,
  input: string,
  apiConfig: ApiConfig,
): Promise<ProviderSmokeResult> {
  const started = Date.now()
  // 临时把对应功能切到此厂商；调用方需要在 UI 拿到结果后决定是否持久化。
  const overridden = overrideProviderForTest(apiConfig, functionKey, provider)
  try {
    let sampleOutput: string | undefined
    if (functionKey === 'detect') {
      const lang = await detectLanguage(input, overridden)
      sampleOutput = lang
    } else {
      // 显式指定功能：否则 translateText 会按全局开关 textApiType 走另一条路径，
      // 出现"点百度通用、实际打大模型"这种测非所测的结果。
      const resp = await translateText(input, 'en', 'zh', overridden, functionKey)
      sampleOutput = resp.translatedText
    }
    return {
      provider,
      functionKey,
      status: 'passed',
      message: '接口返回成功',
      durationMs: Date.now() - started,
      sampleOutput,
    }
  } catch (error) {
    return {
      provider,
      functionKey,
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    }
  }
}

/** 图片接口需要真实图片，不在无输入时伪造请求；调用方拿到图片后可单独测 imageTranslate。 */
export async function testImageProvider(imageBase64: string, apiConfig: ApiConfig): Promise<ProviderSmokeResult> {
  const provider = apiConfig.image.current
  const started = Date.now()
  try {
    const result = await imageTranslate(imageBase64, 'auto', 'zh', apiConfig)
    return {
      provider,
      functionKey: 'image',
      status: 'passed',
      message: '图片翻译接口返回成功',
      durationMs: Date.now() - started,
      sampleOutput: `${result.translatedText || '(无文本)'} · ${result.pasteImg ? '含合成图' : '仅文本段'}`,
    }
  } catch (error) {
    return {
      provider,
      functionKey: 'image',
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
    }
  }
}

// 内部：在不污染调用方持有的 apiConfig 的前提下，临时把指定功能切到目标厂商
function overrideProviderForTest(api: ApiConfig, fn: FunctionKey, provider: Provider): ApiConfig {
  if (api[fn].current === provider) return api
  return { ...api, [fn]: { ...api[fn], current: provider } }
}
