#!/usr/bin/env node
/**
 * 绿色版打包脚本 — 输出单文件 exe，免安装、免注册表、双击即用。
 *
 * 流程：
 *   1. 校验 Node / Cargo / Tauri CLI
 *   2. 增量判断：源码未变则跳过 cargo build（节省 5-10 分钟）
 *   3. 调用 `tauri build --no-bundle`：编译 Rust + 嵌入前端资源 + 跳过 NSIS
 *   4. 把 23MB 的 translate-assistant.exe 拷到 dist/，重命名为"翻译助手_v版本.exe"
 *   5. 计算 SHA256、写 manifest、打开 dist 目录
 *
 * 前提（README 里要写清楚）：
 *   - Windows 10 1809+ / Windows 11 自带 Edge WebView2（默认就有）
 *   - 旧版 Windows 需要手动装 WebView2 Runtime（Microsoft 官方免费 100MB）
 *
 * 用法：
 *   npm run build:portable                            # 默认：检测增量、build、整理
 *   node scripts/build-portable.mjs --rebuild         # 强制重新编译（即使源码没变）
 *   node scripts/build-portable.mjs --skip-build      # 跳过编译，只整理已有产物
 *   node scripts/build-portable.mjs --dist build/v1   # 输出到 build/v1/ 而不是 dist/
 *
 * Rust 构建缓存优先级：--target-dir > 环境变量 CARGO_TARGET_DIR > src-tauri/target。
 * 推荐把缓存放到项目外，避免几 GB 的编译产物留在仓库里：
 *   npm run build:portable -- --target-dir D:\T-BuildCache\translate-assistant-target
 *   # 只把 exe 输出到项目根目录：
 *   npm run build:portable -- --target-dir D:\T-BuildCache\translate-assistant-target --dist . --exe-only --no-open
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  statSync,
  readdirSync,
  unlinkSync,
} from 'node:fs'
import { join, dirname, resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
// ============ 配置（读 tauri.conf.json，零硬编码）============

const tauriConf = JSON.parse(readFileSync(join(ROOT, 'src-tauri/tauri.conf.json'), 'utf8'))
const cargoToml = readFileSync(join(ROOT, 'src-tauri/Cargo.toml'), 'utf8')
const productName = tauriConf.productName // "翻译助手"
const version = tauriConf.version // "1.0.0"

// Tauri 2 的 binary 名来自 Cargo.toml 的 [package].name（kebab-case）
const cargoNameMatch = cargoToml.match(/^name\s*=\s*"([^"]+)"/m)
if (!cargoNameMatch) throw new Error('Cargo.toml 找不到 [package].name')
const binaryName = cargoNameMatch[1] // "translate-assistant"

// Windows 下 cargo build 的产物是 <name>.exe（不带版本号）。
// 实际路径在 main() 里按 --target-dir / CARGO_TARGET_DIR 解析后覆盖。
let rustTargetDir = join(ROOT, 'src-tauri', 'target')
let sourceExe = join(rustTargetDir, 'release', `${binaryName}.exe`)
// dist 目录在 main() 里根据 CLI 参数（--dist）决定，避免顶层依赖于未声明的变量
let distDir, outputExe, manifestPath

// ============ 工具 ============

function log(step, msg) {
  console.log(`[${step}] ${msg}`)
}

function step(name) {
  return {
    info: (msg) => log(name, msg),
    ok: (msg) => console.log(`  \x1b[32m✓\x1b[0m ${msg}`),
    warn: (msg) => console.log(`  \x1b[33m!\x1b[0m ${msg}`),
    err: (msg) => console.log(`  \x1b[31m✗\x1b[0m ${msg}`),
  }
}

function run(cmd, opts = {}) {
  return spawnSync(cmd, { cwd: ROOT, stdio: 'inherit', shell: true, ...opts })
}

function check(cmd, args = ['--version']) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' })
  return r.status === 0
}

function pathArg(args, name) {
  const inline = args.find((a) => a.startsWith(`${name}=`))
  if (inline) return inline.slice(name.length + 1)
  const idx = args.indexOf(name)
  if (idx < 0) return null
  const value = args[idx + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} 需要一个目录参数`)
  return value
}

function displayPath(p) {
  const rel = relative(ROOT, p)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.replace(/\\/g, '/') : p
}

function isOutsideProject(p) {
  const rel = relative(ROOT, p)
  return rel.startsWith('..') || isAbsolute(rel)
}

function sha256(filePath) {
  const buf = readFileSync(filePath)
  return createHash('sha256').update(buf).digest('hex')
}

/**
 * 强制覆盖：优先直接 copyFileSync 覆盖写。
 * 原因：某些环境（沙箱/权限策略）禁止 unlink 已存在文件（EPERM），
 * 但允许覆盖写入；且直接覆盖能跳过「目标被占用时 unlink 失败直接中断构建」的坑。
 * 仅在覆盖失败（如目标仍被进程锁定）时退级为先 unlink 再 copy。
 * 已知约束：若目标 exe 正在被运行中的进程持有，覆盖会 EBUSY——
 * 此时需先关闭该进程（脚本会给出友好提示）。
 */
