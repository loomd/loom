---
status: planned
created: 2026-12-10
priority: medium
tags:
- agent
- permissions
- mcp
- template
- orchestrator
depends_on:
- 088-loom-orchestrator-agent
parent: 084-next-evolution-roadmap
created_at: 2026-12-10T07:54:25.752470900Z
updated_at: 2026-12-10T07:54:25.752470900Z
---

# Loom Agent 双权限模式（auto / full）与 AI 模板管理

## Overview
在现有 `088-loom-orchestrator-agent` 主脑模式 A 基础上，收口一套极简、清晰的 **双权限模式（`auto` / `full`）** 体系，并支持主脑通过 `loom-orchestrator` MCP 实时创建、修改或删除 Loom 运行模板（Worker 配置）。该机制兼顾高自主编排与本地环境安全边界。

## Requirements

### 1. 双权限模式设计（`auto` vs `full`）
- [ ] 在 `LoomAgentConfig`（`crates/core/src/storage/models.rs` 与前端 `types.ts`）新增 `permission_mode` 字段，仅枚举两种模式：`auto`（默认）与 `full`，缺省配置向后兼容回退到 `auto`。
- [ ] **`auto` 模式（危险操作提示授权）**：
  - 只读探查、常规安全工具及非破坏性调度（如 `list_registered_agents`、`get_worker_status`、日常调度流转）自动放行，避免高频打断；
  - 遇到高风险或持久化破坏性操作时暂停并弹出桌面端授权确认（支持「允许一次 / 本会话允许 / 拒绝」），包括：
    - 通过 MCP 创建/修改/删除 Loom 运行模板（涉及 `args`、`env`、`pwd`、`env_mode` 等持久化配置）；
    - 主脑 ACP `session/request_permission` 上报的写文件、危险 Shell 命令、越界路径访问等操作；
    - 涉及 `--dangerously-skip-permissions` 等高权限标志的特殊变更。
- [ ] **`full` 模式（默认全授权）**：
  - 主脑发起的 ACP `session/request_permission` 与 `loom-orchestrator` MCP 调用（包含运行模板写操作及命令执行）均默认自动批准执行，不再弹出授权确认打断流程。

### 2. AI 实时管理 Worker 运行模板（MCP 扩展）
- [ ] 在 `crates/core/src/orchestrator.rs` 与 `crates/core/src/mcp_bridge.rs` 新增模板管理 MCP 工具：`create_template`、`update_template`、`delete_template`。
- [ ] 写入逻辑复用 `crates/core/src/storage/manager.rs` 原子持久化校验，并在变更成功后即时向前端广播 `config-changed` / `loom-refresh-data` 实时同步列表与配置。
- [ ] 模板变更作用于之后新派发的 `dispatch_agent` Worker 与后续主脑会话；不热改动已经在运行中的旧进程参数。
- [ ] 模板写工具受 `permission_mode` 约束：`auto` 模式下触发授权确认弹窗后方可执行，`full` 模式下直接生效。

### 3. 前端交互配置
- [ ] 在 `LoomAgentPanel.tsx` 主脑配置页提供极简的二选一权限模式切换（`auto` / `full`），默认折叠或直观展示当前权限模式状态标识，不引入多余复杂策略表单。

## Non-Goals
- 不引入细粒度正则白名单/多角色 RBAC 策略矩阵（严格限定 `auto` 与 `full` 两种模式）。
- 不支持热篡改已经在运行中的子 Worker 进程环境变量或启动命令行。

## Acceptance Criteria
- [ ] 用户可在主脑配置中切换 `auto` / `full` 两种权限模式并持久化至 `loom.json`。
- [ ] `auto` 模式下日常只读/常规流程不弹窗打扰，执行修改模板或高危命令行动作时正确触发授权确认且拒绝后不落地执行。
- [ ] `full` 模式下所有授权请求与模板管理调用均自动放行并直接生效。
- [ ] `auto` 批准或 `full` 模式下主脑修改运行模板后，前端模板列表与主脑候选列表实时刷新，后续派发的 Worker 按新模板参数启动。
