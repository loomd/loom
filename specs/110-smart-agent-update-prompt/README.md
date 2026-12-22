---
status: complete
created: '2026-12-22'
tags:
  - agent
  - update
  - modal
  - frontend
  - rust
priority: high
---

# 智能检测 Agent 更新状态与批量更新提示弹窗

> **Status**: complete · **Priority**: high · **Created**: 2026-12-22

跟随 Loom 自身更新检测一起智能探测已安装内置白名单 Agent 的更新状态与安装来源；仅在有注册项目时弹窗提示用户，支持跳过版本、稍后提醒，并在点击更新后打开新终端顺序执行更新命令且自动关闭弹窗（非自动更新）。

## Overview

为 Loom 内置白名单 Agent（`mcode`、`zcode`、`agy`、`opencode`）增加智能更新检测与批量更新提示能力：统一跟随 Loom 的 `useUpdateChecker` 检测已安装 Agent 的安装来源与远端最新版本；**仅在存在已注册项目且未跳过对应版本时**弹出提示窗口，由用户显式勾选后在新终端 Tab 中顺序执行更新并自动收起弹窗。

本功能**不是自动更新**，只做自动检测与提示，绝不在后台静默执行更新或修改用户环境。

## Non-Goals

- 不在后台自动静默更新任何 Agent，也不在无项目空状态页自动弹出更新提示。
- 不对非内置白名单或 PATH 扫描到的任意未知 CLI 执行版本探测或更新命令。
- 不重新引入任何已禁用 Agent（如 Claude Code / `claude` / `ccr`）或 Anthropic 协议。
- 不在更新弹窗中接收或执行来自前端的任意 shell 命令字符串。

## Design

1. **核心层 (`crates/core/src/agent_config.rs`)**：
   - 新增 `AgentUpdatePlan`、`AgentUpdateCheckItem`、`AgentUpdateCheckReport` 数据结构，并在 `AgentDiscoveryStatus` 上向后兼容地追加 `install_source` 与 `update_command`。
   - 新增 `compare_semver` 与 `detect_agent_update_plan`：根据可执行路径（含 Scoop shim / `node_modules` / 官方安装目录特征）智能识别安装来源（`npm` / `scoop` / `official` / `unknown`）及更新命令。
   - 新增 `check_all_agent_updates`：复用 `discover_agents()` 并发检测本地版本，仅对已安装 Agent 并发查询远端最新版本，离线/失败时单 Agent 记录 `error` 不影响其它项。
2. **持久化 (`crates/core/src/storage/models.rs`, `manager.rs`)**：
   - 在 `LoomStorage` 新增 `skipped_agent_versions: HashMap<String, String>`（`serde(default, skip_serializing_if = "HashMap::is_empty")`），原子读写按 Agent 跳过的版本号。
3. **IPC (`crates/gui/src-tauri/src/main.rs`)**：
   - 新增 `check_agent_updates`、`get_skipped_agent_versions`、`skip_agent_versions`。
4. **前端 (`useAgentUpdateChecker.ts`, `AgentUpdateModal.tsx`, `useUpdateChecker.ts`, `App.tsx`, `GeneralSettingsTab.tsx`, `AgentHeader.tsx`)**：
   - 启动与周期检测统一跟随 Loom 自身 `useUpdateChecker`（通过 `onCheck` 回调非阻塞触发，且在 Loom `check()` 前调用，避免离线/报错/dev 返回漏检）；`useUpdateChecker` 同时监听 `loom-update-check-interval-changed` 实时重建定时器；独立项目子窗口跳过 Agent 检测。
   - 仅当 `projects.length > 0` 且存在 `installed && has_update && skipped[name] !== latest_version` 的项（且不在展示 `WhatsNewDialog` 时）才自动弹出 `AgentUpdateModal`。
   - 弹窗遵循实色背景 `var(--bg-modal)`、`box-shadow: none`、`1px solid var(--border-mid)`、克制分割线、无 Emoji 规范，支持勾选、全选、跳过提醒、稍后提醒、展开查看命令与复制。
   - 点击「在新终端更新（N）」后立即关闭弹窗，切回项目工作区并派发 `loom-open-terminal-cmd` 打开新终端 Tab 顺序执行（Windows PowerShell 5.1 兼容 `;` 分隔，不使用 `&&`）。
   - 设置页版本区域补充手动「检查 Agent 更新」入口（不新增自动更新开关）。
   - `AgentHeader.tsx` 更新按钮优先使用后端推导的 `update_command`。

## Plan

- [x] 在 `crates/core/src/agent_config.rs` 实现更新源识别、语义化版本比较、批量检测及单测。
- [x] 在 `crates/core/src/storage/` 实现 `skipped_agent_versions` 持久化与单测，并在 `src-tauri/src/main.rs` 注册 IPC 命令。
- [x] 在前端新增类型、API、`useAgentUpdateChecker` 与 `AgentUpdateModal`，并联动 `useUpdateChecker`。
- [x] 改为点击更新后在新终端 Tab 中顺序执行更新命令并自动关闭弹窗，清理无用的后台静默更新执行代码。
- [x] 更新前端单元测试并执行 Rust 与前端全量校验（check / clippy / test / lint）。

## Test

- [x] Rust 单元测试覆盖 `compare_semver`、安装来源与更新命令识别及 `skipped_agent_versions` 持久化。
- [x] 前端单元测试覆盖：无项目时不自动弹窗、有项目时弹窗且不自动更新、跳过版本后同版本不再弹窗而新版本重新弹窗、`useUpdateChecker` 联动回调、多命令 PowerShell 5.1 兼容拼接、点击更新后打开新终端并立即关闭弹窗、i18n 词典对齐。
- [x] 通过 `cargo check --all-targets`、`cargo clippy --all-targets`、`cargo test --workspace`、`npm run lint`、`npm test`、`harnspec validate`。

## Notes

- 用户明确约束：1) 有项目才弹出提示，且支持跳过；没项目不弹；2) 跟随 Loom 自身更新检测一起检测；3) 不是自动更新，只是提示用户更新；4) 点击更新后在新终端中执行并立即关闭弹窗。
