---
status: in-progress
created: 2026-12-09
priority: high
tags:
- roadmap
- architecture
- orchestration
- automation
- acp
created_at: 2026-12-09T16:03:41.797273100Z
updated_at: 2026-12-10T03:53:37.990364300Z
transitions:
- status: in-progress
  at: 2026-12-10T03:53:37.990364300Z
---
# Loom 演进路线决策：原生桌面端多智能体协同与混合底座

## Overview
在深度分析 `stablyai/orca` 架构（1. 跨端 Bot 与手机中继、2. ACP + PTY 混合智能体底座、3. 智能体间互通有无）并结合 Loom 现有原生能力（`v0.8.21` 已移除自建 Relay/Mobile、`hermes/bridge.rs` 已验证 Rust 侧标准 ACP 接入、`pty.rs` 已实现 ConPTY + Job Object 托管）后，明确 Loom 下一阶段路线：**彻底放弃“跨端支持 / 云端中继 / 手机遥控”，专注于原生桌面端（Rust + Tauri + React）开发，以 `088` Loom Agent 作为轻量调度官，统一统筹已注册的本土 Agent/Template。**

## 架构决策矩阵（Decision Matrix）

| 评估对象 / 方向 | 当前决策 | 核心考量与边界 |
| --- | --- | --- |
| Orca 架构 1：跨端 Bot 云中继 + 手机端 + 远程主机 | **明确不采用** | 放弃 Connector Cloud、Relay 服务端、Mobile App 及 SSH/Remote Server 跨机联邦；聚焦本机原生桌面体验。 |
| 核心主线：Loom Agent 调度官（`088`） | **已采纳并完成首版实现** | 支持自定义 OpenAI/Anthropic/Gemini Provider，通过轻量调度原语统筹本机已注册 Template/Agent。 |
| 底座支撑：ACP + PTY 混合智能体底座（`087`） | **锁定方案 A（无头驱动）** | 不重造重型 Chat UI；Rust 侧提供无头 `acp_driver` 与可控 `pty.rs` 双轨驱动，专供 `088` 与后续自动化调用。 |
| 协同原语：智能体间互通有无（`085`） | **降维收敛** | 不再建设第三方黑框互发 Mailbox / `@all` 群聊；收敛为供 `088` 与 CLI 使用的本地 Worker 派生与收口原语。 |
| 轻量能力：基于模板的本地 Automations（`086`） | **保留后续规划** | 复用现有 `Project` + `CliTool` + `Template` + Job Object，实现纯本地定时/事件触发任务。 |
| Worktree 隔离（限 mutating Worker） | **已采纳，见 `091`** | mutating Worker 在独立 Git Worktree 中并行写入，主脑做**语义审核**并自主决定是否合入；厂商配额/耗时面板仍不考虑，不重造跨厂商配额/账单/Diff 中心，守住 `agent_monitor.rs` 灯态准确性。 |

## 已锁定决策（Decided）
1. **放弃跨端与第三方黑框互聊**：不做云中继/手机端，也不做脱离 Loom 控制的第三方终端间复杂邮箱系统。
2. **以 `088` Loom Agent 作为总控入口**：支持自定义模型提供商并调度已注册 Agent，自身仅保留只读感知与派发工具，写代码一律委派已注册工具。
3. **`087` 锁定方案 A（无头 ACP + PTY 双轨驱动）**：工作区主交互继续以原生 xterm.js PTY 终端为载体。
4. **mutating Worker 采用 Git Worktree 隔离执行，合入由主脑语义审核决定**（见 `091`）：取消机械化合入闸门，Loom 只提供完整 diff 与合入/丢弃原语，合入与否完全由主脑判断。

## Requirements
- [x] 完成核心主线 `088-loom-orchestrator-agent` 的设计、实现与全量验收
- [ ] 完成 `087-acp-pty-hybrid-agent-runtime` 其余增强（如 OSC 7501 状态解析）收口
- [ ] 完成 `085-cross-terminal-agent-orchestration`（CLI 侧本地 Worker 原语）定稿
- [ ] 完成 `086-template-automations-scheduler`（本地模板自动化）定稿
- [ ] 完成 `091-agent-worktree-isolation-and-merge-review`（Worktree 隔离执行 + 主脑语义审核合入）
- [ ] 状态监控守则：在混合底座过渡期间，持续保障 `agent_monitor.rs` 对现有适配 CLI（OpenCode、mcode、agy、zcode 等）的灯态与防抢占状态准确无误

## Non-Goals
- **不考虑任何跨端支持**：不建云端 Relay / Connector Cloud、不重启 Mobile 客户端、不做远程 SSH/多主机联邦调度、不做跨设备推送
- 不逆向非标准私有 Agent 协议（不支持标准 ACP 的 CLI 一律走原生 PTY + 状态监控）
- 不开发跨厂商 API 配额监控条、Token 账单面板或复杂 Diff 审查中心

## Technical Notes
- 相关已有基础设施：`crates/core/src/storage/models.rs`（`Project`、`CliTool`、`Template`、`LoomAgentConfig`）、`crates/core/src/orchestrator.rs`、`crates/gui/src-tauri/src/acp_driver.rs`、`crates/gui/src-tauri/src/loom_agent.rs`、`crates/gui/src-tauri/src/pty.rs`、`crates/gui/src-tauri/src/agent_monitor.rs`。
- 本 Umbrella Spec 用于沉淀路线决策与范围边界；具体实施以各子 Spec（`085`、`086`、`087`、`088`）为准。

## Acceptance Criteria
- [ ] 子 Spec `085`、`086`、`087`、`088` 均通过 `harnspec validate` 校验且关联为本 Spec 子项
- [x] 核心主线 `088` 已通过全量 Rust 与前端构建、Lint 及测试验证