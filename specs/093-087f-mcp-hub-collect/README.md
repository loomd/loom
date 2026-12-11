---
status: complete
created: 2026-12-11
priority: high
tags:
- core
- cli
- gui
- mcp
depends_on:
- 091-087d-mcp-hub-sync
parent: 087-agent-mcp-skill-management
created_at: 2026-12-11T07:58:17.572670200Z
updated_at: 2026-12-11T08:25:00Z
completed_at: 2026-12-11T08:25:00Z
transitions:
- status: in-progress
  at: 2026-12-11T07:58:17.572670200Z
- status: complete
  at: 2026-12-11T08:25:00Z
---

# MCP 收集（一键汇聚各 Agent 存量条目入 hub）

## Overview

091 的 hub 是「先建后发」，存量散落在各 Agent 配置里的 MCP 条目没有入口进 hub。本 Spec 补上反向通道：中转站 tab 提供「收集」按钮（CLI 对应 `loom mcp-hub collect`），一键把所有可写 Agent 已注册的原生条目逆向归一后导入 hub，并按导入时的 Agent 原生值直接登记台账快照——收集本身绝不反写任何 Agent 文件。

## Requirements

- [x] core `from_agent_entry(raw) -> Option<HubServer>`：各家原生形态 → hub 中性形态的逆向归一。识别 `command`（字符串或数组，数组首元素为命令其余为参数）、`args`、`env`/`environment`、`url`、`headers`、`type`（local/stdio→stdio；remote/http→http；sse→sse；缺省按 command/url 推断）、`enabled`；command 与 url 双缺或无法识别返回 None。与 `to_agent_entry` 构成回环（规范形态往返恒等）。
- [x] core `hub_collect() -> HubCollectReport`：扫描 `mcp_overview()` 全部可写 Agent 条目，逐条归一并入库——
  - 同名条目跨 Agent 且归一后内容一致 → 合并为一条 hub 条目，`targets` = 发现它的 Agent 列表（显式列举，不用 `all`）；
  - 同名不同内容 → 适配器顺序先到者入 hub，后来者计入 `conflicts` 跳过；
  - hub 已有同名 → 跳过（`skipped_existing`，hub 事实源不被收集覆盖）；
  - Agent 侧停用条目（`enabled == false`）→ 跳过（`skipped_disabled`）：hub 的 enabled=false 语义是「回收不下发」，与 Agent 侧「存在但禁用」不同，强行导入会在下一次 sync 触发 pending_remove 误删；
  - 无法识别 → `failed`。
- [x] 台账即导入即登记：每个导入 (server, agent) 的快照写 Agent 文件**当时的原生值**。此后 diff 判定——回环恒等者 `synced`；原生形态与 hub 规范形态有差异者 `pending_update`（首次 sync 时归一化，如补 `type`/`enabled` 键）；收集动作本身不写任何 Agent 文件。
- [x] 报告只含计数与条目名（名称非敏感），不含 env/headers 明文值。
- [x] CLI `loom mcp-hub collect`：人读汇总 + `--json`；退出码 0 正常（skipped/conflict 不算失败），写盘失败 3。
- [x] Tauri 命令 `hub_collect`（spawn_blocking）；前端中转站 tab 工具栏加「收集」按钮（`同步` 左侧），进行中禁用并显示收集中文案，完成后 toast 汇总并刷新 hub 总览与 MCP overview。
- [x] core 单测（沙箱目录）：`from_agent_entry` 四 Agent 回环 + 变体形态；`hub_collect` 合并/冲突/停用跳过/已有跳过/幂等（二次收集零新增）。

## Non-Goals

- 不做收集预览/候选勾选（用户拍板：一键直接收）。
- 不做名称重命名裁决 UI（同名不同形按先到先得 + 报告计数，细节走 `hub_diff` 查看）。
- 不改动 sync 的三方判定语义；收集产生的 `pending_update` 由下一次显式 sync 正常归一。

## Technical Notes

- `mcp_overview()` 是只读扫描，收集入口沿用；opencode/agy 路径不可沙箱重定向，单测断言只针对测试注入的唯一前缀名，不做总量断言。
- 落盘复用 `save_hub`/`save_ledger` 单次原子写；`targets` 由发现 Agent 顺序（适配器表序）生成。
- 回环保真度已知损耗：hub schema 不承载各家额外键（如 `timeoutMs`、`cwd`），首次 sync 归一化时会被丢弃——在收集按钮 title 与 spec 明示，不做字段透传（避免 hub 变成各家方言垃圾桶）。

## Acceptance Criteria

- 真机：中转站 tab 点「收集」→ hub 出现各 Agent 存量条目（targets 正确）、台账有快照、Agent 配置文件时间戳不变；再点一次 → 汇总全为跳过；随后 `sync` 正常按三方判定执行。
- `loom mcp-hub collect --json` 输出结构化报告；重复执行幂等。
- `cargo check --all-targets`、`cargo clippy --all-targets`、`cargo test --workspace`、前端 `tsc -b --noEmit`/`npm run lint`/`npm test` 全绿。

## 实现追加（2026-12-11）

- 落点：`from_agent_entry` / `HubCollectReport` / `hub_collect` 位于 `crates/core/src/mcp_hub.rs` 收集导入段；CLI `loom mcp-hub collect` 位于 `crates/cli/src/main.rs`；Tauri `hub_collect`（spawn_blocking）注册于 `crates/gui/src-tauri/src/main.rs`；前端按钮在 `McpSkillConsolePage.tsx` 中转站工具栏「同步」左侧；i18n 四键（collect/collecting/collectTitle/collectResult）中英齐备。
- 全量校验结果：Rust 三件套全绿（clippy 零告警，`question_mark` 建议已收敛为 `server.url.as_ref()?;`）；前端 tsc/lint/test 308/308 全绿。
- 真机冒烟（临时 `LOOM_MCP_HUB_DIR`，不触碰 `~/.loom`）：首轮 `imported=5`（accure/figma/rem0-memory/searchXNg/tavily）、`conflicts=3`；二轮零新增、`skipped_existing=12`，幂等成立。
- 同名异形裁决按适配器表序先到先得（opencode → mcode → zcode → agy），落败方仅计 `conflicts`，细节靠 `hub_diff` 比对。
- 停用条目跳过为双重判定：`entry.enabled == Some(false)` 之外补 `raw.enabled == false` 兜底——mcode 无 toggle_field 时仅 raw 携带该键。
- 台账快照 = 导入时 Agent 原生 raw 值：回环恒等条目 diff 即 `synced`；缺 `type` 等键者显示 `pending_update`，由下一次显式 sync 归一，收集本身零反写。
