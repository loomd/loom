---
status: complete
created: 2026-12-12
priority: high
tags:
- ui
- agent
- ux
- icons
created_at: 2026-12-12T07:07:22.937749800Z
updated_at: 2026-12-12T07:32:12.981703400Z
completed_at: 2026-12-12T07:32:12.981703400Z
transitions:
- status: complete
  at: 2026-12-12T07:32:12.981703400Z
---

# Agent 配置页重构与多 Agent 图标集成

## Overview

对 Loom 的 Agent 配置链路进行全面简化与视觉升级：
1. 将「模型配置」重构为直观、聚焦、所见即所得的「Agent 配置」页面。
2. 内置 40+ 常用 AI Agent 矢量图标，并在 Agent 选择卡、项目派生列表、快捷启动面板、历史记录及 MCP/Skill 控制台全面展示。
3. 移除设置页中冗余的「Agent 管理」和「环境变量」分页，实现已知 Agent 静态无感自动同步与命令直接输入解析，并在派生模板中支持多行 `.env` 文本粘贴自动拆分。

## Sub-Specs

- `agent-icon-registry-and-auto-discovery`: 内置 Agent 图标库、`<AgentIcon />` 组件及后端白名单无感同步 / 单命令解析注册
- `agent-config-page-redesign`: Agent 配置页重命名与所见即所得双栏重构、全链路图标集成
- `settings-cleanup-and-direct-env-editor`: 删除冗余设置分页、重构模板工具选择与多行环境变量直接编辑