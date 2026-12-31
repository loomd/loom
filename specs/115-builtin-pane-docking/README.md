---
status: complete
created: 2026-12-31
priority: medium
tags:
- gui
- split-pane
parent: 114-workspace-builtin-split-panes
created_at: 2026-12-31T07:31:19.095163Z
updated_at: 2026-12-31T07:44:20.889740400Z
completed_at: 2026-12-31T07:44:20.889740400Z
transitions:
- status: in-progress
  at: 2026-12-31T07:31:44.463300Z
- status: complete
  at: 2026-12-31T07:44:20.889740400Z
---

# Builtin Pane Docking and Rendering

## Overview

让 `model-config`、`agents-skills`、`files` 成为可通过分屏派生菜单打开的单例窗格，并在分屏树中稳定保活渲染。

## Requirements

- [x] `isSplittableTab` 覆盖 `terminal`、`plugin`、`model-config`、`agents-skills`、`files`；`editor` 是否由分屏承载按是否位于 `splitGroups` 叶子中判定。
- [x] `SpawnAgentPanel` 在空白终端下方加入内置面板入口（支持搜索与键盘选择；当前仅开放 `files`，`model-config` 与 `agents-skills` 暂时屏蔽），`App.tsx` 透传 `targetSlotIndex` / `targetLeafId` 到工作区。
- [x] 已打开的内置单例再次触发时调用 `focusTab` 聚焦原窗格；未打开时通过 `addTab` 放入指定 `targetLeafId` 或新单窗格组。
- [x] `TerminalPanel` 的 `renderCustomPane` 统一渲染 plugin、三类内置面板以及分屏组内的 editor，配合固定 `key={tab.id}` 保活；移除旧的独立条件挂载分支。
- [x] 组标签栏正确展示非插件图标、标题宽度与 dirty 标识；`ProjectContextPanel` 增加窄容器响应式布局。
- [x] 概览启动器中的 Agent 配置与技能管理复用同一单例入口。

## Acceptance Criteria

- 从空窗格点击“新终端”选择内置面板后出现在该空窗格中，其他窗格不受影响。
- 重复派生或点击概览启动器不会产生第二个同类型面板，且聚焦已有窗格。
- 切换概览或终端组再切回时，Agent 配置草稿与技能面板内部状态不被卸载重置。