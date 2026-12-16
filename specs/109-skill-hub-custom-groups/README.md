---
status: complete
created: 2026-12-16
priority: high
tags:
- core
- cli
- gui
- frontend
- skill
- hub
depends_on:
- 108-skill-hub-compact-search-sort
created_at: 2026-12-16T02:30:05.716298800Z
updated_at: 2026-12-16T02:33:51.525279400Z
completed_at: 2026-12-16T02:33:51.525279400Z
transitions:
- status: complete
  at: 2026-12-16T02:33:51.525279400Z
---

# Skill 中转站自定义分组与整组管理

## Overview

在 Loom Skill 中转站（`~/.loom/skill-hub.json`）及控制台界面中引入用户自定义分组（`group`）能力：支持在新增/编辑 Skill 时指定分组、通过批量选择快速将一批 Skill 移入/移出分组、在控制台按自定义分组折叠浏览，并支持整组启停、重命名与解散分组。

## Requirements

- [x] 在 `crates/core/src/skill_hub.rs` 的 `HubSkillEntry` 与 `HubSkillView` 中增加向后兼容的可选字段 `group: Option<String>`，`skill_hub_upsert` 更新已有条目时保留原 `group` 不被覆盖；新增 `skill_hub_set_group`、`skill_hub_rename_group` 与 `skill_hub_set_enabled_batch` 原子持久化接口并补充单元测试。
- [x] 在 `crates/cli/src/main.rs` 的 `loom skill-hub add` 增加 `--group` 参数及 `loom skill-hub group` / `group-rename` / `enable` / `disable` 子命令；在 `crates/core/src/skills.rs` 同步更新 `loom` 与 `loom-hub` 内置 Skill 指引让 AI Agent 可直接理解与操作分组；在 `crates/gui/src-tauri/src/main.rs` 注册 `skill_hub_set_group`、`skill_hub_rename_group` 与 `skill_hub_set_enabled_batch` 命令。
- [x] 在前端 `types.ts`、`api.ts`、`I18nContext.tsx`、`McpSkillConsolePage.tsx` 与 `index.css` 实现：
  - 新增/配置弹窗支持填写或点选已有分组；
  - 支持「按分组」折叠视图（存在自定义分组时自动分组并把「未分组」置底，支持开关切换并持久化偏好）以及按分组筛选和关键字匹配分组名；
  - 自定义分组标题栏支持整组启用/停用、内联重命名与解散分组；
  - 提供「批量管理」勾选模式，支持全选当前筛选结果并一键移入分组、移出分组、批量启用/停用。
- [x] 补充前后端单元测试，并通过 Rust 全量检查（`cargo check --all-targets`、`cargo clippy --all-targets`、`cargo test --workspace`）、前端全量校验（`npm run lint`、`npm test`、`npm run build`）与 `harnspec validate`。

## Non-Goals

- 不将 `group` 同步写入各 Agent 物理目录或影响 `skill-ledger.json` 指纹判定。
- 不改变 Plugin 中转站（`plugins.json`）的成套扇出与引用回收逻辑。

## Acceptance Criteria

- [x] 用户可在前端通过弹窗或「批量管理」勾选将任意 Skill 归入自定义分组，数据持久化至 `~/.loom/skill-hub.json`。
- [x] 控制台支持按自定义分组折叠查看 Skill，并能对单个分组执行整组启用/停用、重命名与解散分组。
- [x] 全量 Rust 与前端测试、构建及 `harnspec validate` 全部通过。
