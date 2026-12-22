# 翻译助手 · 绿色版

单文件 exe，免安装、免注册表，双击就能用。

## 用法

1. **双击 `翻译助手_v<版本号>.exe` 启动**（首次 Windows Defender 可能问"是否信任"，点"仍要运行"）
2. 应用启动后默认窗口不显示——按 **Ctrl+Q**（或你在设置里改成的快捷键）唤出
3. 关闭窗口不会退出应用，下次用快捷键再次唤出；右键托盘图标 → 退出
4. 删除这个 exe 即可移除程序；如需同时清除配置、日志和历史记录，再删除 `%APPDATA%\translate-assistant\`

## 系统要求

- **Windows 10 1809+ 或 Windows 11**（自带 Edge WebView2 Runtime）
- 如果你的 Windows 版本更旧，需要手动装 [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)（约 100 MB，Microsoft 官方免费）

## 首次使用（必须配置翻译 API）

应用启动后没有内置 API 凭据。两个厂商分工不同，**按需配置即可**：

### 百度翻译（通用翻译 / 语种识别 / 图片翻译）

1. 唤出主窗口 → 左上角菜单 → **设置 → API → 通用文本翻译 → 百度**
2. 到[百度翻译开放平台](https://api.fanyi.baidu.com/manage/developer)申请 `APPID` 与 `密钥`
3. 免费额度：未认证 **5 万字符/月**；完成个人认证 **100 万字符/月**；企业认证 200 万字符/月
4. 超出后 49 元/百万字符（截图翻译的文字量通常远低于免费额度）

> 图片翻译（截图划区翻译）也走百度，用的是同一个 APPID/密钥。

### DeepSeek（大模型翻译，可选）

1. 设置 → API → **接口类型切到「大模型翻译」** → 厂商选 **DeepSeek**
2. 到 [platform.deepseek.com](https://platform.deepseek.com/api_keys) 创建 API Key（`sk-` 开头）
3. 模型型号默认 `deepseek-flash`，无需改动；想换更强模型可填 `deepseek-v4-pro`
4. 按 token 计费，需先在控制台充值；翻译一万字大约几分钱

> 选 DeepSeek 时译文为**流式输出**——边生成边显示，不用等整段译完。

### 测试连通性

填好凭据后点"**测试**"按钮，会真的发一次请求。

## 已知行为

- 启动后默认隐藏窗口——这是设计，不是 bug。唤出快捷键可在"设置 → 快捷键"里改
- 截图翻译默认 **Alt+2**（同样可在设置里改）触发：画框后直接出译文与合成图
- 通用翻译（百度）是整段返回；大模型翻译（DeepSeek）是流式，首字约 1 秒出现

## 故障排查

- **双击无反应**：检查 WebView2 是否安装；按 Ctrl+Q 看是否能唤出（窗口可能已被遮住）
- **托盘图标找不到**：按 **Win+R** → 输入 `shell:startup` 看启动项，或在"显示隐藏的图标"里找
- **提示 DeepSeek 401 / Authentication Fails**：API Key 无效或已删除，重新生成并粘贴（注意别带空格）
- **提示余额不足**：DeepSeek 控制台充值；百度则是免费额度用完
- **配置丢失**：删除 `%APPDATA%\translate-assistant\` 整个目录后重启，会恢复出厂设置
- **完全卸载**：删除 exe，并删除 `%APPDATA%\translate-assistant\`；如果曾把绿色版 exe 放在其他位置，也一并删除

## 开源与第三方组件

- 本项目源码以 MIT + NO CLAUDE License (MITNC-1.0) 发布（source-available，并非 OSI 认可的开源许可证）。
- 界面在 Windows 上优先使用系统 UI 字体；项目随包附带 HarmonyOS Sans SC 作为备用字体，版权归 Huawei Device Co., Ltd.，适用 HarmonyOS Sans Fonts License Agreement；许可文本保存在源码仓库的 `src/renderer/src/assets/fonts/LICENSE.txt`。
