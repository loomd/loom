---
status: complete
created: 2026-12-23
priority: medium
tags:
- gui
- secrets
- env
- console
created_at: 2026-12-23T07:55:01.593918Z
updated_at: 2026-12-23T07:57:16.427299900Z
completed_at: 2026-12-23T07:57:16.427299900Z
transitions:
- status: complete
  at: 2026-12-23T07:57:16.427299900Z
---

# 智能扩展页全局密钥库（密钥 Tab）

## Overview

在智能扩展页（`McpSkillConsolePage`）右侧分段栏 `Plugin 插件` 后新增「密钥」Tab，为 Loom 托管的 `$LOOM:KEY` 全局密钥库（`GlobalEnvVar`）提供统一的图形化查看、新增、编辑、复制与删除入口。

## Requirements

- [x] 在智能扩展页右侧 `.ext-seg-pill` 中 `Plugin 插件` 后新增「密钥」（英文 `Secrets`）Tab
- [x] 切换至「密钥」Tab 时复用顶栏主按钮展示「新增密钥」
- [x] 默认脱敏展示密钥值，支持单条「显示 / 隐藏」切换，支持一键复制值与复制 `$LOOM:KEY` 引用
- [x] 支持按键名与描述过滤搜索，以及手动刷新列表
- [x] 提供新增/编辑弹窗：校验键名格式（`^[A-Za-z_][A-Za-z0-9_]*$`）与重复键名，值输入框默认掩码且支持显隐切换；弹窗使用实色不透明背景且无大面积阴影
- [x] 支持二次确认（`armed`）删除密钥，复用后端 `get_global_env_vars` / `create_global_env_var` / `update_global_env_var` / `delete_global_env_var` 命令
- [x] 补齐 `zh` / `en` i18n 词条并保持键集合与占位符完全对齐
- [x] 补齐前端单元测试并全量通过 `npm run lint` 与 `npm test`

## Non-Goals

- 不在本期合并 Agent API Key（`localStorage`）或 Hermes 飞书 App Secret（`hermes.json`）的管理入口
- 不在本期改变底层存储方式（`loom.json` 明文迁至系统 Keyring 属于独立议题）
- 不修改 Rust 核心或 CLI 现有接口

## Technical Notes

- 新增 `crates/gui/frontend/src/components/SecretsPane.tsx` 承载 `SecretsPane` 与 `SecretEntryModal`
- 在 `crates/gui/frontend/src/pages/McpSkillConsolePage.tsx` 复用既有 `globalVars` 状态与 `refreshGlobalVars()`
- 在 `crates/gui/frontend/src/I18nContext.tsx` 增加 `console.tab.secrets` 与 `console.secrets.*`
- 在 `crates/gui/frontend/src/index.css` 增加精简样式，避免多余分割线

## Acceptance Criteria

- 用户可在智能扩展页 →「密钥」Tab 中浏览、搜索、显隐、复制、新增、编辑与二次确认删除 `$LOOM:KEY` 全局密钥
- 键名格式非法或与现有键重复时在弹窗内提示并阻止提交
- `npm run lint`、`npm test`、`harnspec validate` 全部通过