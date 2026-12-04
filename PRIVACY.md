# Privacy Policy / 隐私政策

Last Updated / 最后更新日期：2026-12-04

---

## English

Loom is a local-first desktop application and CLI tool for multi-project management and parallel AI agent workflows. We respect your privacy and do **not** collect, track, or sell your personal data.

### 1. No Telemetry or Analytics

Loom does **not** include any telemetry, usage analytics, advertising SDKs, or third-party crash reporting services (such as Sentry). We do not collect information about your projects, commands, terminal sessions, or system hardware.

### 2. Local Data Storage

All application state and user data are stored locally on your device, including:
- Project paths, tool registrations, run templates, and environment variables (`loom.json`)
- Window layout and UI preferences
- Local crash logs (`crash.log`) written only to your local configuration directory for your own troubleshooting

### 3. Network Connections

Loom only makes outbound network requests in the following specific scenarios:

1. **Update Checks**: The desktop application periodically checks for newer versions by requesting `https://github.com/loomd/loom/releases/latest/download/latest.json` via the Tauri updater plugin. No personal or usage telemetry is sent by Loom; standard HTTP request metadata (such as your IP address) is processed by GitHub under the [GitHub Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-privacy-statement).
2. **User-Configured AI Provider Endpoints**: When you explicitly enter an API Base URL and API Key to fetch available models or run third-party CLI agents, requests are sent directly from your device to the endpoint you configured. Loom developers do not intercept, proxy, or receive your API keys or prompts.
3. **Optional Remote Integrations (User-Enabled)**: If you explicitly configure and enable optional remote bot/IM integrations (such as Feishu/Lark via `open.feishu.cn`), Loom connects directly to that service using the credentials you provide.
4. **Built-in Editor Assets (Legacy `v0.7.x` Note)**: In `v0.7.12` and earlier `0.7.x` releases, opening the built-in file editor fetched Monaco Editor static scripts from `cdn.jsdelivr.net`. Newer versions bundle Monaco Editor locally and do not contact external CDNs.
5. **External Links**: Clicking documentation, tool installation, or release links opens the target URL in your system's default web browser.

### 4. Contact

If you have any questions about this Privacy Policy or Loom's data handling, please open an issue at:
[https://github.com/loomd/loom/issues](https://github.com/loomd/loom/issues)

---

## 中文

Loom 是一款本地优先（local-first）的桌面应用与命令行工具，用于多项目统一管理与多 AI Agent 并行开发。我们尊重您的隐私，**不会**收集、追踪或出售您的个人数据。

### 1. 无遥测与行为统计

Loom **不包含**任何遥测埋点、使用统计、广告 SDK 或第三方崩溃上报服务（如 Sentry 等）。我们不会收集您的项目内容、执行命令、终端会话或设备硬件信息。

### 2. 本地数据存储

所有应用状态与用户数据均仅保存在您的本地设备上，包括：
- 项目路径、工具注册信息、运行模板与环境变量配置（`loom.json`）
- 窗口状态与界面偏好设置
- 本地崩溃日志（`crash.log`），仅写入本地配置目录供您自行排查问题

### 3. 网络连接说明

Loom 仅在以下明确场景中发起对外网络请求：

1. **自动更新检查**：桌面端会通过 Tauri updater 插件定期请求 `https://github.com/loomd/loom/releases/latest/download/latest.json` 以检查版本更新。Loom 本身不发送任何个人或使用遥测数据；标准 HTTP 请求元信息（如 IP 地址）由 GitHub 按其[隐私声明](https://docs.github.com/en/site-policy/privacy-policies/github-privacy-statement)处理。
2. **用户主动配置的模型接口**：当您在界面中主动填写 API Base URL 与 API Key 以获取模型列表，或运行第三方 CLI Agent 时，请求会直接由您的设备发往您所配置的端点。Loom 开发者不会经手、代理或接收您的密钥与对话内容。
3. **可选的远程集成（用户主动启用）**：仅当您主动配置并启用远程机器人集成（如飞书开放平台 `open.feishu.cn`）时，Loom 才会使用您提供的凭据直接与对应平台建立连接。
4. **编辑器静态资源（`v0.7.x` 历史版本说明）**：在 `v0.7.12` 及更早的 `0.7.x` 版本中，打开内置文件编辑器时会从 `cdn.jsdelivr.net` 加载 Monaco Editor 静态资源；后续版本已改为本地打包，不再访问外部 CDN。
5. **外部链接跳转**：当您主动点击文档、工具安装或发布页链接时，应用会调用系统默认浏览器打开对应网址。

### 4. 联系方式

如对本隐私政策或 Loom 的数据处理方式有任何疑问，请通过 GitHub Issues 联系我们：
[https://github.com/loomd/loom/issues](https://github.com/loomd/loom/issues)
