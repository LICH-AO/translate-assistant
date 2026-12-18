// 验证 pickCreds 合并优先级：legacy < shared < settings < endpoint
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import url from 'node:url'
import esbuild from 'esbuild'

const tmpDir = mkdtempSync(path.join(tmpdir(), 'pickcred-'))
// pickCreds 不导出给运行时用，但 export 了给本测试；直接引源码避免副本漂移
const target = path.resolve('src/renderer/src/services/translationService.ts').split(path.sep).join('/')
const wrapper = path.join(tmpDir, 'wrap.ts')
writeFileSync(
  wrapper,
  `export { pickCreds } from '${target}'
`,
)

const out = path.join(tmpDir, 'wrap.mjs')
await esbuild.build({
  entryPoints: [wrapper],
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: out,
  alias: { react: path.resolve('scripts/stub-react.cjs') },
  logLevel: 'silent',
})

const { pickCreds } = await import(url.pathToFileURL(out).href)

const api = {
  apiVersion: 6,
  textApiType: 'llm',
  providers: {
    deepseek: { deepseekApiKey: 'SHARED_KEY', deepseekModel: 'shared-model' },
  },
  textGeneral: { current: 'baidu' },
  textLLM: {
    current: 'deepseek',
    // v6 功能级参数写在这里（模型型号按功能独立）
    settings: { deepseek: { deepseekModel: 'settings-model' } },
    // 旧结构遗留凭据：不应覆盖 shared
    deepseek: { deepseekApiKey: 'LEGACY_KEY' },
    endpoints: { deepseek: 'https://api.deepseek.com/chat/completions' },
  },
  detect: { current: 'baidu' },
  image: { current: 'baidu' },
}

const { provider, creds } = pickCreds(api, 'textLLM')
console.log('provider =', provider)
console.log('creds =', creds)
const checks = [
  ['deepseekApiKey 来自 shared（legacy 不应覆盖 shared）', creds.deepseekApiKey === 'SHARED_KEY'],
  ['deepseekModel 来自 settings（覆盖 shared 的 shared-model）', creds.deepseekModel === 'settings-model'],
  ['endpoint 来自 endpoints', creds.endpoint === 'https://api.deepseek.com/chat/completions'],
]
let pass = 0
for (const [name, ok] of checks) {
  console.log(ok ? '  PASS  ' + name : '  FAIL  ' + name)
  if (ok) pass++
}
console.log(`\n${pass}/${checks.length}`)
process.exit(pass === checks.length ? 0 : 1)
