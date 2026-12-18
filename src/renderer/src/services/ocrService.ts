// OCR 服务 - 调用图片翻译接口（按配置的厂商，默认百度 V1 SDK）
// 同时返回：原文、译文、叠加译文后的图片（paste_img）

import { imageTranslate, baiduLangToInternal } from './translationService'
import type { ApiConfig } from './translationService'
import logger from '../utils/logger'

export interface OCRResult {
  text: string
  translatedText: string
  detectedLang: string
  /** 叠加译文后的图片 base64 */
  pasteImg?: string
  /** 原图 base64（可作对比展示） */
  srcImg?: string
  /** 每段译文的坐标信息 */
  segments?: Array<{ src: string; dst: string; rect?: string }>
}

/**
 * 从图片识别并翻译 - 完整功能（含 paste_img）
 * @param apiConfig 完整 api 配置（config.api），会读取其中的 image 功能块决定厂商
 */
export async function recognizeOCRWithTranslation(
  imagePath: string,
  apiConfig: ApiConfig,
  fromLang: string = 'auto',
  toLang: string = 'zh',
): Promise<OCRResult> {
  try {
    // 读取图片并转为 base64
    const base64 = await window.electron.readImageAsBase64(imagePath)

    logger.info('ocr.image', '读取截图并准备请求图片翻译接口', {
      imagePath,
      fromLang,
      toLang,
      provider: apiConfig?.image?.current,
      base64Length: base64?.length || 0,
    })

    if (!base64 || !base64.trim()) {
      throw new Error('截图文件读取为空')
    }

    // imageTranslate 内部会按厂商做语种映射，这里传内部 code 即可
    const result = await imageTranslate(base64, fromLang, toLang, apiConfig)

    logger.info('ocr.image', '图片翻译接口处理完成', {
      detectedLang: result.from,
      targetLang: result.to,
      originalLength: result.originalText?.length || 0,
      translatedLength: result.translatedText?.length || 0,
      hasPasteImg: Boolean(result.pasteImg),
    })

    return {
      text: result.originalText,
      translatedText: result.translatedText,
      // result.from 对百度为百度语种 code，归一到内部 code；其他厂商已是内部 code（baiduLangToInternal 对未知 code 原样返回）
      detectedLang: baiduLangToInternal(result.from),
      pasteImg: result.pasteImg,
      srcImg: result.srcImg,
      segments: result.segments,
    }
  } catch (error) {
    logger.error('ocr.image', '图片翻译失败', {
      imagePath,
      error: error instanceof Error ? error.message : String(error),
    })
    console.error('OCR识别失败:', error)
    throw error
  }
}
