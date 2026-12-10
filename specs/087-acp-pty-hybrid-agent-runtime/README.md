---
status: planned
created: 2026-12-10
priority: high
tags:
- acp
- pty
- rust
- agent
- architecture
parent: 084-next-evolution-roadmap
created_at: 2026-12-10T02:32:09.807494500Z
updated_at: 2026-12-10T02:32:09.807494500Z
---

# ACP 与 PTY 混合的原生智能体执行底座

## Overview
借鉴 Orca 在原生桌面端的“结构化会话（ACP）+ 原生终端（PTY）”双轨思路，在 Loom 中建立纯本地、跨平台原生的混合智能体执行底座。将 `hermes/bridge.rs` 中已验证的 ACP（JSON-RPC 2.0）能力抽离为通用 Rust `AcpHost`，与现有 `pty.rs`（ConPTY / Unix PTY + Job Object）及 `agent_monitor.rs` 协同，为交互会话与 Agent 编排提供结构化控制能力，同时保留对任意 CLI/TUI 的 100% 终端兜底兼容。

## 架构方案（已锁定方案 A：无头 ACP 驱动 + PTY 主视图）

- **前端交互载体**：维持现有 xterm.js 原生 PTY 终端为主，不重造独立的通用第三方 Chat 气泡流 UI。
- **Rust 侧执行驱动**：实现通用无头 `acp_driver`（标准 ACP JSON-RPC 2.0 over stdio），与现有 `pty.rs`（ConPTY + 512KB 环形缓冲 + Job Object）共同服务于 `088-loom-orchestrator-agent` 的后台任务派发与未来 `086` 自动化调度。

## Requirements

### 1. 通用 Rust ACP 运行时抽离（`crates/gui/src-tauri/src/acp/`）
- [ ] 从 `hermes/bridge.rs` 抽离通用 ACP JSON-RPC 2.0 客户端（stdio NDJSON 帧编解码、请求/通知/超时管理、`initialize` → `session/new` → `session/prompt` → `session/update` → `session/request_permission` 生命周期）
- [ ] 通过统一 Dialect/Adapter 描述各标准 ACP Agent 的启动命令与能力差异（如 `opencode acp`、`mcode acp`、`gemini`、`kimi`、`qwen`、`agy` 等），不写死单一 CLI
- [ ] ACP 子进程复用 Loom 模板的环境变量解析（`expand_env_vars`）与 Windows Job Object 进程树托管

### 2. PTY 终端通道增强与双轨统一状态面
- [ ] 保留 `pty.rs`（Win32 ConPTY / Unix PTY + 512KB 环形缓冲 + Job Object）作为非 ACP Agent 与交互式 TUI 的一等执行载体
- [ ] 统一前端与编排层的会话抽象（`SessionHandle`：`kind = "acp" | "pty"`），对外暴露一致的状态枚举（`Idle` / `Running` / `Waiting` / `Question` / `Error`）
- [ ] （可选增强）在 PTY 输出流中增加轻量 **OSC 7501**（Program Status Protocol）序列识别，与现有 `agent_monitor.rs` SQLite 只读监控形成互补（Hooks/DB 优先，OSC 7501 兜底）

### 3. 混合交互策略（随方案 A/B 决策锁定）
- [ ] **权限审批桥接**：ACP `session/request_permission` 事件可在桌面端弹窗/卡片中由用户批准或拒绝，并在协同场景下支持路由给 Coordinator 决策
- [ ] **确定性回合控制**：ACP 会话直接基于协议事件判断回合结束与空闲态，无需依赖启发式超时等待或终端屏幕文本刮取
- [ ] （若采纳方案 B）提供原生 Chat UI 视图，支持排队发送（Queue）/ 插队打断（Steer）及本地 SQLite 会话持久化

## Non-Goals
- 不做任何跨端中继、手机端同步或 SSH/Remote Server 远程 ACP 代理（纯本机原生运行）
- 不逆向或深度耦合非标准私有对话流（如无公开标准协议的 CLI 继续走 PTY + `agent_monitor.rs`）
- 不实现跨主机或容器云 VM（Cloud VM）的运行时分发

## Technical Notes
- **已有可复用基础**：`crates/gui/src-tauri/src/hermes/bridge.rs` 已包含完整的 ACP 握手、模型选项匹配与 `session/update` 处理逻辑；可重构成 `acp` 模块并让 `hermes` 反向调用。
- **Rust 并发规范**：遵循 Loom 现有风格，使用 `std::thread::spawn` + `std::sync::Mutex/mpsc` 驱动子进程 stdio 读写，避免引入复杂重型异步运行时冲突。
- **跨平台**：Windows 下 ACP 子进程必须使用 `CREATE_NO_WINDOW` + Job Object；macOS/Linux 需妥善处理进程组信号清理。

## Acceptance Criteria
- [ ] 用户已明确选择方案 A 或方案 B，并锁定前端是否引入 Chat UI
- [ ] 通用 `AcpHost` 模块能脱离 Hermes 独立启动并驱动至少两款支持标准 ACP 的本地 CLI
- [ ] 所有 ACP 与 PTY 会话均纳入 Job Object / 进程树销毁体系，关闭 Loom 无残留子进程
- [ ] `agent_monitor.rs` 现有 PTY 监控测试与行为保持 100% 回归通过
