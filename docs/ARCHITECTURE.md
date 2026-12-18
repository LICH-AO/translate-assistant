# 架构说明

## 总览

翻译助手由 Tauri 桌面壳、React 渲染层和 Rust 原生层组成。

```mermaid
flowchart LR
    UI[React 界面<br/>组件 / 设置 / 历史] --> CFG[useConfig<br/>配置迁移与保存]
    UI --> TS[translationService<br/>厂商适配器]
    TS --> HTTP[http.ts]
    HTTP -->|Tauri invoke| RS[Rust lib.rs<br/>HTTP 代理 / 窗口 / 截图]
    CFG -->|load_config / save_config| RS
    RS --> CFGSTORE[(config.json)]
    RS --> LOG[(logs/)]
    TS -->|HTTPS| BAIDU[百度翻译开放平台]
    TS -->|HTTPS| DS[DeepSeek API]
```

## 目录职责

### `src/renderer/`

- `src/App.tsx`：主窗口布局、翻译操作编排、历史/设置面板切换。
- `src/components/`：设置、历史、截图选择器、引导卡片、颜色选择器等 UI。
- `src/config/`：厂商档案（`ProviderProfile`）、字段定义与功能元数据。当前厂商为百度与 DeepSeek。
- `src/hooks/useConfig.tsx`：默认配置、从 Rust 加载配置、配置迁移（当前 API schema 为 v6）与保存。
- `src/services/translationService.ts`：百度通用翻译、百度大模型翻译、图片翻译、语种识别等适配逻辑。
- `src/services/prompts.ts`：DeepSeek 提示词、模型默认值与请求体组装。
- `src/services/sse.ts`：DeepSeek 流式响应的增量 SSE 解析。
- `src/services/http.ts` 与 `src/tauri-api.ts`：对 Tauri/Rust HTTP 与窗口能力的薄封装。
- `src/utils/`：本地历史（含配额降级）、日志、MD5、图片和颜色处理。

### `src-tauri/src/`

- `lib.rs`：Tauri 命令入口、窗口与托盘、全局快捷键、HTTP 代理、截图窗口调度。
- `config.rs`：`%APPDATA%\translate-assistant\config.json` 的读写；API 配置作为通用 JSON 透传给前端。
- `screenshot.rs`：Windows Graphics Capture 截图及选区窗口相关逻辑。
- `logger.rs`：`%APPDATA%\translate-assistant\logs\` 下的滚动日志。

### `scripts/`

- `build-portable.mjs`：构建、收集并校验单文件绿色版。
- `verifySanitizeFix.mjs`：配置迁移与清理的纯函数回归测试。
- `verifyPickCreds.mjs`：凭据合并优先级回归测试。
- `verifySseParse.mjs`：SSE 分片解析回归测试。
- `toneRegression.mjs`：可选的 DeepSeek 语气回归测试（需要真实 API Key）。

## 配置数据流

1. 主窗口挂载时，`useConfig` 通过 Tauri 命令读取 Rust 侧保存的配置。
2. `sanitizeApi` 将历史版本配置迁移到当前结构，并剔除已移除的厂商与非法值；用户主动写入的空字符串会被保留。
3. API 配置按功能拆分为 `textGeneral`、`textLLM`、`detect`、`image`，每个功能记录当前厂商、endpoint 与功能级参数。
4. 厂商凭据按厂商共享，保存在 `api.providers.baidu` / `api.providers.deepseek`，同一厂商的认证信息只需填写一次。
5. 更新配置时，`useConfig` 负责合并更新并调用 Rust 保存；重新启动后由同一迁移逻辑恢复。

凭据类型与字段由 `src/renderer/src/config/providers/` 下的 Profile 声明，界面按 `fieldsFor(fn)` 动态渲染，避免为每家厂商硬编码表单。

## 翻译与截图流程

- **文本翻译**：界面调用 `translationService`；通用翻译走百度签名请求，大模型翻译走百度 Bearer 请求或 DeepSeek 的 OpenAI 兼容接口。DeepSeek 响应由 `sse.ts` 增量解析后更新界面。
- **截图翻译**：全局快捷键通知 Rust 打开全屏选区窗口；用户框选后由 Rust 截图并回传，前端调用已选厂商的图片翻译接口并将结果展示在截图结果窗口中。
- **图片粘贴**：前端读取剪贴板图片，转换为 base64 后走图片翻译流程。

## 平台与安全边界

- 项目当前构建目标为 Windows，截图依赖 Windows Graphics Capture 与 Win32 窗口样式；未在 macOS/Linux 上验证。
- 前端通过 Tauri 命令调用 Rust HTTP 代理，避免 WebView 的跨域限制。
- API 凭据保存在本机 `config.json` 中，属于桌面应用的本机明文存储模型；不要在 Issue、日志、截图中暴露。
- 仓库不应包含 `.env`、真实凭据、运行日志、旧审计资料、备份目录或任何构建产物；这些路径已由 `.gitignore` 排除。

## 测试策略

`npm test` 是无需网络的本地回归集合：

1. `tsc -p tsconfig.web.json --noEmit` 类型检查；
2. `verifySanitizeFix.mjs` 验证配置迁移与清理；
3. `verifyPickCreds.mjs` 验证凭据合并顺序；
4. `verifySseParse.mjs` 验证流式解析边界。

`toneRegression.mjs` 依赖真实 DeepSeek API，未纳入 CI。Rust 侧可用 `cargo check --locked --manifest-path src-tauri/Cargo.toml` 检查。
