---
status: complete
created: 2026-12-28
priority: high
tags:
- core
- gui
- tauri
- frontend
- loom-plugin
- permissions
- skill
depends_on:
- 112-global-ui-tab-plugins
created_at: 2026-12-28T09:55:13.081794400Z
updated_at: 2026-12-28T10:02:07.762342600Z
completed_at: 2026-12-28T10:02:07.762342600Z
transitions:
- status: in-progress
  at: 2026-12-28T09:56:11.567305900Z
- status: complete
  at: 2026-12-28T10:02:07.762342600Z
---

# Loom 插件宿主能力扩展（权限模型、网络/流式代理、KV、命令进程与命名调整）

## Overview

将 Loom 插件（原“UI 插件”，基于 spec 112）从受限本地文件画布演进为“入口可控、能力可扩展”的插件宿主。通过 `manifest.json` 的 `permissions` 声明驱动宿主能力（声明即生效、未声明拒绝），新增 HTTP 网络代理（含持久化 Cookie Jar、落盘下载、通用流式/SSE）、外部链接打开、独立 KV 存储、`fs:all`、一次性 `exec` 与后台 `spawn` 进程管理；同时将智能扩展中的“UI 插件”更名为“Loom 插件”并调整至“Plugin 插件”之前，全面优化内置 `loom-ui-plugin` Skill。

## Requirements

### 1. 权限模型与运行期状态目录（Phase 1）
- [x] `crates/core/src/ui_plugins.rs`：`UiPluginManifest` 与 `UiPluginView` 新增 `permissions: Vec<String>`（支持 `["net", "openUrl", "exec", "spawn", "fs:all", "kv"]`）；校验非法权限名，未写该字段默认空数组（保持旧插件仅基础能力兼容）。
- [x] 新增独立运行期状态目录 `<loom_home>/ui-plugin-state/<id>/`（复用 `cli_install::loom_home_dir()`，遵循 `LOOM_HOME_DIR` 与 Dev `~/.loom-dev` 隔离），用于存放 `cookies.json`、`kv.json` 等状态，避免触发插件代码热重载。
- [x] `delete_ui_plugin` 删除插件时自动连带删除 `<loom_home>/ui-plugin-state/<id>/`。
- [x] 所有新增宿主能力后端命令统一执行权限校验：插件未在 `manifest.json` 中声明对应权限时返回明确错误。

### 2. 沙箱调整与基础宿主能力（Phase 1）
- [x] `UiPluginHost.tsx`：`iframe` 从 `sandbox="allow-scripts"` 调整为 `sandbox="allow-scripts allow-forms allow-popups"`（仍不放开 `allow-same-origin`、`allow-top-navigation`）。
- [x] **`openUrl`**：新增 `window.loom.openUrl(url)`，后端校验仅允许 `http:` / `https:` 协议并跨平台调用系统默认浏览器（补齐非 Windows 平台打开方式）。
- [x] **`kv`**：新增 `window.loom.kvGet(key)`、`kvSet(key, value)`、`kvDelete(key)`、`kvKeys()`，原子写入 `<loom_home>/ui-plugin-state/<id>/kv.json`。

### 3. 网络代理、持久化 Cookie Jar、下载与流式 SSE（Phase 1）
- [x] **`net`**：Rust 侧基于现有 `reqwest`（blocking + `std::thread::spawn`）新增 HTTP 代理，彻底绕开 CORS、`Origin: null` 与浏览器 Forbidden Headers（允许自定义 `Cookie`、`Referer`、`Origin` 等）。
- [x] 按插件隔离 Cookie Jar：请求支持 `useCookieJar?: boolean` 开关，持久化至 `ui-plugin-state/<id>/cookies.json`；提供 `window.loom.clearCookies(domain?)`。
- [x] 常规请求 `window.loom.httpRequest(opts)`：支持文本与 Base64 二进制响应体（内存响应体上限 32MB）。
- [x] 落盘下载 `window.loom.downloadToFile(opts)`：流式写入目标路径（受 `fs:all` 或 `plugin_dir + dataRoots` 约束），推送进度事件 `onDownloadProgress`。
- [x] 通用流式 / SSE `window.loom.httpStream(opts)`：逐块读取响应并通过事件 `onResponseChunk` 推送（含 `status`、`headers`、`chunk`/`done`/`error`）。
- [x] 所有活跃流与下载支持 `window.loom.abortRequest(requestId)` 取消。

### 4. 管理 UI、导航顺序与更名（Phase 1）
- [x] `McpSkillConsolePage.tsx`：智能扩展顶部分段导航顺序调整为 `mcp` -> `skill` -> `ui-plugins`（Loom 插件）-> `plugin`（Plugin 插件）-> `secrets`。
- [x] `I18nContext.tsx` 及相关文案：中英文将“UI 插件”/“UI Plugins”/“全局 UI Tab 插件”统一更名为“Loom 插件”/“Loom Plugins”。
- [x] `UiPluginsPane.tsx`：在列表卡片展示已声明的 `permissions` 徽标；在新建/编辑弹窗支持勾选 `permissions` 并同步写入 `manifest.json`（不破坏原有无分割线/实色弹窗规范）。

