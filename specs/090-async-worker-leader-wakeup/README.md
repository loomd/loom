---
status: complete
created: 2026-12-10
priority: high
tags:
- agent
- orchestrator
- async
- acp
- pty
- mcp
depends_on:
- 088-loom-orchestrator-agent
parent: 084-next-evolution-roadmap
created_at: 2026-12-10T08:03:18.271732400Z
updated_at: 2026-12-10T08:07:04.679384400Z
completed_at: 2026-12-10T08:07:04.679384400Z
transitions:
- status: complete
  at: 2026-12-10T08:07:04.679384400Z
---

# 全异步子 Agent 派发与完成自动唤醒主脑

## Overview
实现真正的事件驱动多 Agent 异步并发编排：主脑通过 `dispatch_agent` 派发任意数量的 ACP/PTY 子 Worker 均毫秒级异步返回，支持并行执行与主动批量巡检（`get_worker_status`），并在任意 Worker 先完成任务时通过回调队列自动唤醒主脑汇总或接力下一步。

## Requirements

### 1. 纯异步派发与批量状态查询协议（`crates/core/src/orchestrator.rs`）
- [x] 移除 `dispatch_agent` 的 `wait` 阻塞参数，使所有派发严格保持异步、立即返回 `worker_id`（及 PTY 会话 ID）。
- [x] 将 `get_worker_status` 的 `worker_id` 参数升级为可选：传入指定 ID 时查询单个 Worker；省略时一次返回当前项目下全部活跃 Worker 的实时状态与尾部输出。
- [x] 更新 `build_leader_brief`，明确告知主脑所有派发均异步执行，可并发派发多个任务并在 Worker 完成时接收 Loom 自动回调唤醒，也可按需主动查询。

### 2. Worker 完成回调队列与主脑自动唤醒（`crates/gui/src-tauri/src/loom_agent.rs`）
- [x] 在项目编排会话 `ProjectOrchestratorSession` 增加 `pending_worker_events` 回调队列与 `auto_wakeup_epoch` 取消代际计数器。
- [x] ACP/PTY 后台 Worker 执行完毕（`waiting` / `completed` / `error`）时触发完成通知：
  - 主脑空闲时自动发起新一轮 ACP `session/prompt` 唤醒主脑处理先完成的 Worker 产出；
  - 主脑正在运行当前回合时将事件暂存队列，待当前回合结束立即无缝续跑消费，避免并发锁冲突与漏通知；
  - 用户点击「停止执行」或主动 `stop_worker` 终止的 Worker 递增 `auto_wakeup_epoch` 并清空未消费队列，防止误唤醒。
- [x] 提取可复用的主脑流式运行循环（`spawn_leader_prompt_loop`），统一服务用户输入任务与后台 Worker 回调唤醒。

### 3. 前端轻量回调事件展示与单测覆盖（`crates/gui/frontend`）
- [x] `LoomAgentPanel.tsx` 支持 `role: "system"` 的轻量回调状态条渲染（简洁圆点 + Worker 完成摘要，不堆砌色块/分割线）。
- [x] 补充 Rust 单元测试与前端 Vitest 单元测试，覆盖回调队列防竞态/取消隔离及前端回调渲染。

## Non-Goals
- 不主动打断主脑当前正在输出的半截回合（而是排队在本轮结束后无缝接力消费）。
- 不允许已被用户手动取消或停止的 Worker 再触发自动唤醒。

## Acceptance Criteria
- [x] 主脑同时派发 2 个及以上子 Agent 时，`dispatch_agent` 均立即返回、对话框不卡死。
- [x] 任意后台 Worker 先完成时，主脑在空闲状态下自动醒来展示后续验收或汇总回复；主脑忙碌时在当前回合完成后自动接力处理回调。
- [x] Rust、前端与 `harnspec validate` 全量校验通过。
