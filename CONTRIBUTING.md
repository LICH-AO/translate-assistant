# 贡献指南

感谢愿意改进翻译助手。提交 Issue 或 Pull Request 前，请先阅读以下约定。

## 本地开发

```powershell
npm ci
npm run dev
```

环境要求与 API 配置说明见 [README](README.md)。需要 Node.js 20.19+ 或 22.12+、Rust stable 以及 Tauri 的 Windows 构建依赖。

本地打包建议把 Rust 构建缓存放到项目外：`npm run build:portable -- --target-dir D:\T-BuildCache\translate-assistant-target`。详细参数见 README 的“构建与发布”。

## 提交前检查

```powershell
npm run lint
npm run format:check
npm test
npm run build:renderer
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo check --locked --manifest-path src-tauri/Cargo.toml
```

`npm test` 包含类型检查、配置迁移/凭据合并/SSE 解析回归测试。若改动与提示词或模型行为相关，可在本地配置 `DEEPSEEK_API_KEY` 后运行 `npm run test:tone`；这会产生真实 API 请求费用。

## 安全与隐私红线

- 不要在源码、测试、Issue、PR 描述或截图中放置真实 API Key、APPID、密钥、访问令牌、账号信息或个人日志。
- 测试需要的密钥请使用明显的占位值（如 `TEST_KEY`），不要使用真实凭据。
- 不要提交 `%APPDATA%\translate-assistant\`、`.env*`、运行日志、开发记忆/审计资料、备份目录或本地归档。
- 不要重新引入任何形式的默认共享凭据或把密钥硬编码进前端、Rust 或安装包。
- 如发现敏感信息已进入提交历史，请先按 [SECURITY.md](SECURITY.md) 联系维护者并在厂商控制台轮换对应凭据。

## 代码约定

- 前端使用 TypeScript + React 函数组件；保持现有目录分层，纯函数优先放进 `services/` 或 `utils/`。
- Rust 代码保持 `cargo fmt` 风格，避免无必要的 `unwrap()` 和阻塞主线程。
- 新增厂商时，在 `src/renderer/src/config/providers/` 添加 Profile，并在注册表、配置迁移和测试中同步更新；凭据不得带默认值。
- 改动配置结构时递增 `apiVersion`，保留旧版本迁移路径，并补充 `verifySanitizeFix.mjs` 用例。

## Pull Request

1. 从 `main` 创建主题分支。
2. 保持变更聚焦，说明改动目的、验证方式与可能的影响范围。
3. 如有 UI 变化，请附上脱敏后的截图或操作说明。
4. 确认未提交任何生成文件、本地配置或凭据。

提交即表示你同意以本项目的 MIT + NO CLAUDE License (MITNC-1.0) 授权你的贡献（第三方字体等已有独立许可的内容除外）。
