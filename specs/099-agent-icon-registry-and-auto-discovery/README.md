---
status: complete
created: 2026-12-12
priority: high
tags:
- icons
- backend
- agent-discovery
parent: agent-config-simplification-and-icons
created_at: 2026-12-12T07:07:23.045922700Z
updated_at: 2026-12-12T07:31:54.727403100Z
completed_at: 2026-12-12T07:31:54.727403100Z
transitions:
- status: complete
  at: 2026-12-12T07:31:54.727403100Z
---

# 内置 Agent 图标库与自动工具探测注册

## Overview

为 Loom 内置 37+ 高清矢量 SVG 图标（源自 lobehub/lobe-icons 等开源仓库）及补充极简单色内联图标，覆盖 40+ 常见 AI Agent CLI；在后端 `loom_core` 新增无感白名单自动同步与单命令解析注册能力（严格遵循禁止执行外部未知二进制的安全约束）。

## Tasks

- [x] 下载并内置 37+ 矢量图标至 `crates/gui/frontend/src/assets/agents/` 并配置主题自适应 CSS
- [x] 新建 `AgentIcon.tsx` (`resolveAgentBrand` 与 `<AgentIcon />`) 覆盖 40+ Agent 识别
- [x] Rust 后端公开 `check_executable`、扩展 `KNOWN_AGENTS`、实现 `sync_known_agent_tools` 与 `resolve_or_register_cli_tool`
- [x] Tauri IPC 与前端 `api.ts` 暴露新命令并补充前后端单元测试