function forceCopy(src, dest) {
  try {
    copyFileSync(src, dest)
  } catch {
    if (existsSync(dest)) {
      try {
        unlinkSync(dest)
      } catch {
        /* 沙箱可能禁删，忽略后重试覆盖 */
      }
    }
    try {
      copyFileSync(src, dest)
    } catch (e) {
      throw new Error(
        `无法覆盖 ${dest}（文件可能被进程占用）。请关闭正在运行的旧版本 exe（或资源管理器预览），再重跑。原始错误: ${e.code || e.message}`,
        { cause: e },
      )
    }
  }
}

// 判断 release exe 是否需要重建：递归取 src 下所有源文件的最新 mtime，
// 与 exe 的 mtime 比较；任一源文件比 exe 新 → 需要重建。
// 注意：直接 statSync(目录) 不可靠——NTFS 上修改子文件不一定更新父目录 mtime。
function latestMtimeRecursive(root) {
  if (!existsSync(root)) return 0
  const stat = statSync(root)
  if (!stat.isDirectory()) return stat.mtimeMs
  let max = stat.mtimeMs
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const child = join(root, entry.name)
    // 跳过会污染 mtime 的重型目录
    if (entry.isDirectory() && (entry.name === 'node_modules' || entry.name === 'target' || entry.name === '.git')) {
      continue
    }
    const m = latestMtimeRecursive(child)
    if (m > max) max = m
  }
  return max
}

function isBuildStale(exePath) {
  if (!existsSync(exePath)) return true
  const exeMtime = statSync(exePath).mtimeMs
  const sources = [
    join(ROOT, 'src'),
    join(ROOT, 'src-tauri/src'),
    join(ROOT, 'src-tauri/Cargo.toml'),
    join(ROOT, 'src-tauri/tauri.conf.json'),
    join(ROOT, 'src-tauri/capabilities'),
    join(ROOT, 'src-tauri/icons'),
    join(ROOT, 'package.json'),
    join(ROOT, 'vite.config.ts'),
    join(ROOT, 'tailwind.config.js'),
    join(ROOT, 'tsconfig.web.json'),
  ]
  for (const p of sources) {
    if (!existsSync(p)) continue
    const m = latestMtimeRecursive(p)
    if (m > exeMtime) return true
  }
  return false
}

// ============ 主流程 ============

