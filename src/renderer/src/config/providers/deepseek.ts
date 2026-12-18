import { field, type CredField } from '../fields'
import { ProviderProfile } from '../provider'
import type { FunctionKey } from '../types'

const ENDPOINT = 'https://api.deepseek.com/chat/completions'

/**
 * DeepSeek：OpenAI 兼容的 chat/completions，单个 Bearer Token 鉴权。
 * 只承担「大模型翻译」——通用翻译/语种识别/图片翻译仍走百度，
 * 那里的免费额度与低延迟是 DeepSeek 换不来的。
 */
export class DeepSeekProvider extends ProviderProfile {
  readonly id = 'deepseek' as const
  readonly label = 'DeepSeek'
  readonly helpUrl = 'https://platform.deepseek.com/api_keys'
  readonly capabilities: FunctionKey[] = ['textLLM']

  defaultEndpoint(_fn: FunctionKey): string {
    return ENDPOINT
  }

  fieldsFor(_fn: FunctionKey): CredField[] {
    return [
      field.endpoint('endpoint', '接口地址', { placeholder: ENDPOINT }),
      field.secret('deepseekApiKey', 'API Key', {
        placeholder: 'sk-...',
        required: true,
        copyable: true,
      }),
      field.text('deepseekModel', '模型型号', {
        placeholder: 'deepseek-flash',
        defaultValue: 'deepseek-flash',
        hint: '默认 deepseek-flash（V4.1-Flash，非思考模式，快且便宜）；可换 deepseek-v4-pro',
      }),
    ]
  }

  /** endpoint 与模型型号都不属于厂商认证凭据，按功能保存 */
  isSharedField(key: string): boolean {
    return !['endpoint', 'deepseekModel'].includes(key)
  }
}
