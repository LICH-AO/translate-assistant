# 安全策略

## 支持范围

安全修复只针对 `main` 分支的最新代码。请先确认问题在最新版本中仍然存在。

## 报告安全问题

请不要在公开 Issue 中披露漏洞、真实 API 凭据、日志中的请求内容或本机配置。

请通过 GitHub 仓库的 **Security → Report a vulnerability**（私密漏洞报告 / Security Advisory）联系维护者，并尽量提供：

- 受影响的版本或提交；
- 复现步骤与影响范围；
- 必要的脱敏日志或截图。

在修复发布前，请不要公开复现细节。

## 凭据与本地数据

- 仓库不包含任何真实 API 凭据；应用也不会预填或内置共享密钥。
- 应用在 `%APPDATA%\translate-assistant\config.json` 中以明文保存用户自行填写的凭据。这是本机桌面应用的存储模型，请保护本机账户并避免同步或共享该目录。
- 如果凭据曾进入公开仓库、日志、Issue 或截图，请立即到厂商控制台撤销并重新生成；仅删除文件不能使已泄露的凭据失效。
- 日志位于 `%APPDATA%\translate-assistant\logs\`，可能包含请求元数据或文本内容，分享前请检查并脱敏。

## 依赖与发布

发布前应运行 `npm test`、`npm run build:renderer` 和 `cargo check --locked --manifest-path src-tauri/Cargo.toml`，并确认构建产物未被提交到源码仓库。