function main() {
  const args = process.argv.slice(2)
  const forceRebuild = args.includes('--rebuild')
  const skipBuild = args.includes('--skip-build')
  const exeOnly = args.includes('--exe-only')
  const noOpen = args.includes('--no-open')
  const targetArg = pathArg(args, '--target-dir')
  // 让用户传一个临时输出目录，避免覆盖当前被占用/被预览的产物
  const distOverrideIdx = args.indexOf('--dist')
  const distOverride = distOverrideIdx >= 0 ? args[distOverrideIdx + 1] : null

  rustTargetDir = resolve(ROOT, targetArg || process.env.CARGO_TARGET_DIR || join('src-tauri', 'target'))
  sourceExe = join(rustTargetDir, 'release', `${binaryName}.exe`)

  // 根据 CLI 参数决定输出目录（必须在用 distDir 之前赋值）
  distDir = distOverride ? resolve(ROOT, distOverride) : join(ROOT, 'dist')
  outputExe = join(distDir, `${productName}_v${version}.exe`)
  manifestPath = join(distDir, `${productName}_v${version}.manifest.json`)

  console.log(`\n━━━ ${productName} v${version} · 绿色版打包 ━━━\n`)

  // ---- Step 1: 环境校验 ----
  const env = step('env')
  if (!check('node')) throw new Error('Node.js 未安装')
  env.ok(`Node ${process.version}`)
  if (!check('cargo')) throw new Error('Rust/Cargo 未安装（请先装 rustup）')
  env.ok('cargo 可用')
  env.ok(`Rust 构建缓存: ${rustTargetDir}${isOutsideProject(rustTargetDir) ? '（项目外）' : '（项目内）'}`)
  // tauri CLI 是 npm devDependency，验证方式：尝试 node_modules/.bin/tauri
  const tauriBin = join(ROOT, 'node_modules/.bin/tauri')
  if (!existsSync(tauriBin)) {
    env.err('Tauri CLI 未安装（先跑 npm install）')
    throw new Error('missing tauri CLI')
  }
  env.ok('Tauri CLI 可用')

  // ---- Step 2: 构建 ----
  if (!skipBuild) {
    const stale = isBuildStale(sourceExe)
    if (stale || forceRebuild) {
      step('build').info(stale ? '检测到源码有改动，开始 tauri build --no-bundle...' : '强制重新编译（--rebuild）...')
      mkdirSync(rustTargetDir, { recursive: true })
      // --no-bundle 跳过 NSIS 打包阶段；前端仍然会被打包并嵌入到 exe
      const r = run('npx tauri build --no-bundle', {
        env: { ...process.env, CARGO_TARGET_DIR: rustTargetDir },
      })
      if (r.status !== 0) throw new Error('tauri build 失败')
    } else {
      step('build').ok('exe 已是最新（源文件 mtime 未变），跳过 build')
    }
  } else {
    step('build').info('--skip-build，跳过编译')
  }

  // ---- Step 3: 校验产物 ----
  const collect = step('collect')
  if (!existsSync(sourceExe)) {
    collect.err(
      `找不到编译产物: ${sourceExe}\n  请确认 Rust 构建缓存目录正确：${rustTargetDir}\n  可强制重跑：npm run build:portable -- --target-dir "${rustTargetDir}" --rebuild`,
    )
    throw new Error('missing exe')
  }
  const sourceSize = statSync(sourceExe).size
  collect.ok(`编译产物: ${displayPath(sourceExe)}  (${(sourceSize / 1024 / 1024).toFixed(2)} MB)`)

  // ---- Step 4: 拷贝到 dist ----
  mkdirSync(distDir, { recursive: true })
  forceCopy(sourceExe, outputExe)
  const outSize = statSync(outputExe).size

  if (!exeOnly) {
    // 拷贝用户面向的说明（从 docs/PORTABLE.md 到 <dist>/使用说明.txt）
    const portableReadme = join(ROOT, 'docs', 'PORTABLE.md')
    if (existsSync(portableReadme)) {
      const readmeDest = join(distDir, '使用说明.txt')
      forceCopy(portableReadme, readmeDest)
      collect.ok(`用户文档: ${displayPath(readmeDest)}`)
    }
  }
  collect.ok(`输出: ${displayPath(outputExe)}  (${(outSize / 1024 / 1024).toFixed(2)} MB)`)

  // ---- Step 5: SHA256 ----
  const hash = sha256(outputExe)
  collect.ok(`SHA256: ${hash}`)

  // ---- Step 6: 写 manifest ----
  if (!exeOnly) {
    const manifest = {
      product: productName,
      version,
      binary: displayPath(outputExe),
      sizeBytes: outSize,
      sizeMB: Math.round((outSize / 1024 / 1024) * 100) / 100,
      sha256: hash,
      builtAt: new Date().toLocaleString('zh-CN', { hour12: false }), // 本地时间，避免 UTC 误导
      requirements: {
        os: 'Windows 10 1809+ / Windows 11',
        runtime: 'Microsoft Edge WebView2 Runtime（系统自带，Win10 1809+ 默认安装）',
      },
      notes: [
        '单文件 exe，免安装：双击运行，不会写注册表、不会装到 Program Files',
        '用户配置存于 %APPDATA%/translate-assistant/；删除 exe 后如需彻底清理，请同时删除该目录',
        '全局快捷键/截图选择等窗口共用同一个 exe 进程',
      ],
    }
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
    collect.ok(`manifest: ${displayPath(manifestPath)}`)
  }

  // ---- Step 7: 打开 dist ----
  const open = step('open')
  if (noOpen) {
    open.info('--no-open，已跳过自动打开输出目录')
  } else if (process.platform === 'win32') {
    const r = spawnSync('explorer', [distDir.replace(/\//g, '\\')], { stdio: 'ignore' })
    if (r.status === 0) open.ok(`已打开 dist 目录`)
    else open.warn(`自动打开失败，请手动访问: ${distDir}`)
  } else {
    open.warn(`当前平台不是 Windows，请手动访问: ${distDir}`)
  }

  console.log('\n\x1b[32m✓ 完成。\x1b[0m')
  console.log(`  把这个 exe 发给任何人即可：\x1b[1m${outputExe}\x1b[0m`)
  console.log(`  Rust 构建缓存：${rustTargetDir}`)
  console.log(`  SHA256: ${hash}\n`)
}

main()
