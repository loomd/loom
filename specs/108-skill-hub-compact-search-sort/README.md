---
status: complete
created: 2026-12-16
priority: high
tags:
- gui
- frontend
- skill
- hub
depends_on:
- 095-087h-skill-hub-sync-and-console
- 107-plugin-hub-fanout
created_at: 2026-12-16T02:25:32.484279500Z
updated_at: 2026-12-16T02:28:32.819680400Z
completed_at: 2026-12-16T02:28:32.819680400Z
transitions:
- status: complete
  at: 2026-12-16T02:28:32.819680400Z
---

# Skill 中转站搜索筛选、启停排序与默认紧凑视图

## Overview

在智能扩展控制台（`crates/gui/frontend/src/pages/McpSkillConsolePage.tsx`）的 Skill 中转站（`skillAgent === 'hub'`）中引入搜索框、多维状态/插件/目标筛选、支持按是否停用及同步异常排序的排序器，并将列表默认视图设为可按条原地展开详情的紧凑列表视图，解决大量 Skill 下难以快速定位目标的问题。

## Requirements

- [x] 在 Skill 中转站 `HubCommandBar` 下方新增轻量控制条（沿用无多余分割线的留白与胶囊风格）：包含实时关键字搜索框（匹配 Skill `name`、`description`、所属 Plugin 名称、目标 Agent 及 `dir_path`，支持一键清空与 `Ctrl+F` 聚焦 / `Esc` 清空）。
- [x] 提供状态筛选胶囊（全部、已启用、已停用、待同步/冲突，带实时计数）以及可选的所属 Plugin / 目标 Agent 筛选下拉（当存在可选项时展示）和空筛选结果一键重置提示。
- [x] 提供排序选择器，支持「启用优先（默认）」「停用优先」「问题/待同步优先」「名称 A-Z」「名称 Z-A」，确保可以快速将已启用或已停用 Skill 聚拢在顶部。
- [x] 默认采用紧凑列表视图（`compact`），并支持切换为详细卡片视图（`detailed`），偏好持久化在 `localStorage`：紧凑模式下压缩单行内边距、单行截断描述、以聚合扇出状态摘要替代全量 Agent 胶囊，并支持点击摘要或展开按钮原地展开/收起完整描述、全量 `FanoutStatusBar` 与源路径。
- [x] 同步补充中英文 `i18n` 词条、CSS 样式（遵循 UI 分割线克制原则与无额外 Emoji 原则）及前端单元测试，并通过 `npm run lint`、`npm test`、`npm run build` 与 `harnspec validate`。

## Non-Goals

- 不改动 Rust 后端 `skill-hub.json` 存储结构或 CLI 子命令接口（纯前端交互与状态整理）。
- 不在本 spec 中改造 MCP 商店或项目工作区页面。

## Acceptance Criteria

- [x] 打开「智能扩展 -> Skill 技能 -> 中转站」时默认以紧凑列表展示 Skill，单屏可浏览明显更多条目，且原有单卡操作（配置目标、查看、强制覆盖、删除）与详情展开均可正常工作。
- [x] 用户可通过关键字搜索、状态/Plugin/目标筛选快速缩小 Skill 范围，并可通过排序切换「已启用优先」或「已停用优先」。
- [x] 前端全量校验（`npm run lint`、`npm test`、`npm run build`）与 `harnspec validate` 全部通过。
