import { field, type CredField } from '../fields'
import { FullCapabilityProvider } from '../provider'
import type { FunctionKey } from '../types'

const ENDPOINTS: Record<FunctionKey, string> = {
  textGeneral: 'https://fanyi-api.baidu.com/api/trans/vip/translate',
  textLLM: 'https://fanyi-api.baidu.com/ait/api/aiTextTranslate',
  detect: 'https://fanyi-api.baidu.com/api/trans/vip/language',
  image: 'https://fanyi-api.baidu.com/api/trans/sdk/picture',
}

/** 百度翻译开放平台：appId + key 走通用/识别/图片，大模型另用 llmApiKey */
export class BaiduProvider extends FullCapabilityProvider {
  readonly id = 'baidu' as const
  readonly label = '百度'
  readonly helpUrl = 'https://api.fanyi.baidu.com/manage/developer'

  defaultEndpoint(fn: FunctionKey): string {
    return ENDPOINTS[fn]
  }

  fieldsFor(fn: FunctionKey): CredField[] {
    const endpoint = field.endpoint('endpoint', '接口地址', { placeholder: '默认百度官方地址' })
    // 大模型翻译走 Bearer Token，不需要普通密钥
    if (fn === 'textLLM') {
      return [
        endpoint,
        field.text('appId', 'APPID', { placeholder: '百度开放平台 APPID', required: true }),
        field.secret('llmApiKey', '大模型 API_KEY', {
          placeholder: '百度大模型 Bearer Token',
          required: true,
          copyable: true,
        }),
      ]
    }
    return [
      endpoint,
      field.text('appId', 'APPID', { placeholder: '百度开放平台 APPID', required: true }),
      field.secret('key', '密钥 KEY', { placeholder: '百度开放平台密钥', required: true }),
    ]
  }
}
