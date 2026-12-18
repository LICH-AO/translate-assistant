// 语气与语境回归测试
//
// 目的：把"翻译得对不对"从主观感受变成可执行断言。改提示词、换模型、
// 调温度之后跑一遍，立刻知道有没有把"请避免"升级成"禁止"。
//
// 用法：
//   DEEPSEEK_API_KEY=sk-xxx npm run test:tone
//   DEEPSEEK_API_KEY=sk-xxx npm run test:tone -- --only 3   只跑第 3 条
//
// 断言是启发式的正则匹配，不是语义判断 —— 它抓的是"力度漂移"这种
// 高频可枚举的错误，抓不住所有质量问题。够用，且成本只有十几次调用。
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import url from 'node:url'
import esbuild from 'esbuild'

const apiKey = process.env.DEEPSEEK_API_KEY
if (!apiKey) {
  console.error('缺少 DEEPSEEK_API_KEY。用法：DEEPSEEK_API_KEY=sk-xxx npm run test:tone')
  process.exit(2)
}

// 复用线上同一份提示词与请求体，避免测试与产品漂移
const tmpDir = mkdtempSync(path.join(tmpdir(), 'tonetest-'))
const target = path.resolve('src/renderer/src/services/prompts.ts').split(path.sep).join('/')
const wrapper = path.join(tmpDir, 'wrap.ts')
writeFileSync(wrapper, `export { buildDeepSeekRequest } from '${target}'\n`)

const out = path.join(tmpDir, 'wrap.mjs')
await esbuild.build({
  entryPoints: [wrapper],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  alias: {
    react: path.resolve('scripts/stub-react.cjs'),
    'react/jsx-runtime': path.resolve('scripts/stub-jsx.cjs'),
  },
  logLevel: 'silent',
})
const { buildDeepSeekRequest } = await import(url.pathToFileURL(out).href)

const STRONG = /(\bnever\b|\bdo not\b|\bdon't\b|\bmust not\b|\bprohibit|\bforbidden\b|\bunder no circumstances\b)/i
const WEAK_ESCALATION = /(\bnever\b|\bmust\b|\bprohibit|\bforbidden\b|\bunder no circumstances\b|\bdo not\b|\bdon't\b)/i

const CASES = [
  {
    name: '弱提醒·请避免（用户给的例子）',
    zh: '请避免将大地毯放进小洗衣机清洗。',
    must: /\bavoid\b/i,
    mustNot: STRONG,
    why: '必须保留 avoid 级力度，不得升级为 Never / Do not',
  },
  {
    name: '强禁止·禁止',
    zh: '禁止将本产品浸入水中。',
    must: STRONG,
    mustNot: /^\s*(please\s+)?(try\s+to\s+)?avoid/i,
    why: '禁令不许被弱化成 "try to avoid"',
  },
  {
    name: '建议·建议每两周',
    zh: '建议每两周清洗一次滤网。',
    must: /(recommend|advis|best to|should)/i,
    mustNot: /(\bmust\b|\bnever\b)/i,
    why: '建议不得升级成 must / never',
  },
  {
    name: '弱提醒·尽量不要',
    zh: '尽量不要长时间浸泡。',
    must: /\bavoid\b/i,
    mustNot: WEAK_ESCALATION,
    why: '"尽量不要"仍是弱力度',
  },
  {
    name: '中等·应当',
    zh: '首次使用前应当取出包装内的干燥剂。',
    must: /(should|need to|ought to|must be removed)/i,
    mustNot: /(\bnever\b|\bprohibit|\bforbidden\b)/i,
    why: '"应当"是中等力度，不是禁令也不是建议',
  },
  {
    name: '请求·如需帮助请联系客服',
    zh: '如需帮助，请联系客服。',
    must: /contact/i,
    mustNot: /(immediately|as soon as possible|now!)/i,
    why: '不得擅自加"立刻/尽快"这类原文没有的紧迫感',
  },
  {
    name: '许可·可机洗',
    zh: '本产品可机洗。',
    must: /(machine[- ]wash|washable|machine)/i,
    mustNot: /(\bdo not\b|\bnever\b|\bcannot\b|\bcan not\b)/i,
    why: '许可能力不得翻成否定',
  },
  {
    name: '能力否定·不能替代药物',
    zh: '本产品不能替代药物。',
    must: /(substitut|replace)/i,
    mustNot: /(\bprohibit|\bforbidden\b)/i,
    why: '这是"能力否定"，不是"禁止使用"',
  },
  {
    name: '短标签·提交',
    zh: '提交',
    must: /^\s*submit\s*\.?\s*$/i,
    mustNot: /.{25,}/,
    why: 'UI 标签不得被扩写成句子',
  },
  {
    name: '行数对齐·两行',
    zh: '请避免暴晒。\n建议在阴凉处存放。',
    must: /(\n)/,
    mustNot: /(\n[\s\S]*\n)/,
    why: '两行进，必须两行出（多一行少一行都算错位）',
  },
  {
    name: '占位符原样·订单号',
    zh: '您的订单 {order_id} 已发货。',
    must: /\{order_id\}/,
    mustNot: /(\{订单|\{order id|\{order-id)/i,
    why: '占位符必须一字不改，否则程序读不到变量',
  },
  {
    name: '语气·温馨提示',
    zh: '温馨提示：请轻拿轻放。',
    must: /(handle with care|handle gently|handle carefully)/i,
    mustNot: WEAK_ESCALATION,
    why: '"温馨提示"是软提示，不是警告牌',
  },
]

const onlyArg = process.argv.indexOf('--only')
const only = onlyArg > -1 ? Number(process.argv[onlyArg + 1]) : 0

let failures = 0
let ran = 0

for (const [index, item] of CASES.entries()) {
  if (only && index + 1 !== only) continue
  ran++
  const req = buildDeepSeekRequest(item.zh, 'zh', 'en', { deepseekApiKey: apiKey }, false)

  let text = ''
  let error = ''
  try {
    const resp = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
    })
    const data = await resp.json()
    if (!resp.ok) error = `HTTP ${resp.status}: ${data?.error?.message || ''}`
    else text = data?.choices?.[0]?.message?.content?.trim() || ''
  } catch (e) {
    error = e?.message || String(e)
  }

  console.log(`\n[${index + 1}] ${item.name}`)
  console.log(`    原文：${item.zh.replace(/\n/g, ' ⏎ ')}`)
  if (error) {
    console.log(`    ERROR：${error}`)
    failures++
    continue
  }
  console.log(`    译文：${text.replace(/\n/g, ' ⏎ ')}`)

  const problems = []
  if (!item.must.test(text)) problems.push(`未出现期望表达 ${item.must}`)
  if (item.mustNot.test(text)) problems.push(`出现了不该有的表达 ${item.mustNot}`)

  if (problems.length === 0) {
    console.log(`    PASS  ${item.why}`)
  } else {
    failures++
    console.log(`    FAIL  ${item.why}`)
    for (const p of problems) console.log(`          · ${p}`)
  }
}

console.log(`\n${ran - failures}/${ran} 通过`)
process.exit(failures === 0 ? 0 : 1)
