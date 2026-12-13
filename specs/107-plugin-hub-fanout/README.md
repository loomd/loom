---
status: complete
created: 2026-12-13
priority: high
tags:
- core
- cli
- gui
- frontend
- plugin
- hub
depends_on:
- 091-087d-mcp-hub-sync
- 095-087h-skill-hub-sync-and-console
created_at: 2026-12-13T08:48:12.738224300Z
updated_at: 2026-12-13T08:58:53.193930300Z
completed_at: 2026-12-13T08:58:53.193930300Z
transitions:
- status: complete
  at: 2026-12-13T08:58:53.193930300Z
---

# 插件中转站（Plugin Hub）与跨 Agent 编排扇出

## Overview

在 Loom「智能扩展」控制台（`McpSkillConsolePage.tsx`）与核心层中引入「插件中转站（Plugin Hub）」编排层：将强关联的 `MCP + Skill` 组合为可统一命名、启停、配置目标 Agent 与扇出同步的 Plugin 单元（`~/.loom/plugins.json`），底层通过并集目标协调复用 `mcp_hub` 与 `skill_hub` 的三方台账机制，实现跨 Agent 降维成套扇出、共享组件引用保护、本地插件目录导入与一致性状态检视。

## Requirements

- [x] 在 `crates/core/src/plugin_hub.rs` 实现插件中转站内核：`~/.loom/plugins.json` 原子读写、名称校验、与 `mcp_hub` / `skill_hub` 之间的共享并集目标协调（支持多插件共享同一 MCP/Skill 时按启用插件 targets 取并集，全部停用则停用回收）、组合扇出状态聚合、缺失依赖检测、`plugin_hub_sync_filtered`（先协调目标再联动触发 MCP 与 Skill 扇出/强制覆盖）、本地插件目录导入（兼容 `.claude-plugin/plugin.json` / `plugin.json` / `skills/` / `.mcp.json` / `mcp.json`）以及安全删除（支持“仅解散分组”或“连同独占组件一并移除”）。
- [x] 在 `crates/core/src/skills.rs` 更新 `loom` 与 `loom-hub` 内置 Skill 指引，补充 `loom plugin-hub` 命令 SOP。
- [x] 在 `crates/cli/src/main.rs` 新增 `loom plugin-hub <list|add|import|rm|diff|sync>` 子命令并支持 `--json` 输出；在 `crates/gui/src-tauri/src/main.rs` 注册 `plugin_hub_overview` / `plugin_hub_upsert` / `plugin_hub_delete` / `plugin_hub_import_dir` / `plugin_hub_diff` / `plugin_hub_sync` 命令，并在 `spawn_loom_hub_watcher` 监听 `plugins.json`。
- [x] 在前端 `types.ts`、`api.ts`、`I18nContext.tsx` 与 `McpSkillConsolePage.tsx` 新增「Plugin 插件」顶层 Tab：支持从 Hub 现有 MCP 与 Skill 打组创建/编辑插件、导入本地插件文件夹、查看组合扇出状态与缺失提醒、一键同步/强制覆盖/两种模式删除，并在 MCP 与 Skill 列表中标注条目所属插件 Badge。
- [x] 补充 Rust 核心单元测试与前端单元测试，确保 Rust 全量校验、前端 lint/test/build 与 `harnspec validate` 全部通过。

## Non-Goals

- 不重写独立的底层 Agent 文件写入器或重复台账文件（所有物理写入严格复用 `mcp_hub` 与 `skill_hub`）。
- 不接入远程第三方 Plugin 市场商店或执行插件内未知脚本二进制。
- 不修改或删除 Agent 原生私有插件目录（如 `~/.gemini/config/plugins/`）。

## Acceptance Criteria

- [x] 用户可在智能扩展控制台「Plugin 插件」Tab 中将已有的 MCP 与 Skill 打组为 Plugin，或导入本地插件包目录，并一键成套扇出到目标 Agent。
- [x] 多插件共享同一 MCP 或 Skill 时，停用或缩减其中一个插件的 targets 不会误回收另一启用插件仍在使用的组件；全部停用或选择彻底卸载独占组件时可精准回收。
- [x] `loom plugin-hub` CLI 与 GUI 状态通过 `plugins.json` 监听保持实时联动，全量 Rust、前端测试与 `harnspec validate` 全部通过。
