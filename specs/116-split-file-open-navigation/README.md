---
status: complete
created: 2026-12-31
priority: medium
tags:
- gui
- split-pane
- editor
parent: 114-workspace-builtin-split-panes
created_at: 2026-12-31T07:31:19.182890500Z
updated_at: 2026-12-31T07:44:20.987203600Z
completed_at: 2026-12-31T07:44:20.987203600Z
transitions:
- status: in-progress
  at: 2026-12-31T07:41:24.121045900Z
- status: complete
  at: 2026-12-31T07:44:20.987203600Z
---

# Split vs Overview File Open Navigation

## Overview

文件列表在概览与分屏窗格中采用不同的文件双击行为，同时保证分屏内打开文件后能够方便地回到文件列表。

## Requirements

- [x] `useWorkspaceData.handleFileDoubleClick(file, sourceTabId?)` 对目录与二进制文件处理保持不变；文本文件在未传 `sourceTabId` 时走原 `openEditorTab`，传入 `sourceTabId`（分屏文件列表窗格）时走 `openEditorTabInSplit`。
- [x] 概览双击文本文件继续走原 `handleOpenFile`：非分屏单例文件 Tab、`activeGroupId` 置空、顶部普通 Tab 显示，外观与当前完全一致。
- [x] 分屏文件列表双击文本文件时，文件直接在该文件列表所在的同一个叶子窗格内显示（替换 `leaf.tabId` 为编辑器 Tab），不新增分屏叶子、不新建窗口组；`files` 面板保持挂载在后台不销毁。
- [x] 分屏编辑器窗格顶部显示“返回文件列表”按钮，点击后将同一叶子恢复为原 `files` 面板并聚焦；若当前预览编辑器有未保存修改，先弹确认框，确认后才替换，取消则留在编辑器。
- [x] 再次从入口打开已处于预览隐藏状态的“项目文件”单例时，同样恢复并聚焦原文件列表窗格，不产生重复实例。

## Acceptance Criteria

- 概览双击打开编辑器仍出现独立普通 Tab，切回概览看到文件列表。
- 分屏双击文件后叶子的总数量与分组不变，文件直接显示在原“项目文件”窗格内；点击“返回文件列表”后同一窗格恢复目录视图，再双击其他文件继续在该窗格内切换。
- 预览编辑器未保存时点击返回并取消确认，编辑器内容与 dirty 状态保留。