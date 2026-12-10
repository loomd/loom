---
status: complete
created: 2026-12-10
priority: high
tags:
- agent
- orchestrator
- mcp
- acp
- pty
- gui
- core
parent: 084-next-evolution-roadmap
created_at: 2026-12-10T03:53:28.635966100Z
updated_at: 2026-12-10T15:13:00Z
completed_at: 2026-12-10T15:13:00Z
---

# Loom Agent：外部 Agent 主脑 + MCP 子 Agent 调度器（模式 A）

## Overview
在 Loom 原生桌面端内置 **Loom Agent** 工作区编排视图：不再由 Loom 自研 HTTP 三协议大模型客户端与配置体系，而是**直接指定 Loom 已注册的一个强 Agent（如 `agy`、`opencode`、`mcode`、`claude` 等支持 ACP 的运行模板或 CLI）作为工程主脑**。Loom 通过 ACP（Agent Client Protocol）无头驱动该主脑并动态注入内存级 **MCP 调度桥接服务（`loom-orchestrator`）**，让主脑自带完整的代码理解、搜索、终端与认证登录体系，并在需要时通过 MCP 工具协调、派发并收口其他已注册子 Agent（ACP / PTY 双轨）。

## Requirements

### 1. 数据模型与主脑模板解析（`crates/core`）
- [x] `LoomAgentConfig`（`crates/core/src/storage/models.rs`）精简为主脑模式 A 配置：`leader_ref`（选中的主脑 Template 或 CliTool 引用）、`system_prompt`（附加调度策略，可选）、`worker_timeout_secs`（默认 300s），向后兼容忽略旧配置文件遗留字段
- [x] 在 `crates/core/src/orchestrator.rs` 提供 `resolve_acp_args` 与 `list_leader_candidates`，自动识别原生支持 ACP 的已注册模板与 CLI 工具（`agy`、`opencode`、`mcode`、`gemini`、`claude` 及显式包含 `acp`/`--acp`/`--experimental-acp` 参数的自定义模板）
- [x] 彻底移除自研 HTTP 三协议（OpenAI/Anthropic/Gemini）推理客户端、Provider URL/Key/Model 配置与静态 Preset 探测逻辑

### 2. 标准 MCP 调度桥接与 Tool Schema（`crates/core/src/mcp_bridge.rs` + `crates/cli`）
- [x] 在 `crates/core/src/mcp_bridge.rs` 实现标准 MCP JSON-RPC 2.0（`initialize`、`tools/list`、`tools/call`、`ping`）stdio 代理，兼容 NDJSON 与 `Content-Length` 两种 stdio 帧格式
- [x] 对主脑仅暴露核心子 Agent 编排工具（代码搜索与文件读写直接由主脑原生工具承担）：
  - `list_registered_agents`：列出 Loom 已注册的 `CliTool` 与 `Template`
  - `dispatch_agent`：按模板或工具派发子 Worker（支持 `auto`/`acp`/`pty`、`wait`、`read_only`，保持同一项目单写并发防护）
  - `get_worker_status`：查询或等待指定 Worker 状态及清洗尾部输出
  - `send_to_worker`：向等待输入的 Worker 投递后续指令
  - `stop_worker`：终止指定 Worker 进程树并清理列表
- [x] 在 `crates/cli`（`loom mcp-bridge`）及 `crates/gui/src-tauri` 启动入口（`--mcp-bridge` 兜底）复用同一 stdio 桥接实现，保证开发态与发行态均 100% 稳定拉起

### 3. ACP 主脑流式宿主与 Loopback RPC Bridge（`crates/gui/src-tauri`）
- [x] 增强 `crates/gui/src-tauri/src/acp_driver.rs`：支持 `session/new` 的 `mcpServers` 注入、`session/cancel` 优雅中断、实时流式回调（`agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update`）以及可交互的 `session/request_permission` 权限审批响应
- [x] 在 `crates/gui/src-tauri/src/loom_agent.rs` 启动绑定 `127.0.0.1:0` + 随机 Bearer Token 的本地 HTTP RPC 桥，使运行于主进程内存中的 `PtyState`、工作区终端事件与 Worker 单写锁无缝受控于主脑 MCP 调用
- [x] 支持按 `project_id` 长驻复用主脑 ACP 会话，变更 `leader_ref` 或清空会话时清理旧进程树；保留子 Worker 终止自动从列表移除与 PTY 工作区终端页直达跳转

### 4. 前端工作区主脑界面（`crates/gui/frontend`）
- [x] 移除自定义 Provider（Protocol / Base URL / API Key / Model / Fetch Models / Sync Preset）全部表单、API 与 i18n
- [x] 配置页精简为「选择主脑 Agent（深色主题自定义下拉 `LeaderSelect`）」与默认折叠的高级调度选项（`worker_timeout_secs`、`system_prompt`）
- [x] 交互主界面实时流式渲染主脑 Markdown 回复、`Thinking...` / `Working...` 状态、合并调用与输出的结构化 `ToolExecutionCard`，并在主脑发起 `session/request_permission` 时内联展示「允许 / 本会话允许 / 拒绝」审批条

### 5. 全量验证
- [x] `crates/core`、`crates/cli`、`crates/gui/src-tauri` 编译、Clippy 与全量单元测试通过
- [x] 前端 ESLint、Vitest 全量测试与 Vite 生产构建通过
- [x] `harnspec validate` 通过且无错误

## Non-Goals
- 不保留自研 HTTP 大模型直连循环或自管 API Key / Base URL 表单（彻底删除模式 B）
- 不实现 Git Worktree 目录隔离（继续通过同一项目 `read_only: false` 串行锁规避写冲突；后续由 `091` 改为 Worktree 隔离执行 + 主脑语义审核合入）
- 不做跨设备远程调度或云端中继

## Acceptance Criteria
- [x] 用户只需在配置页选择已注册的支持 ACP 的 Agent 模板（如 `agy` / `opencode` / `mcode`）即可启用 Loom Agent，无需重复填写 API Key
- [x] 向主脑下达指令时，主脑可在工作区实时流式回复 Markdown、展示自身及 MCP 工具调用卡片，并通过 MCP 调起其他已注册 Agent 作为 PTY/ACP Worker 协同完成任务
- [x] 停止执行或终止 Worker 后进程树完整回收、已终止 Worker 从列表删除
- [x] Rust、前端与 Spec 全量校验均零错误通过
