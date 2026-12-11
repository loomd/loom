---
status: complete
created: 2026-12-11
priority: high
tags:
- gui
- frontend
- mcp
depends_on:
- 088-087a-mcp-config-adapter
parent: 087-agent-mcp-skill-management
created_at: 2026-12-11T03:08:26.662632600Z
updated_at: 2026-12-11T03:26:10.100272100Z
completed_at: 2026-12-11T03:26:10.100272100Z
transitions:
- status: complete
  at: 2026-12-11T03:26:10.100272100Z
---

# MCP/Skill 控制台页面（左终端 + 右管理面板）

## Overview

新增顶层页面：固定左右分栏，左侧为 CLI Agent 测试台终端（可选运行模板启动），右侧为 MCP/Skill 可视化管理面板。右侧默认跟随终端推断的 Agent，允许手动切换。本 Spec 是 087 第一阶段的前端部分，依赖 088 后端命令面。

## Requirements

- [x] 状态机新页面：`types.ts` 的 `Page` 联合类型加成员；`App.tsx` 加保活渲染分支（display:none 切换，切页不杀终端进程）；`Sidebar`/`RightSidebar` 加导航入口；中英文 i18n 词条。
- [x] 左侧固定约 40% 终端区：复用 `TerminalTab` 单实例；模板下拉（`is_agent` 工具的模板 + 空白终端）；启动/停止按钮；env 合并逻辑对齐 `handleRunTemplate`。
- [x] 右侧约 60%：分段控件切换 MCP | Skill 两个 Tab；Agent 选择 chip 默认跟随终端模板的 `inferAgentType`，可手动覆盖。
- [x] MCP Tab：按 Agent 展示条目卡片（名称、local/remote 徽标、enabled、来源文件、遮蔽提示）；新增/编辑表单弹窗（name、type、command 参数、url、environment/headers 键值行、enabled）；删除；不可写/不支持/读取失败状态明确标注并隐藏对应操作按钮。
- [x] `api.ts` 增加 `mcp_overview` / `mcp_upsert_entry` / `mcp_delete_entry` / `mcp_set_enabled` 类型化桥接；前端数据结构与 Rust 序列化严格对齐。
- [x] 写操作成功后自动重新拉取 overview 刷新。

## Non-Goals

- 左侧终端不做多 tab、网格分屏、会话持久化、灯态监控接入、历史恢复。
- 不做项目级作用域 UI。
- 不做配置批量导入/导出或 diff 预览。
- 不引入第三方 docking 布局库。

## Technical Notes

- 页面骨架改动点：`types.ts:3`、`App.tsx` 渲染与导航、`components/Sidebar.tsx`、`components/RightSidebar.tsx`、i18n 词典。
- 终端 sessionId 用 `crypto.randomUUID()`，事件按 `pty-data-{sessionId}` 隔离，与工作区终端互不串扰。
- 样式遵循现有 CSS 变量主题体系，减少分割线，用卡片与留白分层。

## Acceptance Criteria

- 新页面可选模板启动终端，切到其他页面再回来，终端会话保留且输出连续。
- 对 opencode 或 zcode 完整走通「新增 stdio 条目 → 列表可见 → 编辑 → 启停（opencode）→ 删除」，每次变更后重新读取一致。
- 现有四个页面的行为与终端不受影响；e2e 与前端测试全绿。
