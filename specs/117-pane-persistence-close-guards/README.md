---
status: complete
created: 2026-12-31
priority: medium
tags:
- gui
- split-pane
- persistence
parent: 114-workspace-builtin-split-panes
created_at: 2026-12-31T07:31:19.262799600Z
updated_at: 2026-12-31T07:44:21.079794900Z
completed_at: 2026-12-31T07:44:21.079794900Z
transitions:
- status: in-progress
  at: 2026-12-31T07:41:24.208434200Z
- status: complete
  at: 2026-12-31T07:44:21.079794900Z
---

# Pane Persistence and Close Guards

## Overview

扩展持久化与非分屏/分屏编辑器关闭保护，保证新窗格类型重启后不错误恢复为终端且不丢未保存内容。

## Requirements

- [x] `PersistedTerminal.tab_type` 前端类型扩展为 `'terminal' | 'plugin' | 'model-config' | 'agents-skills' | 'files'`。
- [x] 自动保存仅处理 `splittableTabs`，为三类内置面板写入对应 `tab_type` 且不写 `plugin_id` / `command`；`performRestore` 对这三类显式构造单例 Tab 并写入 `idMap`。
- [x] 分屏内未持久化的 `editor` 叶子在重启恢复时由 `parseSplitState` 映射为 `null` 空槽，不触发 shell 恢复。
- [x] `Ctrl+W` 统一走带 `isDirty` 确认的关闭逻辑；`Ctrl+Shift+W` 遇到当前 dirty 编辑器窗格时也改走 dirty 保护关闭。
- [x] 补充 Vitest 用例覆盖目标叶子派生、单例聚焦、概览/分屏文件双击分流、返回文件列表、内置面板持久化恢复与 dirty 关闭保护，并通过全量 lint/test。

## Non-Goals

- 不修改 Rust `PersistedTerminal` 结构（现有 `tab_type: Option<String>` 已兼容）。

## Acceptance Criteria

- 保存包含插件、Agent 配置、技能管理、文件列表、终端的分屏布局并恢复后，各类型与窗格位置一致且不会多启动 shell。
- 分屏 dirty 编辑器在 Ctrl+W / Ctrl+Shift+W 取消确认后仍保留。