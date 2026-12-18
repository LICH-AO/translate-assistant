// SSE（OpenAI 兼容格式）增量解析
//
// 单独成文件的原因：这是整条流式链路里最容易出错的环节 —— 网络分片会
// 随机切断 JSON、切断 \r\n、甚至切断一个汉字。把这套状态机做成无依赖的
// 纯函数，就能用 scripts/verifySseParse.mjs 直接喂刁钻分片验证。
//
// 调用约定：
//   const parser = createSseParser(onText, onApiError)
//   parser.push(chunk)   // 来一段喂一段（chunk 是已解码的文本）
//   parser.flush()       // 流结束时收尾
//   parser.text()        // 累积译文

export interface SseParser {
  push: (chunk: string) => void
  flush: () => void
  text: () => string
}

/**
 * @param onText     每收到一段正文增量就回调（参数是累积全文，不是增量）
 * @param onApiError 服务端在流内返回 error 对象时回调
 */
export function createSseParser(onText: (fullText: string) => void, onApiError: (message: string) => void): SseParser {
  let buffer = ''
  let full = ''

  const handleBlock = (block: string) => {
    for (const line of block.split('\n')) {
      const trimmed = line.trim()
      // 以 ':' 开头的是 SSE 注释（心跳），直接忽略
      if (!trimmed.startsWith('data:')) continue
      const payload = trimmed.slice(5).trim()
      if (!payload || payload === '[DONE]') continue
      try {
        const event = JSON.parse(payload)
        if (event?.error) {
          onApiError(event.error.message || '流式返回错误')
          continue
        }
        const delta = event?.choices?.[0]?.delta?.content
        if (typeof delta === 'string' && delta) {
          full += delta
          onText(full)
        }
      } catch {
        // 完整事件块里出现半截 JSON 属于异常：跳过，不让整条流崩掉
      }
    }
  }

  return {
    push(chunk: string) {
      // 每次对整段 buffer 归一化换行：\r 与 \n 可能落在两个分片里，
      // 只对新分片做 replace 会漏掉这种跨界
      buffer = (buffer + chunk).replace(/\r\n/g, '\n')
      let idx = buffer.indexOf('\n\n')
      while (idx >= 0) {
        handleBlock(buffer.slice(0, idx))
        buffer = buffer.slice(idx + 2)
        idx = buffer.indexOf('\n\n')
      }
    },
    flush() {
      if (buffer.trim()) {
        handleBlock(buffer)
        buffer = ''
      }
    },
    text() {
      return full
    },
  }
}
