// 渲染层纯函数回归：请求闸门、主题不透明度与颜色混合
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import url from 'node:url'
import esbuild from 'esbuild'

const tmpDir = mkdtempSync(path.join(tmpdir(), 'renderer-utils-'))
const wrapper = path.join(tmpDir, 'wrap.ts')
const p = (name) => path.resolve(name).split(path.sep).join('/')
writeFileSync(
  wrapper,
  [
    `export { RequestGate } from '${p('src/renderer/src/utils/requestGate.ts')}'`,
    `export { buildThemeBackground, buildElevatedBackground } from '${p('src/renderer/src/utils/theme.ts')}'`,
    `export { mixHex } from '${p('src/renderer/src/utils/color.ts')}'`,
    `export { clampSliderValue, snapSliderValue, sliderRatio, pointerSliderValue, stepSliderValue } from '${p('src/renderer/src/utils/slider.ts')}'`,
  ].join('\n'),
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

const {
  RequestGate,
  buildThemeBackground,
  buildElevatedBackground,
  mixHex,
  clampSliderValue,
  snapSliderValue,
  sliderRatio,
  pointerSliderValue,
  stepSliderValue,
} = await import(url.pathToFileURL(out).href)

let failed = 0
function check(name, condition, detail = '') {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}  ${name}${!condition && detail ? ` — ${detail}` : ''}`)
  if (!condition) failed += 1
}

console.log('=== 测试 1: RequestGate 请求归属 ===')
const gate = new RequestGate()
const oldToken = gate.begin()
const newToken = gate.begin()
check('后发请求使旧令牌失效', !gate.isCurrent(oldToken) && gate.isCurrent(newToken))
gate.invalidate()
check('取消操作使当前令牌失效', !gate.isCurrent(newToken))

console.log('\n=== 测试 2: 颜色混合 ===')
check('等量黑白混合为 #808080', mixHex('#000000', '#ffffff', 0.5) === '#808080')
check(
  '权重越界会夹到 0~1',
  mixHex('#123456', '#ffffff', 2) === '#ffffff' && mixHex('#123456', '#ffffff', -1) === '#123456',
)

console.log('\n=== 测试 3: 100% 不透明度下渐变背景完全不透 ===')
for (const [name, bg, accent] of [
  ['柔光', '#FFE4EC', '#9575CD'],
  ['自然', '#E8EDE5', '#B5C9A7'],
]) {
  const css = buildThemeBackground('gradient', bg, accent, 1)
  const alphas = [...css.matchAll(/rgba\([^)]*,\s*([0-9.]+)\)/g)].map((m) => Number(m[1]))
  check(`${name}: 两个渐变色标 alpha 都是 1`, alphas.length === 2 && alphas.every((a) => a === 1), css)
  const half = buildThemeBackground('gradient', bg, accent, 0.5)
  const halfAlphas = [...half.matchAll(/rgba\([^)]*,\s*([0-9.]+)\)/g)].map((m) => Number(m[1]))
  check(`${name}: 50% 时两个色标都按 0.5 变透明`, halfAlphas.length === 2 && halfAlphas.every((a) => a === 0.5), half)
}
check('纯色 100% 完全不透明', buildThemeBackground('solid', '#ffffff', '#000000', 1).endsWith(',1)'))
check('elevated 背景恒为完全不透明（不随窗口不透明度变化）', buildElevatedBackground('#FFE4EC').endsWith(', 1)'))
check(
  '30% 窗口背景只改变背景 alpha',
  buildThemeBackground('solid', '#ffffff', '#000000', 0.3) === 'rgba(255,255,255,0.3)',
)

console.log('\n=== 测试 4: 滑条数值、1% 步进与端点 ===')
check('不透明度最低精确为 30%', snapSliderValue(0, 0.3, 1, 0.01) === 0.3)
check('低于 30% 的旧值被夹到 30%', snapSliderValue(0.1, 0.3, 1, 0.01) === 0.3)
check('旧残值 0.997 吸附到精确 100%', snapSliderValue(0.997, 0.3, 1, 0.01) === 1)
check('超过最大值被夹到 100%', snapSliderValue(1.2, 0.3, 1, 0.01) === 1)
check('不透明度按 1% 步进', Math.abs(snapSliderValue(0.555, 0.3, 1, 0.01) - 0.56) < 1e-9)
check('字体大小按 0.1px 步进（16.74 → 16.7）', snapSliderValue(16.74, 11, 35, 0.1) === 16.7)
check('字体大小端点可达（35）', snapSliderValue(40, 11, 35, 0.1) === 35)
check('16.7px 是可表示的步进值', snapSliderValue(16.7, 11, 35, 0.1) === 16.7)
check('sliderRatio 在两端为 0/1', sliderRatio(0.3, 0.3, 1) === 0 && sliderRatio(1, 0.3, 1) === 1)
check('指针在轨道最左得到最小值', pointerSliderValue(100, 100, 100, 0, 0.3, 1, 0.01) === 0.3)
check('指针在轨道最右得到最大值', pointerSliderValue(200, 100, 100, 0, 0.3, 1, 0.01) === 1)
check('抓取偏移不会改变滑块位置', Math.abs(pointerSliderValue(156, 100, 100, 6, 0.3, 1, 0.01) - 0.65) < 1e-9)
check('方向键按步进增减', stepSliderValue(16.7, 1, 11, 35, 0.1) === 16.8)
check('键盘可到达并锁在最大值', stepSliderValue(1, 10, 0.3, 1, 0.01) === 1)
check('键盘向下不会低于最小值', stepSliderValue(0.3, -10, 0.3, 1, 0.01) === 0.3)
check('滑轨宽度非法时不更新值', pointerSliderValue(120, 100, 0, 0, 0.3, 1, 0.01) === null)
check('clampSliderValue 处理非法输入', clampSliderValue(Number.NaN, 0.3, 1) === 0.3)

console.log('\n' + (failed === 0 ? '全部通过' : `${failed} 项未通过`))
process.exit(failed === 0 ? 0 : 1)
