---
status: complete
created: 2026-12-11
priority: high
tags:
- gui
- frontend
- mcp
depends_on:
- 091-087d-mcp-hub-sync
parent: 087-agent-mcp-skill-management
created_at: 2026-12-11T06:18:42.473659300Z
updated_at: 2026-12-11T06:40:24.314298300Z
completed_at: 2026-12-11T06:40:24.314298300Z
transitions:
- status: in-progress
  at: 2026-12-11T06:18:43.863708100Z
- status: complete
  at: 2026-12-11T06:40:24.314298300Z
---

# MCP 中转站控制台可视化

## Overview

在控制台页 MCP Tab 新增「中转站」视图：管理 `~/.loom` hub 条目，可视化各 Agent 同步状态与冲突，配合 091 内核让人类操作与 CLI 等价可用。

## Requirements

- [x] MCP Tab 顶部分段扩为 Agent 选择 + 「中转站」入口（不破坏现有按 Agent 管理视图）。
- [x] hub 条目列表：名称、transport 徽标、目标摘要、enabled、targets 芯片、逐 Agent 同步状态徽标（synced/drifted/undelivered/conflict/env_missing）。
- [x] 新增/编辑弹窗：复用 McpEntryModal 表单形态，扩展 targets 多选（取自 mcp_overview 的 Agent 清单）。
- [x] 操作按钮：sync（全量 + 按 Agent）、冲突 force 覆盖（二次点击确认）、删除（走台账回收）、编辑后自动 diff 刷新。
- [x] api.ts / types.ts 桥接 091 的 Tauri 命令；i18n 中英词条；样式延续紧凑规范（无边框、4px 圆角）。

## Non-Goals

- 不做导入导出向导；不做同步历史查看。

## Technical Notes

- 依赖 091-087d 的 `hub_overview` / `hub_upsert` / `hub_delete` / `hub_diff` / `hub_sync`。

## Acceptance Criteria

- hub 视图新增条目并 sync 后，对应 Agent 视图立即可见该条目。
- 外部漂移条目在 hub 视图显示冲突徽标，force 后转 synced。
- `npm run lint`、`npx tsc -b --noEmit`、`npm test` 全绿。
