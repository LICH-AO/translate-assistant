import type { FunctionKey } from './types'

/** 功能区的展示元数据（顺序即页面顺序） */
export interface FunctionMeta {
  key: FunctionKey
  label: string
  hint: string
}

export const FUNCTION_METAS: FunctionMeta[] = [
  {
    key: 'textGeneral',
    label: '通用文本翻译',
    hint: '常规神经机器翻译，速度快、调用便宜',
  },
  {
    key: 'textLLM',
    label: '大模型翻译',
    hint: '基于大语言模型的高质量翻译（更贴合上下文）',
  },
  {
    key: 'detect',
    label: '语种识别',
    hint: '识别输入文本的语言（部分厂商靠翻译接口反推）',
  },
  {
    key: 'image',
    label: '图片翻译',
    hint: '图片文字翻译，输出翻译后图片/文本块',
  },
]

export const FUNCTION_LABEL: Record<FunctionKey, string> = {
  textGeneral: '通用文本翻译',
  textLLM: '大模型翻译',
  detect: '语种识别',
  image: '图片翻译',
}

/** 文本翻译当前实际生效的功能区：由"接口类型"开关决定 */
export function activeTextFunctionKey(textApiType: 'general' | 'llm'): FunctionKey {
  return textApiType === 'llm' ? 'textLLM' : 'textGeneral'
}
