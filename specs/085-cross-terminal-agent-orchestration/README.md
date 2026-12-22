---
status: archived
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
updated_at: 2026-12-22T07:51:01.765819600Z
transitions:
- status: archived
  at: 2026-12-22T07:51:01.765819600Z
---

# 基于 CLI 与 MCP 的跨终端 Agent 协同编排

## Overview
> 状态说明：本方向已通过「MCP + Skill」方案在 Loom 壳子外跑通（不强依赖 GUI IPC、Named Pipe 或主从 PTY 控制面），因此本 Spec 归档保留作架构决策记录，不再在 Loom 壳子内重复实现。

为了在不牺牲原生 PTY 终端兼容性、不绑定各家私有流式协议的前提下实现类似 Coordinator → Worker 的多模型协作能力，本 Spec 规划通过 `loom` CLI 与轻量本地 MCP 接口，让项目内的主控 Agent 能够按预设环境模板派生、观测并收口同一项目下的其他 Agent 终端会话。

## Requirements

### 1. 本地协同控制面（GUI ↔ CLI/MCP 通信）
- [ ] 在 Tauri 后端建立安全的本机 IPC / 本地通信通道（如 Windows Named Pipe / Unix Domain Socket 或带随机会话 Token 的本机回环接口），向 `loom` CLI 与 MCP Server 暴露受控的终端编排原语
- [ ] 仅在 Loom GUI 运行且对应项目处于受控工作区时响应本地协同指令，拒绝未授权外部调用

### 2. Coordinator → Worker 终端派生与指令投递
- [ ] 支持通过 `loom` CLI 子命令或 MCP 工具，在指定项目下按 `Template` / `CliTool` 名称派生新的受控 PTY 终端（继承对应模板的隔离环境变量、自定义参数与 `cwd`）
- [ ] 支持向新建或指定 Worker 终端发送初始任务指令（Prompt），并在前端工作区 Tab 栏展示轻量的主从/协同标记（例如标识该终端由某会话派生），便于用户随时直接切入原生终端接管

### 3. 状态同步与结果收口（复用准确灯态）
- [ ] 复用 `agent_monitor.rs` 的运行状态判定与进程退出监测，提供非阻塞查询与阻塞等待接口（`wait` / `status`），准确感知 Worker 是否处于运行中、等待确认、空闲或已退出
- [ ] 支持从 Worker 会话提取可收口的结果摘要（例如读取 PTY 环形缓冲最近 N 行清洗文本，或约定输出文件/退出码），回传给主控 Coordinator

### 4. 生命周期与并发安全护栏
- [ ] 限制单项目最大并发派生深度与 Worker 数量上限（防止 Agent 无限递归自我拉起导致进程风暴）
- [ ] 派生终端纳入现有 Windows Job Object 托管体系；主终端关闭或 Loom 退出时确保所有派生子进程树干净销毁，并提供一键停止全部派生 Worker 的操作

## Non-Goals
- 不重造结构化聊天气泡 UI 替代 xterm.js PTY 终端
- 不去逆向或深度耦合各家 CLI 的私有对话流/ACP 内部协议
- 不创建 Git Worktree 目录隔离（多个 Worker 共享当前项目路径，由任务提示词或分工边界协调）
- 不新增耗时统计、Token 计数或配额进度条界面
- 不支持跨主机远程派生（仅限本机 Loom 实例内）

## Technical Notes
- **CLI 扩展**：在 `crates/cli/src/main.rs` 新增协同子命令组（如 `loom agent spawn` / `status` / `wait` / `output` / `stop`）或提供独立 MCP stdio 入口，复用 `crates/core` 的项目与模板解析逻辑。
- **GUI 后端联动**：在 `crates/gui/src-tauri/src/pty.rs` 扩展受控会话元数据（`parent_session_id`、`template_id`、`origin: manual | orchestrated`），并复用其 512KB 环形输出缓冲供摘要读取。
- **状态灯一致性**：协调器对 Worker 完成态的判断必须与 `agent_monitor.rs`（含多终端防抢占仲裁）保持单一事实来源，避免出现“灯态显示仍在运行但已提前返回完成”的不一致。

## Acceptance Criteria
- [ ] 终端内的主控 Agent 可通过 `loom` CLI 或 MCP 工具按模板名称拉起同项目下的另一个 Agent 终端并下发任务
- [ ] 工作区界面能够真实呈现派生终端的实时输出与准确呼吸灯状态，用户可随时点击介入输入
- [ ] 主控 Agent 能等待 Worker 完成并获取退出状态与尾部输出摘要
- [ ] 达到最大派生深度或数量上限时被安全拦截；关闭 Loom 或终止任务时无孤儿进程残留
