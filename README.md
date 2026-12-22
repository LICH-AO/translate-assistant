# 翻译助手

> A lightweight Windows desktop translation assistant built with Tauri 2, React 18 and Rust.

翻译助手是一款常驻系统托盘的 Windows 桌面翻译工具。通过全局快捷键即可唤出文本翻译，也可以框选屏幕区域或直接粘贴图片进行翻译。应用无需登录，API 凭据由使用者自行配置，历史记录保存在本机。

## 主要功能

- **文本翻译**：支持百度通用翻译、百度大模型翻译与 DeepSeek 大模型翻译。
- **流式输出**：DeepSeek 译文会逐段显示，不需要等待整段返回。
- **截图翻译**：默认按 `Alt+2` 进入框选模式，截取屏幕区域后调用图片翻译。
- **图片粘贴**：在输入框粘贴截图或图片即可翻译。
- **语种识别**：支持中文、英语、日语、韩语、法语、德语、西班牙语、俄语、葡萄牙语、意大利语、阿拉伯语、泰语、越南语等 13 种语言，并支持自动检测源语言。
- **历史记录**：最近翻译保存在本机，可在历史面板回看和复用。
- **全局快捷键**：默认 `Ctrl+Q` 唤出/隐藏窗口，`Alt+2` 截图翻译，均可在设置中修改。
- **外观设置**：主题预设、背景颜色、字体颜色、透明度、圆角、字号、分屏布局、窗口置顶等。
- **托盘常驻**：关闭窗口时隐藏到系统托盘，右键托盘图标退出程序。

## 技术栈

| 层级     | 技术                                           |
| -------- | ---------------------------------------------- |
| 桌面壳   | Tauri 2                                        |
| 前端     | React 18、TypeScript 5、Vite 8、Tailwind CSS 3 |
| 原生层   | Rust、Windows Graphics Capture、Win32 API      |
| 翻译服务 | 百度翻译开放平台、DeepSeek API                 |
| 目标平台 | Windows 10 1809+ / Windows 11（x64）           |

## 环境要求

- Windows 10 1809 及以上或 Windows 11
- Microsoft Edge WebView2 Runtime
- [Node.js](https://nodejs.org/) 20.19+ 或 22.12+（Vite 8 的要求）
- Rust stable，以及 [Tauri 的 Windows 构建依赖](https://v2.tauri.app/start/prerequisites/)（Microsoft C++ Build Tools 等）

截图与窗口行为依赖 Windows 专属 API，目前只面向 Windows；安装包目标为 NSIS。

## 快速开始

```powershell
npm ci
npm run dev
```

`npm run dev` 会启动 Vite 开发服务器和 Tauri 桌面窗口。第一次启动后，在应用内打开 **设置 → API** 配置所需厂商的凭据。

### 配置翻译服务

项目不内置任何 API 密钥，请前往对应平台申请：

- **百度翻译开放平台**：填写 `APPID` 和 `密钥`，用于通用翻译、语种识别与图片翻译；使用百度大模型翻译时还需填写大模型 `API_KEY`。申请地址：<https://api.fanyi.baidu.com/manage/developer>
- **DeepSeek**：填写 API Key，用于大模型翻译；默认模型为 `deepseek-flash`，可在高级设置中修改。申请地址：<https://platform.deepseek.com/api_keys>

默认启用的是**百度通用文本翻译**。在设置中可以分别调整文本翻译方式、各功能的厂商及接口地址。

## 本地数据与隐私

- 应用配置与 API 凭据保存在 `%APPDATA%\translate-assistant\config.json`。
- 运行日志保存在 `%APPDATA%\translate-assistant\logs\`。
- 翻译历史保存在 WebView 的本地存储中。
- API 凭据以明文保存在本机配置文件中，不会上传到本项目；只有调用对应翻译服务时才会随请求发送。

请不要把 `%APPDATA%\translate-assistant\` 下的文件、含请求内容的日志或任何真实密钥提交到仓库。提交 Issue 或 PR 前请先脱敏。

## 项目结构

```text
.
├── src/renderer/                 # React 前端
│   └── src/
│       ├── components/           # 主界面、设置、历史、截图选择器等
│       ├── config/               # 厂商档案与凭据模型
│       ├── hooks/                # 配置加载、迁移与保存
│       ├── services/             # 翻译、HTTP、SSE、提示词
│       ├── utils/                # 历史存储、日志、图片等工具
│       └── assets/fonts/         # 界面字体及其许可
├── src-tauri/                    # Rust 原生层与 Tauri 配置
│   ├── src/                      # config / logger / screenshot / lib
│   ├── capabilities/             # Tauri 权限
│   └── icons/
├── scripts/                      # 校验脚本与绿色版打包脚本
├── docs/                         # 架构与使用文档
├── .github/workflows/ci.yml      # GitHub Actions
└── package.json
```

更详细的数据流和模块划分见 [架构说明](docs/ARCHITECTURE.md)。

## 开发与验证

```powershell
# ESLint 与 Prettier 检查
npm run lint
npm run format:check

# 类型检查 + 配置迁移、凭据合并、SSE 解析、请求闸门与主题回归
npm test

# 仅构建前端
npm run build:renderer

# 检查 Rust 原生层
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

可选的语气回归测试会调用真实 DeepSeek API，需要自行提供环境变量，且会产生请求费用：

```powershell
$env:DEEPSEEK_API_KEY = "sk-..."
npm run test:tone
```

## 构建与发布

```powershell
# 构建 NSIS 安装包；产物位于 src-tauri/target/release/bundle/
npm run build

# 构建绿色单文件 exe；产物位于 dist/，使用说明见 docs/PORTABLE.md
npm run build:portable

# 推荐：把数 GB 的 Rust 构建缓存放到项目外（可用 --target-dir 或 CARGO_TARGET_DIR）
npm run build:portable -- --target-dir D:\T-BuildCache\translate-assistant-target

# 只把单文件 exe 输出到项目根目录（不生成说明/manifest、不自动打开资源管理器）
npm run build:portable -- --target-dir D:\T-BuildCache\translate-assistant-target --dist . --exe-only --no-open
```

`build/`、`dist/`、`out/`、`src-tauri/target/` 等均为可再生成目录，已写入 `.gitignore`，不要提交到仓库。`--target-dir` 的优先级高于 `CARGO_TARGET_DIR`；两者都未指定时才使用默认的 `src-tauri/target`。编译完成后可以安全删除构建缓存，不会影响输出目录中的 exe。

## 参与贡献

欢迎提交 Issue 和 Pull Request。提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 许可

本项目源码以 [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) 发布：除 Anthropic, PBC 及其关联方外，任何人可以自由使用、修改、再分发和销售；Anthropic, PBC 及其关联方不获得任何授权。该许可属于 source-available，并非 OSI 认可的开源许可证。

Windows 上界面优先使用系统 UI 字体以获得更清晰的小字号渲染；项目同时随包附带 HarmonyOS Sans SC 作为备用字体，适用其独立许可，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和字体目录中的 `LICENSE.txt`。
