---
status: planned
created: 2026-12-09
priority: medium
tags:
- cli
- mcp
- orchestration
- pty
- agent
parent: 084-next-evolution-roadmap
created_at: 2026-12-09T16:03:46.949345200Z
updated_at: 2026-12-09T16:03:46.949345200Z
---

# 基于 CLI 与本地邮箱的智能体互通与协同编排

## Overview
在原生桌面端同时保留 ACP 与 PTY 两种会话载体的前提下，借鉴 Orca 的本地编排与邮箱（Mailbox）机制，通过 `loom` CLI 与本地 MCP Server 为项目内的多个 Agent 提供**有监督的跨会话协同与互通有无能力**：既支持 Coordinator 派生并回收 Worker，也支持任意活跃 Agent 之间进行定向或群组消息传递、结构化问答与状态同步。

## Requirements

### 1. 本地协同控制面（GUI ↔ CLI/MCP 通信）
- [ ] 在 Tauri 后端建立安全的本机 IPC 通道（Windows Named Pipe / Unix Domain Socket 或带随机会话 Token 的回环接口），向 `loom` CLI 与本地 MCP Server 暴露受控的会话发现、派生、发信与等待原语
- [ ] 自动向 Loom 拉起的 Agent 会话注入环境变量（如 `LOOM_SESSION_ID`、`LOOM_IPC_ENDPOINT`、`LOOM_PROJECT_ID`），使终端/ACP 内的 Agent 无需人工配置即可互认身份

### 2. 智能体间互通有无（Local Mailbox + 差异化投递）
- [ ] 建立纯本地持久化的 **Agent Mailbox**（支持按 `session:<id>`、任务 `dispatch:<id>` 以及轻量群组地址 `@all` / `@idle` / `@<tool>` 寻址）
- [ ] **双轨安全投递机制（借鉴 Orca，避免 PTY 输入冲突）**：
  - 对 **ACP 结构化会话**（见 `087`）：直接将消息作为结构化 Turn / Prompt 注入并唤醒该会话
  - 对 **PTY 终端会话**：**不直接向 PTY 键盘流硬塞长文本**（防止破坏 TUI 交互状态），而是触发轻提示/唤醒事件，由目标 Agent 通过 `loom agent check --ack`（FIFO 消费）安全拉取信件
- [ ] 支持单向异步通知（`loom agent send`）与阻塞/挂起问答（`loom agent ask --question ... --options ...`），实现跨 Agent 主动求助与决策门（Decision Gate）确认

### 3. Coordinator → Worker 有监督编排与完成契约
- [ ] 支持按 `Project` + `Template` / `CliTool` 派生新的受控 Worker（可选 ACP 或 PTY 载体，继承模板隔离环境变量与 `cwd`），并在工作区 Tab 展示轻量主从派生标记，用户可随时切入接管
- [ ] **显式完成契约（`loom agent done`）**：Worker 完成或无法继续时显式提交结果摘要、状态（`succeeded` / `failed`）与变更文件列表，替代仅靠猜 PTY 尾部输出的脆弱收口；同时保留 PTY 512KB 环形缓冲尾部读取作为兼容兜底
- [ ] **权限审批协同**：Worker 触发高危操作或 ACP 权限请求时，默认由用户审批，也可按设置路由给 Coordinator 进行 `approve` / `deny`（人工与 Coordinator 先答先生效）

### 4. 生命周期、防失控与状态一致性
- [ ] 限制单项目最大嵌套派生深度（如默认 4 层）与并发 Worker 数量上限，防止递归拉起导致进程风暴
- [ ] 派生 Worker 全部纳入 Windows Job Object / 进程树托管；主会话停止或 Loom 退出时干净清理所有子进程树，支持一键停止全部衍生 Worker
- [ ] 编排态判断与 `agent_monitor.rs` / `AcpHost` 状态机保持单一事实来源，避免状态不一致

## 待用户决策事项（Open Decisions）
1. **协同边界**：初期 `loom agent send` 仅允许**同一项目内**的会话互相通信，还是允许跨本机已注册项目的会话互通？
2. **权限委托开关**：是否允许 Coordinator 自动/代为审批 Worker 的权限请求，还是强制仅由桌面用户本人确认？

## Non-Goals
- **严格限定单机本地运行**：不支持跨机器联邦邮箱（Peer Mail）、SSH 远端 Worker 派生或手机端遥控审批
- 不在本 Spec 内创建 Git Worktree 目录隔离（跨终端互通与派发原语仍共享当前项目目录；mutating Worker 的写隔离与语义审核合入由 `091` 承接）
- 不引入复杂的图形化 DAG 拖拽画布或跨厂商配额/耗时统计面板

## Technical Notes
- **CLI 扩展**：在 `crates/cli/src/main.rs` 新增协同子命令组（如 `loom agent spawn` / `send` / `check` / `ask` / `done` / `wait` / `status` / `stop`）并可提供本地 MCP stdio 入口。
- **GUI 后端联动**：在 `crates/gui/src-tauri/src/` 维护会话注册表与本地 Mailbox 存储（沿用 `crates/core` 原子落盘或轻量 SQLite），统一路由到 `pty.rs` 或 `087` 的 `AcpHost`。
- **与 `087` 的关系**：本 Spec 可先基于现有 PTY + `check` 邮箱落地；`087` 的 ACP 能力就绪后，ACP 会话将自动获得直投 Turn 与精确回合结束的增强体验。
- **与 `091` 的关系**：本 Spec 第 3 节的「显式完成契约（`loom agent done`）」是 `091`（Worktree 隔离执行 + 主脑语义审核合入）的**硬前置**——没有结构化的 `commit_sha` / `changed_files` 就没有可审核材料；本 Spec 其余章节不阻塞 `091`。

## Acceptance Criteria
- [ ] 同一项目内的两个不同 Agent（如 Claude 与 Codex/OpenCode）可通过 `loom agent send` / `check` 或 `ask` 完成双向信息互通
- [ ] 主控 Agent 能按模板拉起 Worker、阻塞等待其 `done` 回执并获取结构化摘要，且用户可在工作区随时介入接管
- [ ] 向 PTY 会话发信不会误触其 TUI 快捷键或打断当前正在键入的用户输入
- [ ] 达到最大派生深度/并发上限时被安全拦截；关闭 Loom 或停止任务时无孤儿进程残留
