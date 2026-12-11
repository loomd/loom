---
status: complete
created: 2026-12-11
priority: high
tags:
- mcp
- core
- tauri
parent: 087-agent-mcp-skill-management
created_at: 2026-12-11T03:08:26.492635200Z
updated_at: 2026-12-11T03:26:09.411749600Z
completed_at: 2026-12-11T03:26:09.411749600Z
transitions:
- status: in-progress
  at: 2026-12-11T03:08:36.738505600Z
- status: complete
  at: 2026-12-11T03:26:09.411749600Z
---

# MCP 配置适配层（Core 表驱动 + Tauri 命令面）

## Overview

为 Loom 建立首个表驱动的 MCP 适配层：统一读取已发现 Agent 的 MCP 条目（名称、传输类型、来源、状态），并对首批可写 Agent（opencode、zcode）提供 merge 保留的原子写入。本 Spec 是 087 第一阶段的后端部分。

## Requirements

- [x] `crates/core` 新增 MCP 适配模块，表驱动登记各 Agent 的 MCP 配置来源（路径 + 键形态）：opencode 为 `~/.config/opencode/opencode.json` 的 `mcp` 映射；zcode 为主 `~/.zcode/cli/config.json` 嵌套 `mcp.servers`，兼容 `~/.agents/mcp.json` 顶层 `mcpServers`（仅当主来源无条目时生效，需在状态中标明遮蔽关系）。（2026-12-11 用户拍板：zcode 仅保留主配置一套来源，旧版 `setting.json` 与 `~/.agents/mcp.json` 回退不再接入，与其他 Agent 对齐；多来源遮蔽机制作为通用能力保留。勘误 2026-12-11：实机复核 zcode-app-cli 4.1.x 官方 CONFIGURATION.md 与启动日志，运行时只读 `~/.zcode/cli/setting.json` 的 `mcp.servers`，`config.json` 属 v1 迁移遗留且不再同步——主来源已改回 `setting.json`，`config.json` 与 `~/.agents/mcp.json` 不再接入。）
- [x] 统一读接口：按 Agent 聚合 MCP 条目列表（name、transport=stdio/remote/unknown、目标摘要、enabled 状态、来源文件、原始值透传），能力标注为 可写/只读/暂不支持/读取失败 四态；文件缺失或解析失败返回结构化状态而非报错。
- [x] agy、mcode 实机确认无 MCP 配置面，登记为「暂不支持」。（勘误 2026-12-11：复核发现两者均有独立 MCP 配置面——mcode 为 `~/.minimax/mcp.json` 顶层 `mcpServers`；agy 为 `~/.gemini/config/mcp_config.json` 顶层 `mcpServers`（`~/.gemini/antigravity/mcp_config.json` 是指向它的链接）。均已移入适配表，`UNSUPPORTED_AGENTS` 清空。）
- [x] 写接口（仅可写 Agent）：新增、更新、删除条目；保存必须 merge 保留其他配置键与未编辑字段，沿用 tmp+rename 原子写模式。
- [x] 启停切换仅在 Agent schema 支持时暴露（opencode `enabled` 字段）；zcode 返回结构化「不支持启停」。（勘误 2026-12-11：zcode 官方文档确认条目 schema 支持可选 `enabled`、顶层键严格（多余键被静默丢弃）、`command` 必须为字符串 + `args` 数组——原「不支持启停」判定有误，`toggle_field` 已改为 `enabled`，`validate_entry` 对 zcode 同样做字符串 command 归一化；091 hub 适配跟进。）
- [x] Tauri 侧注册 `mcp_overview` / `mcp_upsert_entry` / `mcp_delete_entry` / `mcp_set_enabled` 命令。
- [x] core 层纯函数单测使用内存/临时数据，不读写真实用户配置目录。

## Non-Goals

- 不做项目级（workspace）作用域的 MCP 管理，本期仅全局用户级。
- 不支持 claude/codex 等 TOML 格式 Agent（需引入 toml 依赖，另立后续 Spec）。
- 不启动 MCP 进程、不做连通性探测。（2026-12-11 用户拍板增补：加入按条目的手动「测活」——stdio 拉起进程做 initialize 握手后即终止、http/sse 发 initialize 请求；仅由用户点击触发，保持禁止启动时自动探测的约束。）
- 不逆向 agy/mcode 配置来发明 MCP 支持。（勘误 2026-12-11：mcode 的 `~/.minimax/mcp.json` 与 agy 的 `~/.gemini/config/mcp_config.json` 均为其自身公开的配置文件，直接登记适配不属于逆向发明。）

## Technical Notes

- 现有可复用模式：`agent_config.rs` 的 `write_zcode_config_to_path`（merge 保留 + 原子写）、`get_agent_config_path` 路径解析。
- opencode 条目形态：`{type:"local"|"remote", command[], url, enabled, environment, headers}`。
- zcode 条目形态：Claude 风格 `{command, args, env}` 或 `{url, headers}`，`.zcode` 用嵌套 `mcp.servers`，`.agents/mcp.json` 用顶层 `mcpServers`（2026-12-11 起不再接入适配表）。
- mcode 条目形态（2026-12-11 补充）：`~/.minimax/mcp.json` 顶层 `mcpServers`，stdio 为 `{type:"stdio", command:"<字符串>", args[], env{}}`，远程为 `{type:"sse", url, headers{}}`；无启停字段。写入归一化由 `validate_entry` 完成（数组 command → 字符串 + args）。
- agy 条目形态（2026-12-11 补充）：`~/.gemini/config/mcp_config.json` 顶层 `mcpServers`，Claude 风格且不带 type 字段：stdio 为 `{command:"<字符串>", args[], env{}}`，远程为 `{url, headers?}`；无启停字段。写入归一化同 mcode，但不注入 `type`。

## Acceptance Criteria

- `mcp_overview` 一次返回全部已适配 Agent 的状态；opencode/zcode/mcode/agy 条目可见本地与远程两类（勘误 2026-12-11 后无「暂不支持」Agent）。
- 对可写 Agent 新增/编辑/删除后重新读取，变更可见且文件中其他键原样保留（单测断言）。
- 解析失败与遮蔽场景有明确状态字段，前端可区分展示。
