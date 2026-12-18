// 验证 sanitizeApi 的配置归一化行为（编译为 ESM + mjs，避免 CJS esbuild loader 复杂性）
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import url from 'node:url'
import esbuild from 'esbuild'

const tmpDir = mkdtempSync(path.join(tmpdir(), 'cfgtest-'))
const wrapper = path.join(tmpDir, 'wrap.ts')
const targetUseConfig = path.resolve('src/renderer/src/hooks/useConfig.tsx').split(path.sep).join('/')
writeFileSync(
  wrapper,
  `export { sanitizeApi, DEFAULT_CONFIG } from '${targetUseConfig}'
`,
)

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

const { sanitizeApi, DEFAULT_CONFIG } = await import(url.pathToFileURL(out).href)

// === 测试 1: 功能级 settings 保留（模型型号不能静默丢失）===
console.log('=== 测试 1: fn.settings[provider] 在 sanitizeApi 后保留 ===')
const api1 = {
  apiVersion: 6,
  textApiType: 'llm',
  providers: { deepseek: { deepseekApiKey: 'DSK' } },
  textGeneral: { current: 'baidu', endpoints: {} },
  textLLM: {
    current: 'deepseek',
    endpoints: { deepseek: 'https://api.deepseek.com/chat/completions' },
    settings: { deepseek: { deepseekModel: 'deepseek-v4-pro' } },
  },
  detect: { current: 'baidu', endpoints: {} },
  image: { current: 'baidu', endpoints: {} },
}
const out1 = sanitizeApi(api1)
const settingsKept = out1.textLLM.settings?.deepseek
console.log('  textLLM.settings.deepseek =', settingsKept)
const ok1 = settingsKept?.deepseekModel === 'deepseek-v4-pro'
console.log(ok1 ? '  PASS  功能级字段全部保留' : '  FAIL  有字段被静默丢了')

// === 测试 2: 百度 ?? 而非 || ===
console.log('\n=== 测试 2: 百度 appId/key 显式清空（""）后不被默认值覆盖 ===')
const api2 = {
  apiVersion: 6,
  textApiType: 'general',
  providers: { baidu: { appId: '', key: '' } },
  textGeneral: { current: 'baidu', endpoints: {} },
  textLLM: { current: 'baidu', endpoints: {} },
  detect: { current: 'baidu', endpoints: {} },
  image: { current: 'baidu', endpoints: {} },
}
const out2 = sanitizeApi(api2)
console.log('  providers.baidu =', out2.providers.baidu)
const ok2 = out2.providers.baidu.appId === '' && out2.providers.baidu.key === ''
console.log(ok2 ? '  PASS  "" 被尊重（未回填默认值）' : '  FAIL  "" 被默认值覆盖了')

// === 测试 3: 百度凭据完全缺失 → 保持为空（发布版不预填）===
console.log('\n=== 测试 3: 百度凭据完全缺失 → 保持为空（不预填）===')
const api3 = {
  apiVersion: 6,
  textApiType: 'general',
  providers: {},
  textGeneral: { current: 'baidu', endpoints: {} },
  textLLM: { current: 'baidu', endpoints: {} },
  detect: { current: 'baidu', endpoints: {} },
  image: { current: 'baidu', endpoints: {} },
}
const out3 = sanitizeApi(api3)
console.log('  providers.baidu =', out3.providers.baidu)
const ok3 = out3.providers.baidu.appId === undefined && out3.providers.baidu.key === undefined
console.log(ok3 ? '  PASS  全新安装凭据为空（无硬编码密钥）' : '  FAIL  凭据被意外预填了')

