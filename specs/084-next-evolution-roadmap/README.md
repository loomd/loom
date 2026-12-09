---
status: planned
created: 2026-12-09
priority: high
tags:
- roadmap
- architecture
- orchestration
- automation
created_at: 2026-12-09T16:03:41.797273100Z
updated_at: 2026-12-09T16:03:41.797273100Z
---

# Loom 演进路线决策：多终端协同与轻量自动化

## Overview
在对标业界结构化多 Agent 控制台（如 `stablyai/orca`）并复盘 Loom 自身 `v0.8.21` 移除自建 Relay/Mobile 的工程实践后，明确 Loom 下一阶段的演进定位：**保持“本地 CLI Agent 原生 PTY 控制面”的轻盈底座，放弃高成本重包袱方向，聚焦于「CLI/MCP 跨终端协同」与「模板级轻量 Automations」两个高杠杆方向，同时守住现有灯态监控的准确性底线。**

## 架构决策矩阵（Decision Matrix）

| 候选方向 | 决策 | 核心考量与边界 |
| --- | --- | --- |
| 方向 1：Worktree 分支沙盒隔离 | **不考虑** | Git Worktree 在 Windows 与重型构建项目（`node_modules` / `target/`）下磁盘与缓存开销大、维护复杂；维持当前以项目目录为粒度的管理模型。 |
| 方向 2：基于 CLI / MCP 的跨终端协同编排 | **采纳规划** | 保留原生 PTY 终端对任意 CLI/TUI 的 100% 兼容，不重造结构化聊天框；通过 `loom` CLI 与本地 MCP 让主控 Agent 拉起并编排其他模板终端。 |
| 方向 3：耗时/变更/厂商配额统计面板 | **不考虑（仅维持灯态）** | 不引入复杂的跨厂商配额采集或耗时统计界面；收敛精力确保现有多 Agent 状态灯（运行中 / 待确认 / 空闲 / 防抢占）精准可靠。 |
| 方向 4：Hermes 升级为全局远程总线与移动替身 | **暂停 / 不考虑** | 继 `v0.8.21` 移除自建 `relay/` 与 `mobile/` 后，暂不投入跨端远程推送与遥控闭环，维持桌面端核心体验专注。 |
| 方向 5：基于模板的轻量 Automations | **采纳规划** | 复用现有的 `Project` + `CliTool` + `Template` + 环境变量隔离 + Job Object 托管，补充定时与本地事件触发的自动化任务能力。 |

## Requirements
- [ ] 完成子 Spec 规划与细化：基于 CLI / MCP 的跨终端 Agent 协同编排（`cross-terminal-agent-orchestration`）
- [ ] 完成子 Spec 规划与细化：基于模板的轻量级 Automations（`template-automations-scheduler`）
- [ ] 状态监控收敛守则：不新增耗时/配额/Diff 聚合面板，持续保障 `agent_monitor.rs` 对各适配 Agent（OpenCode、mcode、agy、zcode 等）的灯态与防抢占状态绝对准确

## Non-Goals
- 不实现 Git Worktree 自动创建、跨分支目录沙盒或图形化三方冲突合并
- 不为各家 CLI Agent 协议重造统一结构化对话流 UI（继续以原生 PTY + xterm.js 为核心载体）
- 不开发跨厂商 API 配额监控条、Token 账单面板或会话变更 Diff 审查中心
- 不重启自建移动端 / Relay 服务端，暂停将 Hermes 扩展为桌面全局远程遥控总线
- 不支持跨机器（如局域网多主机 SSH 节点）的统一调度

## Technical Notes
- 相关已有基础设施：`crates/core/src/storage/models.rs`（`Project`、`CliTool`、`Template`）、`crates/cli/src/main.rs`（`loom` CLI）、`crates/gui/src-tauri/src/pty.rs`（ConPTY 与 Job Object 托管）、`crates/gui/src-tauri/src/agent_monitor.rs`（只读状态监控与历史恢复）。
- 本 Umbrella Spec 用于沉淀路线决策与范围边界；具体实施时以各子 Spec 的拆解任务为准。

## Acceptance Criteria
- [ ] 两个子 Spec 均已创建并通过 `harnspec validate` 校验，且关联为本 Spec 的子项
- [ ] 所有后续演进开发严格遵守上述 Non-Goals 边界，避免范围蔓延