### 5. 全盘文件系统与命令/进程管理（Phase 2）
- [x] **`fs:all`**：扩展 `readFile` / `writeFile` / `listDir`（及 `downloadToFile` 目标路径）校验逻辑——声明 `fs:all` 时允许读写任意绝对路径；未声明时继续严格限制在插件目录 + `dataRoots`。
- [x] **`exec`**：新增 `window.loom.exec({ cmd, args?, cwd?, env?, timeoutMs? })`，一次性执行并返回 `{ stdout, stderr, exitCode, timedOut }`（支持 `abort`）。
- [x] **`spawn`**：新增 `window.loom.spawn(opts)`、`killProcess(procId)`、`listProcesses()` 与流式输出事件 `onProcessOutput` / `onProcessExit`（后台长驻/sidecar 管理）。
- [x] Windows 复用现有 Job Object 机制（参考 `pty.rs` / `automation_scheduler.rs`），确保退出 Loom 时销毁所有插件子进程树。
- [x] `UiPluginHost.tsx` 真正卸载（关闭 Tab）时，自动调用后端清理命令终止该插件全部活跃 SSE 流、下载任务和 `spawn` 进程（切 Tab 保活 `display: none` 不触发清理）。

### 6. 内置 Skill 与指引文档优化（Phase 1 & 2 同步）
- [x] 优化 `crates/core/src/skills.rs` 中的 `get_loom_ui_plugin_skill_content()`（`loom-ui-plugin/SKILL.md`）与 `AGENTS.md`：
  - 统一术语为“Loom 插件”（保留目录 `ui-plugins/` 与 Skill ID `loom-ui-plugin` 兼容已有插件）；
  - 完整文档化 `permissions` 声明规范及全部 `window.loom.*` API 签名（`net`/`openUrl`/`kv`/`fs:all`/`exec`/`spawn`/取消与事件监听）；
  - 明确运行期状态目录 `ui-plugin-state/<id>/`、流式/下载最佳实践、Cookie 持久化与并发安全规则；
  - 同步更新 `UiPluginsPane.tsx` 中 `buildAiPrompt` 生成的提示词模板。

## Non-Goals

- 不放开 `iframe` 的 `allow-same-origin` 或 `allow-top-navigation`，不暴露 Tauri 原始 `invoke` 或主窗口 DOM。
- 不实现运行期权限确认弹窗或细粒度域名/命令白名单对象语法（首版仅 `manifest.json` 简单字符串数组声明即生效）。
- 不重命名底层目录 `~/.loom/ui-plugins/`、Skill ID `loom-ui-plugin` 或 IPC 命令前缀，保证已有插件平滑兼容。
- 不新增运行时 JS/TS 打包编译链，不替换 `plugin_hub.rs`（Plugin 插件中转站）。

## Technical Notes

- **关键文件**：
  - Core：`crates/core/src/ui_plugins.rs`（manifest、permissions、state 目录、KV、Cookie Jar、HTTP/流/下载）、`crates/core/src/skills.rs`（Skill 与 AGENTS.md）。
  - Tauri：`crates/gui/src-tauri/src/main.rs`（命令注册、跨平台 `open_url`、资源清理）、新增/复用插件运行时管理器模块（管理活跃 HTTP 流/下载/进程取消句柄与 Windows Job Object）。
  - Frontend：`crates/gui/frontend/src/types.ts`、`api.ts`、`components/UiPluginHost.tsx`、`components/UiPluginsPane.tsx`、`pages/McpSkillConsolePage.tsx`、`I18nContext.tsx`。
- **依赖**：复用工作区已有的 `reqwest 0.12`（`blocking` + `std::thread::spawn` 读取 chunk，避免引入复杂 async runtime）。二进制编解码引入轻量 `base64`（或在 core 中最小实现）；Cookie Jar 自行持久化 domain/path/name/value/expires 结构至 `cookies.json` 以精确控制按插件隔离与 `clearCookies`。
- **并发与清理**：每个插件维护活跃任务表（`requestId -> AtomicBool`、`procId -> Child/KillHandle`），插件 Tab `useEffect` cleanup 触发 `ui_plugin_cleanup(pluginId)` 释放资源。
- **校验要求**：代码实现阶段需全量通过 `cargo check --all-targets`、`cargo clippy --all-targets`、`cargo test --workspace`、`npm run lint`、`npm test`、`harnspec validate`。

## Acceptance Criteria

- 旧插件无 `permissions` 字段时正常加载且仅保留基础能力；声明某权限后即可调用对应 `window.loom.*` API，未声明时调用被后端明确拒绝。
- `window.loom.httpRequest` 可绕开 CORS 自定义 `Cookie`/`Referer` 请求外部站点并支持 Base64 二进制；`useCookieJar` 重启 Loom 后保留登录态且 `clearCookies` 生效。
- `downloadToFile` 能将大文件直接落盘并上报进度；`httpStream` 能实时收到 SSE 分片且可主动 `abortRequest`。
- `openUrl` 仅允许 `http:`/`https:` 并打开系统浏览器；`kv*` 读写不触发插件页面热重载。
- 声明 `fs:all` 可读写任意路径；`exec` 返回完整输出与退出码；`spawn` 支持启停与流式日志，退出 Loom 或关闭插件 Tab 后进程与长连接全部清理，切 Tab 保活不中断。
- 智能扩展导航顺序为 `MCP` -> `Skill` -> `Loom 插件` -> `Plugin 插件` -> `环境变量/密钥`，相关中英文文案不再混称“UI 插件”。
- 删除插件后对应 `ui-plugin-state/<id>/` 一并被清理。
- 内置 `loom-ui-plugin` Skill 文档完整反映上述 API 与权限规范，`harnspec validate` 与全量测试通过。
