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

## 实现追加（2026-12-11 二期，待提交）

- 布局改版：左侧默认运行模板列表（点击直启终端，tab 标题栏可关闭回列表）；删除页顶标题行；左右 50/50；顶部条带 `data-tauri-drag-region`；去包边、4px 圆角、列表态留白（终端态贴边）。
- 终端运行目录恒为 `~/.loom`（core `loom_home_dir()` → 命令 `get_loom_home_dir`），不受模板 pwd 影响。
- MCP 面板扩展至 opencode/zcode/mcode/agy 四个 Agent（088 勘误后），弹窗支持 Claude 风格字符串 command 回环与 `env` 键编辑。
- 测活（088 增补）：每个条目「测活」按钮 → `mcp_probe_entry`（stdio initialize 握手 10s / http initialize POST 8s，sse 回退 GET 流）；行内「在线/无响应」徽章，悬停显示 serverInfo 或错误与耗时；探测中禁用防止并发。
- 091/092 后布局定稿：MCP 栏取消「中转站 / 按 Agent」双视图开关，改单条子 tab 行 `[中转站][agent…]`（默认中转站），切 tab 切换下方显示；中转站 tab 为条目卡+同步徽章与 `同步/新增MCP`（右对齐，与其他 tab 同构），Agent tab 操作行为 `从中转站同步/新增MCP`；刷新按钮仅 Skill 栏保留；模板列表标题去提示语、加副标题「使用Agent智能化的管理 MCP 和全局 Skill」；右栏上/右 padding 14px 与左栏对齐；左栏标题/副标题/终端 tab 补 `data-tauri-drag-region`（Tauri 命中要求逐层标注）；移除 hub 文件路径行内显示。
- 修复：在其他页面新建模板后回控制台列表不更新——页面激活 effect 现同步重读 工具/模板/全局变量。
- 取消左右联动：启动/派生模板不再自动切换右侧 MCP/Skill 视图 tab（087 一期「Agent 选择跟随模板推断」设计作废，视图选择纯手动）。
- 093 收集：中转站 tab 工具栏「同步」左侧新增「收集」按钮（`hubCollect` → Tauri `hub_collect`），一键把各可写 Agent 已注册条目逆向归一导入 hub（只写 `~/.loom`，零反写）；进行中禁用显示「收集中…」，完成后 toast 汇总（新增/已存在/停用跳过/同名冲突/无法识别）并刷新 hub 总览与 MCP overview。
