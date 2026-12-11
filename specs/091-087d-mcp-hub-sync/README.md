---
status: complete
created: 2026-12-11
priority: high
tags:
- core
- cli
- mcp
parent: 087-agent-mcp-skill-management
created_at: 2026-12-11T06:18:31.651062500Z
updated_at: 2026-12-11T06:40:23.632051100Z
completed_at: 2026-12-11T06:40:23.632051100Z
transitions:
- status: in-progress
  at: 2026-12-11T06:18:43.654501600Z
- status: complete
  at: 2026-12-11T06:40:23.632051100Z
---

# MCP 中转站（Hub）同步内核

## Overview

以 `~/.loom` 为 MCP 单一事实源（hub），通过声明式扇出同步写入各 Agent 原生配置文件，复用 088 适配层做形态归一化。AI 与人类经 `loom mcp-hub` CLI 管理 hub，GUI 后续（092）依赖同一内核。

## Requirements

- [x] core 新增 `mcp_hub.rs`：hub 存储 `~/.loom/mcp.json`（`version` + `servers` 映射），tmp/rename 原子写；server 字段：`transport(stdio|http|sse)`、`command`、`args[]`、`env{}`、`url`、`headers{}`、`enabled`、`targets`（Agent 名数组，`["all"]` 表示全部已适配 Agent）。
- [x] 三方合并台账 `~/.loom/mcp-ledger.json`：记录每个 (server, agent) 上次同步写入的条目 JSON 快照；同步判定——hub 条目变 → 重写托管条目；Agent 侧当前值与快照不一致（外部漂移）→ 报冲突默认不覆盖；`force` 强制覆盖并更新台账。
- [x] 删除回收：hub 移除条目后 sync 按台账从各目标 Agent 文件精确删除，绝不误删非 hub 创建的条目。
- [x] 形态转换 `to_agent_entry(hub_server, adapter)`：opencode（local/remote + environment + enabled + 数组 command）、zcode（mcp.servers + 字符串 command + args + env + `type: stdio|http|sse`，官方文档确认严格 schema 禁多余顶层键）、mcode（mcpServers + 字符串 command + args + env + type stdio/http/sse）、agy（同 mcode 但不注入 type）；与 088 `validate_entry` 归一化对齐并复用。（勘误 2026-12-11：zcode 原记「数组 command」有误，实为字符串 command，数组形态会触发 `command.trim is not a function`；同批确认 zcode 条目支持可选 `enabled`，088 适配表 toggle 已改为 `enabled`。）
- [x] `$LOOM:` 引用展开：env/headers 值形如 `$LOOM:KEY` 在同步时刻经 storage manager `get_global_env_vars()` 解析为字面量；引用缺失时该 (server,agent) 标记冲突并说明原因。
- [x] `loom mcp-hub` CLI 子命令：`list`、`add`（name + command/url + args + env k=v + targets + enabled）、`rm`、`diff`（逐 server×Agent 状态）、`sync`（`--force`、`--agent` 过滤）；支持 JSON 输出、结构化退出码。
- [x] Tauri 命令：`hub_overview` / `hub_upsert` / `hub_delete` / `hub_diff` / `hub_sync`（spawn_blocking）。
- [x] core 单测用临时目录（hub/ledger 路径支持 env 覆盖，如 `LOOM_MCP_HUB_DIR`），不读写真实 `~/.loom`；覆盖：装载/保存、三方判定、形态转换、$LOOM 展开、删除回收。

## Non-Goals

- 不做文件监听自动同步；不做运行时网关（`mcp-hub serve` 另立 Spec）。
- 不做 Agent 存量条目一键导入 hub（另立后续 Spec）。
- 台账不使用加密哈希（快照全文比对即可，避免新增依赖）。

## Technical Notes

- hub/ledger 路径基于 `cli_install::loom_home_dir()`；同步目标仅限 088 表中 `capability == writable` 且 targets 命中的 Agent，且只同步 `enabled` 条目。
- 写入沿用 `write_atomic`（tmp+rename）；条目快照用 `serde_json::to_string` 稳定形态比较。
- env 敏感值：CLI `list`/GUI 展示仅键名，不回落明文值（对齐 088 控制台惯例）。

## Acceptance Criteria

- `loom mcp-hub add` + `sync` 后目标 Agent 配置文件出现正确形态条目；`diff` 显示 synced。
- 外部改动 Agent 侧条目后 `sync` 报 drifted/conflict 且不覆盖；`--force` 覆盖并更新台账。
- hub `rm` + `sync` 后 Agent 文件该条目移除，非托管条目原样保留。
- `cargo check --all-targets`、`cargo clippy --all-targets`、`cargo test --workspace` 全绿。
