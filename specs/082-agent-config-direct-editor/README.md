---
status: complete
created: 2026-12-03
priority: medium
tags:
- gui
- agent
- frontend
- backend
created_at: 2026-12-03T13:17:09.140735900Z
updated_at: 2026-12-03T13:21:03.313622100Z
completed_at: 2026-12-03T13:21:03.313622100Z
transitions:
- status: complete
  at: 2026-12-03T13:21:03.313622100Z
---

# 配置引导页支持直接点击或双击编辑 Agent 配置文件

> **Status**: in-progress · **Priority**: medium · **Created**: 2026-12-03

在配置引导页（AgentManagementPage）支持点击或双击直接打开并编辑 mcode / zcode / agy / opencode 的配置文件（内置 Monaco 编辑器弹窗），无需跳转系统文件管理器。

## Overview

在 Loom 的「配置引导」页（`AgentManagementPage`），用户目前只能在完成拉取模型后自动写入配置文件，或自行打开系统文件浏览器定位对应目录后再编辑。本特性新增直接点击或双击编辑 Agent 配置文件的能力，内嵌 Monaco 编辑器弹窗直接加载、编辑并保存 `mcode` / `zcode` / `agy` / `opencode` 的配置文件。

## Design

1. **后端配置路径解析 (`crates/core/src/agent_config.rs`, `crates/gui/src-tauri/src/main.rs`)**:
   - 抽取 `mcode_config_path()`、`zcode_config_path()`、`agy_config_path()`、`opencode_config_path()` 与统一入口 `get_agent_config_path(agent_name)`。
   - 在 `AgentDiscoveryStatus` 增加 `config_path: Option<String>`，并在 `discover_agents()` 中填充。
   - 新增 Tauri 命令 `get_agent_config_path` 并注册到 `invoke_handler` 与移动端 IPC 分发。
   - 增强 `write_text_file`，保存前确保父目录存在（`create_dir_all`），支持新建尚未存在的配置文件。
2. **前端编辑弹窗与交互 (`FileEditor.tsx`, `AgentConfigEditorModal.tsx`, `AgentManagementPage.tsx`)**:
   - `FileEditor` 支持可选 `defaultContentWhenMissing`：当配置文件尚未存在时，预填默认模板内容并允许直接保存新建，不破坏既有工作区文件编辑逻辑。
   - 新增 `AgentConfigEditorModal`：复用 `FileEditor`（JSON/YAML 语法高亮、`Ctrl+S` 保存、主题同步）、显示文件路径、支持「打开所在文件夹」（`openInManager`），关闭时若存在未保存修改触发二次确认。
   - 「配置引导」页交互入口：
     - 左侧「环境检测」各 Agent 卡片：支持双击卡片或点击「编辑配置」按钮直接打开配置编辑器，同时展示配置文件路径。
     - 右侧「模型自动配置」：目标 Agent 卡片支持单击切换、双击直接打开该 Agent 配置编辑器；面板右上角提供「编辑 <配置文件名>」快捷按钮。

## Plan

- [x] 后端抽取配置文件路径解析函数、扩展 `AgentDiscoveryStatus` 与 `get_agent_config_path` 命令、加固 `write_text_file` 父目录创建
- [x] 前端更新 `types.ts`、`api.ts`、`App.tsx`、`FileEditor.tsx` 并实现 `AgentConfigEditorModal.tsx`
- [x] 在 `AgentManagementPage.tsx` 接入点击与双击编辑交互
- [x] 补充前后端单元测试

## Test

- [x] Rust 单元测试验证 `get_agent_config_path`、`discover_agents` 返回 `config_path`、`write_text_file` 自动创建父目录
- [x] 前端单元测试验证点击/双击触发弹窗、未创建配置文件时的默认内容填充、脏状态关闭确认
- [x] `cargo check --all-targets`、`cargo clippy --all-targets`、`cargo test --workspace`、`npm run lint`、`npm test` 全量通过
