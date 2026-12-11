---
status: complete
created: 2026-12-11
priority: medium
tags:
- gui
- frontend
- ui
- mcp
- skill
depends_on:
- 089-087b-mcp-skill-console-page
- 092-087e-mcp-hub-console
- 095-087h-skill-hub-sync-and-console
created_at: 2026-12-11T14:57:40.908119700Z
updated_at: 2026-12-11T15:05:08.899211400Z
completed_at: 2026-12-11T15:05:08.899211400Z
transitions:
- status: in-progress
  at: 2026-12-11T14:57:48.996024400Z
- status: complete
  at: 2026-12-11T15:05:08.899211400Z
---

# 智能扩展控制台（MCP & Skill 中转站）视觉升级

## Overview

基于 Loom CSS 变量体系重构「智能扩展」控制台（McpSkillConsolePage.tsx）：统一右侧 MCP 服务与 Skill 中转站/单 Agent 视图、三个配置弹窗及左侧运行模板列表，采用干练的工程级小圆角（4px–6px，弹窗 10px）、纯净无大块阴影的表面色阶与零冗余装饰图标，兼容深色、护眼灰与日间三套主题。

## Requirements

- [x] 补充中转站指挥条与扇出标签的中英双语 i18n 词条。
- [x] 在 index.css 新增 .ext-console-* 设计系统样式，统一收敛为 4px–6px 小圆角、清零背部渐变光斑与大块阴影，适配三套主题且克制分割线、无 Emoji。
- [x] 重构 McpSkillConsolePage.tsx 右侧双层导航、单层中转站指挥条、条目卡片、扇出拓扑状态条与三个配置弹窗，升级左侧运行模板卡片并去除所有冗余装饰图标。
- [x] 严格保留既有的交互契约、无 role="tab" 按钮结构、McpEntryModal 控件 DOM 顺序与二段确认逻辑。
- [x] 补充前端单测覆盖指挥条态势与左侧模板启动/关闭流，通过 lint、test 与 build 全量校验。

## Non-Goals

- 不修改 Rust 后端、Tauri 命令或数据结构。
- 不引入第三方 UI 组件库或图标库。

## Acceptance Criteria

- [x] 右侧 MCP / Skill 控制台与弹窗在三套主题下视觉协调，层级分明。
- [x] npm run lint、npm test 与 npm run build 全部通过，harnspec validate 零错误。