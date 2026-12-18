// 验证 SSE 增量解析：分片切断 JSON、\r\n 跨界、一包多事件、错误事件、收尾
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import url from 'node:url'
import esbuild from 'esbuild'

const tmpDir = mkdtempSync(path.join(tmpdir(), 'ssetest-'))
const target = path.resolve('src/renderer/src/services/sse.ts').split(path.sep).join('/')
const wrapper = path.join(tmpDir, 'wrap.ts')
writeFileSync(
  wrapper,
  `export { createSseParser } from '${target}'
`,
)

const out = path.join(tmpDir, 'wrap.mjs')
await esbuild.build({
  entryPoints: [wrapper],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  logLevel: 'silent',
})

const { createSseParser } = await import(url.pathToFileURL(out).href)

const ev = (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`
let failures = 0
const check = (name, ok, detail = '') => {
  console.log(ok ? `  PASS  ${name}` : `  FAIL  ${name}${detail ? ' — ' + detail : ''}`)
  if (!ok) failures++
}

// 1) 正常两段
console.log('=== 测试 1: 连续两个事件 ===')
{
  const parser = createSseParser(
    () => {},
    () => {},
  )
  parser.push(ev('你好'))
  parser.push(ev('世界'))
  parser.flush()
  check('累积为「你好世界」', parser.text() === '你好世界', parser.text())
}

// 2) 在每个字节位置切开，模拟网络分片
console.log('\n=== 测试 2: 事件被切在任意位置（穷举所有切点）===')
{
  const whole = ev('中文') + ev('翻译') + '[DONE]\n\n'
  const expected = '中文翻译'
  let allOk = true
  for (let i = 1; i < whole.length; i++) {
    const parser = createSseParser(
      () => {},
      () => {},
    )
    parser.push(whole.slice(0, i))
    parser.push(whole.slice(i))
    parser.flush()
    if (parser.text() !== expected) {
      allOk = false
      console.log(`   切点 ${i} 失败，得到「${parser.text()}」`)
      break
    }
  }
  check(`${whole.length - 1} 个切点全部还原正确`, allOk)
}

// 3) 逐字符喂入（最恶劣的分片方式）
console.log('\n=== 测试 3: 一次只喂一个字符 ===')
{
  const parser = createSseParser(
    () => {},
    () => {},
  )
  for (const ch of ev('逐字') + ev('喂入')) parser.push(ch)
  parser.flush()
  check('累积为「逐字喂入」', parser.text() === '逐字喂入', parser.text())
}

// 4) \r\n 跨界
console.log('\n=== 测试 4: CRLF 且 \\r 与 \\n 落在两个分片 ===')
{
  const crlf = ev('换行').replace(/\n/g, '\r\n')
  const parser = createSseParser(
    () => {},
    () => {},
  )
  const cut = crlf.indexOf('\r\n')
  parser.push(crlf.slice(0, cut + 1)) // 以 \r 结尾
  parser.push(crlf.slice(cut + 1)) // 以 \n 开头
  parser.flush()
  check('CRLF 跨界仍能解析', parser.text() === '换行', parser.text())
}

// 5) 一包多事件 + 注释心跳 + [DONE]
console.log('\n=== 测试 5: 注释行、多事件同包、[DONE] 被忽略 ===')
{
  const parser = createSseParser(
    () => {},
    () => {},
  )
  parser.push(': keep-alive\n\n' + ev('甲') + ev('乙') + 'data: [DONE]\n\n')
  parser.flush()
  check('注释与 [DONE] 不污染译文', parser.text() === '甲乙', parser.text())
}

// 6) 流内 error 对象
console.log('\n=== 测试 6: 流内返回 error 时触发 onApiError ===')
{
  let err = ''
  const parser = createSseParser(
    () => {},
    (m) => {
      err = m
    },
  )
  parser.push('data: {"error":{"message":"Insufficient Balance"}}\n\n')
  parser.flush()
  check('捕获错误信息', err === 'Insufficient Balance', err || '(空)')
  check('错误事件不产出译文', parser.text() === '', parser.text())
}

// 7) 最后一段没有空行结尾
console.log('\n=== 测试 7: 末段缺少空行分隔符，flush 后仍可取到 ===')
{
  const parser = createSseParser(
    () => {},
    () => {},
  )
  parser.push('data: {"choices":[{"delta":{"content":"收尾"}}]}')
  check('push 后暂未产出', parser.text() === '')
  parser.flush()
  check('flush 后补齐', parser.text() === '收尾', parser.text())
}

// 8) 非法 JSON 不应中断整条流
console.log('\n=== 测试 8: 坏事件不影响后续事件 ===')
{
  const parser = createSseParser(
    () => {},
    () => {},
  )
  parser.push('data: {不是JSON\n\n' + ev('正常'))
  parser.flush()
  check('坏事件被跳过，后续正常', parser.text() === '正常', parser.text())
}

console.log('\n' + (failures === 0 ? '全部通过' : `${failures} 项未通过`))
process.exit(failures === 0 ? 0 : 1)
