---
status: complete
created: 2026-12-12
priority: high
tags:
- settings
- templates
- env
parent: agent-config-simplification-and-icons
created_at: 2026-12-12T07:07:23.266488900Z
updated_at: 2026-12-12T07:31:55.010087100Z
completed_at: 2026-12-12T07:31:55.010087100Z
transitions:
- status: complete
  at: 2026-12-12T07:31:55.010087100Z
---

# 精简设置页与模板多行环境变量直接编辑

## Overview

删除设置页中的「Agent 管理」(`CliToolsTab`) 与「环境变量」(`EnvVarsPage`) 分页，消除全局配置链路冗余；重构 `TemplateModal`，实现工具下拉选择 + 手动输入命令无缝切换、旧版 `env_var_ids` 无感内联迁移、以及环境变量输入框多行 `.env` 内容智能粘贴/批量解析拆分。

## Tasks

- [x] 新增并测试 `parseEnvText` 工具函数（支持注释、`export`/`$env:`/`set` 前缀、引号剥离与首等号拆分）
- [x] 重构 `TemplateModal`：自动同步工具、图标下拉选择/手动命令切换、多行环境变量粘贴拆分与历史 `env_var_ids` 兼容迁移
- [x] 从 `SettingsPage.tsx`、`App.tsx`、`ProjectTour.tsx` 移除冗余设置分页与引导步骤，删除 `CliToolsTab.tsx`、`CliToolConfigModal.tsx`、`EnvVarsPage.tsx`