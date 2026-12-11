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

- [x] `crates/core` 新增 MCP 适配模块，表驱动登记各 Agent 的 MCP 配置来源（路径 + 键形态）：opencode 为 `~/.config/opencode/opencode.json` 的 `mcp` 映射；zcode 为主 `~/.zcode/cli/config.json` 嵌套 `mcp.servers`，兼容 `~/.agents/mcp.json` 顶层 `mcpServers`（仅当主来源无条目时生效，需在状态中标明遮蔽关系）。
- [x] 统一读接口：按 Agent 聚合 MCP 条目列表（name、transport=stdio/remote/unknown、目标摘要、enabled 状态、来源文件、原始值透传），能力标注为 可写/只读/暂不支持/读取失败 四态；文件缺失或解析失败返回结构化状态而非报错。
- [x] agy、mcode 实机确认无 MCP 配置面，登记为「暂不支持」。
- [x] 写接口（仅可写 Agent）：新增、更新、删除条目；保存必须 merge 保留其他配置键与未编辑字段，沿用 tmp+rename 原子写模式。
- [x] 启停切换仅在 Agent schema 支持时暴露（opencode `enabled` 字段）；zcode 返回结构化「不支持启停」。
- [x] Tauri 侧注册 `mcp_overview` / `mcp_upsert_entry` / `mcp_delete_entry` / `mcp_set_enabled` 命令。
- [x] core 层纯函数单测使用内存/临时数据，不读写真实用户配置目录。

## Non-Goals

- 不做项目级（workspace）作用域的 MCP 管理，本期仅全局用户级。
- 不支持 claude/codex 等 TOML 格式 Agent（需引入 toml 依赖，另立后续 Spec）。
- 不启动 MCP 进程、不做连通性探测。
- 不逆向 agy/mcode 配置来发明 MCP 支持。

## Technical Notes

- 现有可复用模式：`agent_config.rs` 的 `write_zcode_config_to_path`（merge 保留 + 原子写）、`get_agent_config_path` 路径解析。
- opencode 条目形态：`{type:"local"|"remote", command[], url, enabled, environment, headers}`。
- zcode 条目形态：Claude 风格 `{command, args, env}` 或 `{url, headers}`，`.zcode` 用嵌套 `mcp.servers`，`.agents/mcp.json` 用顶层 `mcpServers`。

## Acceptance Criteria

- `mcp_overview` 一次返回全部已适配 Agent 的状态；opencode/zcode 条目可见本地与远程两类；agy/mcode 显示暂不支持说明。
- 对可写 Agent 新增/编辑/删除后重新读取，变更可见且文件中其他键原样保留（单测断言）。
- 解析失败与遮蔽场景有明确状态字段，前端可区分展示。
