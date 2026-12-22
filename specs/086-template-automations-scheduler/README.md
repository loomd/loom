---
status: complete
created: 2026-12-09
priority: medium
tags:
- automation
- scheduler
- template
- core
- gui
parent: 084-next-evolution-roadmap
created_at: 2026-12-09T16:03:47.067357600Z
updated_at: 2026-12-22T07:57:49.531634Z
completed_at: 2026-12-22T07:57:49.531634Z
transitions:
- status: in-progress
  at: 2026-12-22T07:50:32.364575100Z
- status: complete
  at: 2026-12-22T07:57:49.531634Z
---

# 基于模板的轻量级 Automations（`~/.loom` 工作区与定时调度）

## Overview
复用 Loom「智能扩展」已验证的 `~/.loom` 中转站范式（清单落盘 + 专属 Skill + 文件监听无感刷新 + 左终端右面板）以及现有的项目注册体系、Agent 环境模板隔离机制与 Windows Job Object 进程托管能力，引入轻量级本地自动化调度（Automations）。核心场景是**跨 Agent 模板的隔离自动化**（例如公司内网禅道问题单绑定模板 A、GitHub 问题单绑定模板 B），支持用户通过左侧终端用自然语言创建与调试自动化，并在 Loom 运行期间（含最小化到系统托盘）产出交付物与系统通知。

## Requirements

### 1. `~/.loom` 数据落盘与模型（`crates/core/src/automation_hub.rs`）
- [x] 配置真身持久化至 `~/.loom/automations.json`（不污染 `loom.json`），采用 `.tmp` 原子写，支持 `LOOM_AUTOMATION_HUB_DIR` > `LOOM_MCP_HUB_DIR` > `~/.loom` 测试沙箱隔离
- [x] `AutomationRule` 核心字段：`id`、`name`、`description`、`enabled`（AI 创建默认 `false` 暂停）、`project_id`、`template_id`（强绑定）、`mode`（`agent_prompt` | `command`）、`payload`、`cron`（标准 5 段 + 预设/时区）、`timezone`、`timeout_secs`、`conflict_policy`（`skip` | `replace`）、`notify_on_success`、`retain_runs`、`created_at`、`updated_at`
- [x] 运行历史与交付产物落盘至 `~/.loom/automations/<id>/runs.json` 及 `runs/<run-id>/{output.log, result.md}`；注入 `LOOM_RUN_DIR` 等环境变量；按 `retain_runs` 自动清理旧目录

### 2. 无头执行适配与进程隔离
- [x] 严格复用已显式配置的 `Project` + `CliTool` + `Template` 环境变量隔离与 `expand_env_vars`（严禁自动触发未知扫描二进制）
- [x] 为内置白名单 Agent 提供经过验证的 headless 调用适配（`agy`: `-p`、`opencode`: `run`、`zcode`: `-p`、`mcode`: `exec`、`traecli`: `exec`），剔除 `-c`/`-r` 等续接会话参数，Windows `.ps1` shim 优先回落至同目录 `.cmd`/`.exe`
- [x] 捕获 stdout/stderr 至 `output.log`，识别 `stderr` 中的权限拦截/未授权特征（避免退出码为 `0` 的假成功，标记为 `blocked`）
- [x] 单次执行受 `timeout_secs` 保护，Windows 下使用 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 与 `CREATE_NO_WINDOW` 静默托管并在超时或退出时销毁整棵进程树

### 3. CLI、专属 Skill 与实时监听
- [x] 新增 `loom automation <list|show|create|update|rm|enable|disable|pause-all|resume-all|run|runs|artifact>` CLI 子命令（支持 `--json`），`create` 默认 `enabled: false` 供人工核对启用
- [x] 在 `~/.loom/.agents/skills/loom-automation/SKILL.md` 注入自然语言创建与运维 Skill，并在 `~/.loom/AGENTS.md` 添加指引
- [x] 扩展 `spawn_loom_hub_watcher` 监听 `automations.json` 与 `automations/` 变更，推送独立 `automations-changed` 事件驱动界面无感刷新

### 4. Tauri 后台调度与通知（仅 Loom 运行期间）
- [x] 在 Tauri 后端启动轻量级 `std::thread::spawn` 调度线程，随应用与系统托盘驻留按分钟触发；启动恢复时对错过的定时任务默认不补跑（防雪崩）
- [x] 复用 `notification.rs`：失败 / 超时 / 疑似权限拦截默认必弹通知；成功按规则级 `notify_on_success` 开关弹出轻量通知；点击通知跳转至「自动化」页面对应规则

### 5. 前端「自动化」页面（位于「智能扩展」上方）
- [x] 在左侧栏、右侧栏与底部面板中，于「智能扩展」上方新增「自动化」入口（普通克制样式，存在未读失败/超时/拦截时显示轻量角标）
- [x] 页面复刻「智能扩展」左右分栏布局（宽屏左右分栏，窄屏上下两屏）：
  - 左侧：原生终端（`cwd = ~/.loom`），点击模板即可用自然语言对话创建/调试自动化
  - 右侧：规则管理面板（全局暂停、手动新建、绑定模板徽标、启停、立即运行、编辑、删除、交付产物 `result.md` 与 `output.log` 预览抽屉）
- [x] 遵循 UI 规范：尽量少用分割线、弹窗/抽屉使用实色不透明背景（`var(--bg-modal)`）且 `box-shadow: none`、无 Emoji

## Non-Goals
- 不建设可视化拖拽 DAG 流程编排器，不在一期实现 Git/文件事件触发
- 不在 GUI 页面内重造结构化聊天气泡 UI（自然语言创建统一走左侧原生终端 + Skill）
- 不提供云端托管执行，不向 Windows 计划任务/crontab 写入外部定时任务（仅在 Loom 运行期间生效）
- 不做离线错过任务雪崩补跑

## Technical Notes
- **单源执行逻辑**：`crates/core/src/automation_hub.rs` 统一提供数据模型、Cron 计算、原子读写、运行目录清理与无头调用计划构建，CLI 与 Tauri 调度器共用。
- **测试隔离**：核心存储与调度测试支持 `LOOM_AUTOMATION_HUB_DIR` / `LOOM_CONFIG_PATH` 重定向隔离，并使用 `ENV_TEST_MUTEX` 避免并发污染。
- **无新增 Cargo 依赖**：Cron 解析与 civil 日期换算基于纯 Rust 标准库实现，避免引入额外时间库。

## Acceptance Criteria
- [x] 可在 `~/.loom/automations.json` 中为已注册项目创建绑定不同 `Template` 的自动化规则，并随时启停、全局暂停或点击「立即运行」
- [x] 通过左侧终端 + `loom-automation` Skill 执行 `loom automation create` 后，规则默认暂停并实时出现在右侧面板
- [x] 到点触发或手动运行时，按模板隔离环境变量与工作目录静默执行，正确落盘 `output.log` / `result.md`，支持 `skip`/`replace` 并发策略与超时强杀
- [x] 失败/超时/拦截与开启成功通知的规则能触发系统通知并点击跳转回「自动化」页
- [x] 全量 Rust (`cargo check` / `clippy` / `test`) 与前端 (`lint` / `test` / `build`) 校验通过