// === 测试 4: 已移除厂商的存量配置被剥离，current 回退百度 ===
// 阿里/火山/腾讯/自定义已在 v6 移除；老用户的配置必须被清理而不是让应用起不来
console.log('\n=== 测试 4: 已移除厂商（tencent/volcano/ali/custom）被剥离 ===')
const api4 = {
  apiVersion: 5,
  textApiType: 'general',
  providers: {
    tencent: { secretId: 'SID', secretKey: 'SK', tmtRegion: 'ap-guangzhou' },
    volcano: { volcAccessKeyId: 'VAK' },
    ali: { accessKeyId: 'AK' },
    custom: { apiKey: 'CK' },
    baidu: { appId: 'A', key: 'K' },
  },
  textGeneral: { current: 'tencent', endpoints: { tencent: 'https://tmt.tencentcloudapi.com' } },
  textLLM: { current: 'volcano', endpoints: { volcano: 'https://open.volcengineapi.com' } },
  detect: { current: 'ali', endpoints: {} },
  image: { current: 'custom', endpoints: {} },
}
const out4 = sanitizeApi(api4)
const removedGone = ['tencent', 'volcano', 'ali', 'custom'].every(
  (p) => out4.providers[p] === undefined && out4.textGeneral.endpoints?.[p] === undefined,
)
const currentsFellBack = ['textGeneral', 'textLLM', 'detect', 'image'].every((fn) => out4[fn].current === 'baidu')
console.log('  providers =', Object.keys(out4.providers))
console.log('  current =', ['textGeneral', 'textLLM', 'detect', 'image'].map((fn) => out4[fn].current).join(' / '))
const ok4 = removedGone && currentsFellBack && out4.apiVersion === 6
console.log(ok4 ? '  PASS  已移除厂商清理干净，current 回退 baidu，版本升到 6' : '  FAIL  有残留')

// === 测试 5: 新接入的 DeepSeek 配置被保留 ===
console.log('\n=== 测试 5: DeepSeek 凭据与 endpoint 被保留（不误剥离） ===')
const api5 = {
  apiVersion: 6,
  textApiType: 'llm',
  providers: { deepseek: { deepseekApiKey: 'DSK' } },
  textGeneral: { current: 'baidu', endpoints: {} },
  textLLM: { current: 'deepseek', endpoints: { deepseek: 'https://api.deepseek.com/chat/completions' } },
  detect: { current: 'baidu', endpoints: {} },
  image: { current: 'baidu', endpoints: {} },
}
const out5 = sanitizeApi(api5)
const ok5 =
  out5.providers.deepseek?.deepseekApiKey === 'DSK' &&
  out5.textLLM.current === 'deepseek' &&
  out5.textLLM.endpoints?.deepseek === 'https://api.deepseek.com/chat/completions'
console.log(
  ok5 ? '  PASS  DeepSeek 凭据与 endpoint 完整保留' : '  FAIL  DeepSeek 被误剥离: ' + JSON.stringify(out5.textLLM),
)

// === 测试 6: 不支持的功能组合必须回退，避免图片翻译被切到 DeepSeek ===
console.log('\n=== 测试 6: 非法能力组合（DeepSeek 用于通用/识别/图片）被修正 ===')
const api6 = {
  apiVersion: 6,
  textApiType: 'general',
  providers: { deepseek: { deepseekApiKey: 'DSK' } },
  textGeneral: { current: 'deepseek', endpoints: {} },
  textLLM: { current: 'deepseek', endpoints: {} },
  detect: { current: 'deepseek', endpoints: {} },
  image: { current: 'deepseek', endpoints: {} },
}
const out6 = sanitizeApi(api6)
const ok6 =
  out6.textGeneral.current === 'baidu' &&
  out6.detect.current === 'baidu' &&
  out6.image.current === 'baidu' &&
  out6.textLLM.current === 'deepseek'
console.log('  current =', ['textGeneral', 'textLLM', 'detect', 'image'].map((fn) => out6[fn].current).join(' / '))
console.log(ok6 ? '  PASS  不支持的功能回退百度，DeepSeek 仅保留在大模型翻译' : '  FAIL  不支持的功能组合未被修正')

// === 测试 7: 初始默认值契约 ===
console.log('\n=== 测试 7: 初始默认值（字体 16.7 / Ctrl+Q / Alt+2 / 左右分屏） ===')
const defaults = {
  hotkeyShow: DEFAULT_CONFIG.hotkeyShow,
  hotkeyScreenshot: DEFAULT_CONFIG.hotkeyScreenshot,
  fontSize: DEFAULT_CONFIG.theme.fontSize,
  opacity: DEFAULT_CONFIG.theme.opacity,
  layoutMode: DEFAULT_CONFIG.layoutMode,
}
console.log('  defaults =', defaults)
const ok7 =
  defaults.hotkeyShow === 'Ctrl+Q' &&
  defaults.hotkeyScreenshot === 'Alt+2' &&
  defaults.fontSize === 16.7 &&
  defaults.opacity === 1 &&
  defaults.layoutMode === 'horizontal'
console.log(ok7 ? '  PASS  默认值符合约定' : '  FAIL  默认值不符合约定')

const allOk = ok1 && ok2 && ok3 && ok4 && ok5 && ok6 && ok7
console.log('\n' + (allOk ? '全部通过' : '有未通过项'))
process.exit(allOk ? 0 : 1)
