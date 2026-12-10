---
status: planned
created: 2026-12-10
priority: high
tags:
- agent
- orchestrator
- worktree
- git
- acp
- mcp
- semantic-review
depends_on:
- 085-cross-terminal-agent-orchestration
parent: 084-next-evolution-roadmap
created_at: 2026-12-10T08:45:34.342517300Z
updated_at: 2026-12-10T08:45:34.342517300Z
---

# Loom Agent Worktree 隔离与主脑语义审核合入

## Overview

在现有 `088` / `090` 的 Loom Agent 主脑编排之上，引入 **Git Worktree 隔离执行层**：mutating Worker 在各自独立的 worktree 中并行写入，主脑作为**唯一审核者**对每个 Worker 的产出做**语义审核**，并自行决定是否合入主工作树。

核心范式转变：单写锁保护的不是「写」这个动作，而是「共享的那一份状态」。Worker 隔离执行后，锁从**派发时**迁移到**合入时**——执行阶段并行、集成阶段串行，主树状态依然确定性。

Loom **不实现任何机械化合入闸门**（不自动跑测试、不校验文件边界、不代为判定 fast-forward），合入与否完全由主脑判断。

## Requirements

### 1. Worktree 隔离执行层（新增 `crates/gui/src-tauri/src/worktree.rs`）
- [ ] mutating 派发时创建隔离 worktree：`git worktree add -b loom/worker/<worker_id> <path> <base_sha>`；`base_sha` 取该批次首个派发时的主树 HEAD，保证批内所有 Worker 同源。
- [ ] Worker 的 `cwd` 改为 worktree 根；模板的相对 `pwd` 相对 worktree 根解析（改造 `crates/core/src/storage/manager.rs` 的 `resolve_template_execution`）。
- [ ] Worker 完成后必须产生提交，结构化完成契约返回 `commit_sha` / `base_sha` / `changed_files`。
- [ ] 非 Git 项目或 worktree 创建失败时**降级**回共享树串行模式，并在 Worker 视图标注降级原因，不阻塞主流程。
- [ ] Worker 失败 / 被终止时保留分支，不直接 `worktree remove --force`；提供显式清理原语。
- [ ] 派发期单写检查（`loom_agent.rs`）仅对**未隔离**的 mutating 派发生效；隔离派发解除互斥。

### 2. 语义审核与合入决策（主脑独占）
- [ ] 新增 MCP 工具 `list_worker_changes`（返回该 Worker 相对 `base_sha` 的**完整** diff 与元信息）、`merge_worker`（合入主树）、`discard_worker`（丢弃产出、保留分支）。
- [ ] **不做机械审查**：Loom 不设自动合入闸门，合入与否由主脑判断。
- [ ] 审核材料必须完整且不截断：现有 `truncate_preview(..., 400)` 尾部预览不足以支撑语义审核，`list_worker_changes` 须返回完整 diff。
- [ ] 冲突处理由主脑决定；默认建议路径为「丢弃后回灌重做」（复用 `send_to_worker` 存活 ACP 会话），因 Worker 持有原始任务意图，主脑仅持有 diff。
- [ ] 合入动作**串行执行**（一次一个），主树状态保持确定性。

### 3. 主脑协议与提示词
- [ ] 更新 `build_leader_brief`（`crates/core/src/orchestrator.rs`）：删除「single working tree / 串行 mutating 派发」表述，改为 worktree 隔离模型 + 语义审核合入协议 + 冲突处理建议。
- [ ] Worker 完成回调文案（`format_worker_callback_prompt`）附带分支名、`base_sha` 与 diff 摘要，引导主脑进入审核环节。
- [ ] 合入 / 丢弃等 git 写操作纳入 `089` 的 `auto` / `full` 权限模型：`full` 自动放行，`auto` 需用户确认。

### 4. 前端
- [ ] Worker 视图展示隔离状态（worktree 路径、分支名、`base_sha`）、产出摘要与「合入 / 丢弃」操作入口。
- [ ] 隔离根路径可配置（默认项目外同级短目录，规避 Windows 260 字符路径限制）。

## Non-Goals
- 不实现机械化合入闸门（自动测试、文件边界校验、自动 fast-forward 判定、自动拒绝）
- 不由 Loom 代替主脑做合并冲突的语义求解
- 不做 Worktree 的跨机器 / 容器化运行时，不做厂商配额与账单面板
- 不改变 `085` 的跨终端邮箱方向，本 Spec 只解决「写隔离 + 合入审核」

## Technical Notes
- **硬前置**：`085` 的显式完成契约。没有结构化的 `commit_sha` / `changed_files` 就没有可审核材料，`085` 第 3 节为本 Spec 的技术阻塞项，其余章节不阻塞。
- 构建成本：多个 worktree 共享 `CARGO_TARGET_DIR` 与 pnpm store，避免磁盘与构建时间翻倍。
- Windows：`git worktree` 子进程需 `CREATE_NO_WINDOW` 并纳入 Job Object 托管；worktree 路径建议置于项目外短路径。
- `084` / `085` / `088` 中「不考虑 Worktree 隔离」的旧决策在本 Spec 生效时同步修订。
- AGENTS.md「严禁自行创建 feature 分支」约束的是 Loom 自身开发流程，与 Loom 运行时为 Worker 创建的临时分支作用域不同，二者不冲突。

## Acceptance Criteria
- [ ] 主脑可同时派发 2 个及以上 mutating Worker，二者在独立 worktree 中并行写入且互不阻塞。
- [ ] Worker 完成后主脑获得完整 diff 与分支信息，自主决定合入或丢弃；Loom 不代替其判断。
- [ ] 合入后主工作树正确包含该 Worker 改动且无残留冲突；丢弃后分支保留、可追溯。
- [ ] 主脑自身在工作区的未提交改动不会导致合入静默失败（合入前主脑变更需先提交或由主脑显式处理）。
- [ ] 非 Git 项目与 worktree 创建失败场景自动降级，不阻塞主流程。
