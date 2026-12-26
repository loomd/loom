---
status: complete
created: 2026-12-26
priority: high
tags:
- core
- gui
- tauri
- frontend
- ui-plugin
- skill
created_at: 2026-12-26T05:19:48.839628800Z
updated_at: 2026-12-26T05:25:28.326811900Z
completed_at: 2026-12-26T05:25:28.326811900Z
transitions:
- status: complete
  at: 2026-12-26T05:25:28.326811900Z
---

# 全局 UI Tab 插件系统（AI 实时绘制与热更新）

## Overview

在 Loom 中新增全局级 UI Tab 插件系统（`~/.loom/ui-plugins/<id>/`，Dev 模式自动隔离至 `~/.loom-dev/ui-plugins/<id>/`）。插件可通过派生列表（`SpawnAgentPanel`）挂载入口并打开为独立 Tab 页，默认是空白画布，由 AI 直接编写 `manifest.json` + 单文件 `index.html` 绘制界面、声明数据目录并实现实时热更新。配套内置 `loom-ui-plugin` Skill（注入至 `<loom_home>/.agents/skills/loom-ui-plugin/SKILL.md` 及 `AGENTS.md`）。

## Requirements

- [x] **Core 模块 (`crates/core/src/ui_plugins.rs`)**
  - 插件目录解析严格复用 `cli_install::loom_home_dir().join("ui-plugins")`（遵循 `LOOM_HOME_DIR` 与 Dev `~/.loom-dev` 隔离）。
  - 定义 `UiPluginManifest`（`id`, `name`, `description`, `entry`, `icon`, `version`, `dataRoots`）与 `UiPluginView`。
  - 严格校验 `id`（kebab-case，匹配目录名）、`entry` 与所有相对/绝对路径，禁止路径穿越；数据读写与列目录限定在 `[plugin_dir] + dataRoots` 白名单范围内（规范化前缀校验）。
  - 提供 `list_ui_plugins`, `get_ui_plugin`, `create_ui_plugin`, `delete_ui_plugin`, `read_ui_plugin_asset`, `read_ui_plugin_data`, `write_ui_plugin_data`（原子 `.tmp` 替换 + 可选 `expected_mtime_ms` 乐观锁）, `list_ui_plugin_dir`。
  - 覆盖核心单元测试（清单校验、空插件、越界拦截、乐观并发写冲突、MIME 类型）。
- [x] **内置 Skill 与工作区指引 (`crates/core/src/skills.rs` / `skill_hub.rs`)**
  - 新增 `get_loom_ui_plugin_skill_content()`，在 `inject_loom_hub_workspace_at` 中创建 `ui-plugins/` 目录并写入 `.agents/skills/loom-ui-plugin/SKILL.md`（支持版本升级与 `user-override: true` 保护）。
  - 更新 `AGENTS.md` 与 `loom/SKILL.md` 指引入口；将 `loom-ui-plugin` 加入 `skill_hub::RESERVED_NAMES`。
  - 更新对应单元测试。
- [x] **Tauri 后端 (`crates/gui/src-tauri/src/main.rs`)**
  - 注册自定义协议 `loom-plugin`，安全返回插件静态资源并向入口 HTML 注入 `window.loom` 通信 SDK（带 `Cache-Control: no-store` 与 `Access-Control-Allow-Origin: *`）。
  - 注册 IPC 命令：`ui_plugin_list`, `ui_plugin_create`, `ui_plugin_delete`, `ui_plugin_read_data`, `ui_plugin_write_data`, `ui_plugin_list_dir`, `ui_plugin_watch_sync`。
  - 在 `spawn_loom_hub_watcher` 中监听 `ui-plugins/` 变更并推送 `ui-plugins-changed`（含 `pluginIds` 与变更类型 `manifest`/`asset`/`data`/`mixed`）。
  - 新增外部 `dataRoots` 动态监听器，变更时推送 `ui-plugin-data-changed`（含 `pluginIds` 与 `paths`）。
  - 启动 `.setup` 中触发 `inject_loom_hub_workspace()`，确保 Dev 模式开箱即用。
- [x] **前端集成 (`crates/gui/frontend/src/`)**
  - `types.ts` 与 `api.ts` 补齐 UI 插件类型与 IPC 包装。
  - `useTabs.ts`：`ConsoleTab.type` 增加 `'plugin'` 与 `pluginId?: string`。
  - `SpawnAgentPanel.tsx`：加载并实时监听 `ui-plugins-changed`，与模板并列展示插件入口（徽标“插件”/“Plugin”），支持搜索与键盘选择。
  - `UiPluginHost.tsx`：沙箱 `<iframe sandbox="allow-scripts">` 承载插件界面，通过 `postMessage` + `event.source` 校验提供受限 Bridge（`readFile`, `writeFile`, `listDir`, `getTheme`, `getContext`, `onDataChange`, `onThemeChange`）；无 `entry` 时呈现简洁空白画布（含目录路径复制按钮，供 AI 绘制）；资产变更自动重载 iframe，数据变更无感推送不丢状态；错误态清晰可见。
  - `App.tsx` 与 `ProjectWorkspace.tsx`：接入 `loom-open-plugin` 事件、Tab 图标与保活渲染。
  - `I18nContext.tsx`：补充中英文词条（无新增 Emoji，遵守实色弹窗与克制分割线规范）。
- [x] **校验与验证**
  - Rust 全量校验通过：`cargo check --all-targets`、`cargo clippy --all-targets`、`cargo test --workspace`。
  - 前端全量校验通过：`npm run lint`、`npm test`、`npm run build`。
  - `harnspec validate` 通过。

## Non-Goals

- 不替换或改动 `plugin_hub.rs`（`~/.loom/plugins.json` 跨 Agent 能力包扇出）。
- 不实现插件商店、远端下载或签名分发体系。
- 不向沙箱插件透传原始 Tauri `invoke` 或主窗口 DOM 权限。
- 不引入运行时 JSX/TS 编译链（约定纯 HTML/CSS/JS 单文件或静态 ESM，零构建热更新）。

## Technical Notes

- Windows WebView2 自定义协议 URL 为 `http://loom-plugin.localhost/<plugin-id>/<rel-path>?t=<ts>`。
- 沙箱 iframe 不启用 `allow-same-origin`，具有独立不透明源；父子通信校验 `event.source === iframe.contentWindow`。
- 入口 HTML 在协议响应阶段注入内联 `window.loom` SDK，确保插件脚本同步可用且无握手竞态。

## Acceptance Criteria

- Dev 启动后 `~/.loom-dev/ui-plugins/` 与 `~/.loom-dev/.agents/skills/loom-ui-plugin/SKILL.md` 自动就绪。
- 写入仅含 `manifest.json` 的空插件目录后，派生列表实时出现该插件入口；点击打开后为空白画布并显示目录路径。
- AI 写入 `index.html` 后 Tab 自动热重载显示界面；修改 `index.html` 持续实时刷新。
- AI 修改 `dataRoots` 中的数据文件（如 `data.jsonl`）或插件在界面交互写入数据文件，双方实时同步且不丢失页面状态。
- 越界路径读写被后端严格拒绝，并发修改触发 `mtime` 冲突保护。
