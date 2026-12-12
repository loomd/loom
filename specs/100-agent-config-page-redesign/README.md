---
status: complete
created: 2026-12-12
priority: high
tags:
- ui
- agent-config
- workspace
parent: agent-config-simplification-and-icons
created_at: 2026-12-12T07:07:23.151962500Z
updated_at: 2026-12-12T07:31:54.863843900Z
completed_at: 2026-12-12T07:31:54.863843900Z
transitions:
- status: complete
  at: 2026-12-12T07:31:54.863843900Z
---

# Agent 配置页所见即所得重构与全链路图标展示

## Overview

将原「模型配置」全面更名为「Agent 配置」，采用顶部环境速览 + Agent 图标卡片选择 + 底部左右所见即所得双栏（左侧专注当前 Agent 配置与快速保存，右侧实时预览当前 Agent 对应的派生启动项结果及环境变量脱敏展示），同时在派生列表、快捷启动面板、历史记录及 MCP/Skill 控制台展示 Agent 图标。

## Tasks

- [x] 更新 `I18nContext.tsx` 中英文文案（`Agent 配置` / `Agent Config` 及新交互词条）
- [x] 重构 `AgentManagementPage.tsx` 为聚焦型所见即所得配置页并保持 `embedded` 模式与已有交互契约
- [x] 在 `ProjectWorkspace.tsx`、`SpawnAgentPanel.tsx`、`McpSkillConsolePage.tsx` 集成 `<AgentIcon />` 与快速新建派生入口