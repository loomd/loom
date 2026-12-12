---
status: complete
created: 2026-12-12
priority: high
tags:
- core
- cli
- gui
- frontend
- mcp
depends_on:
- 091-087d-mcp-hub-sync
- 092-087e-mcp-hub-console
- 097-mcp-skill-console-ethereal-ui
created_at: 2026-12-12T13:13:11.400419400Z
updated_at: 2026-12-12T13:25:04.167150700Z
completed_at: 2026-12-12T13:25:04.167150700Z
transitions:
- status: complete
  at: 2026-12-12T13:25:04.167150700Z
---

# MCP 商店接入与右栏推进式导航

## Overview

在 Loom「智能扩展」控制台（McpSkillConsolePage.tsx）与核心层中引入双层 MCP 商店体系：内置精选热门目录（Curated）+ 标准 MCP Registry v0.1 客户端（GitHub api.mcp.github.com、Official registry.modelcontextprotocol.io 及自定义 Registry URL），一键生成 HubServer 写入 ~/.loom/mcp.json 并联动 $LOOM:KEY 全局密钥变量与四端 Agent 同步；前端全程采用右栏推进式多级视图（不弹窗），保持左侧运行模板与终端区活跃。

## Requirements

- [x] 升级 mcp_hub 的 expand_refs 与 collect_vars_if_needed，支持整值与内联 `$LOOM:KEY` 变量替换（如 `Bearer $LOOM:TOKEN`）。
- [x] 在 crates/core 新增 mcp_registry 模块与 i18n 双语词条，实现精选目录（16 个高频 MCP）、MCP Registry v0.1 适配器、mcp-registry.json 持久化及仅基于 which 的只读运行时探测。
- [x] 新增 loom mcp-hub search CLI 子命令与 mcp_registry_get_settings / mcp_registry_save_settings / mcp_registry_search 三个 Tauri IPC 命令及前端 API 封装。
- [x] 在 McpSkillConsolePage 右侧实现推进式双层商店导航（控制台 <-> 商店目录 <-> 单条目安装配置），不使用弹窗，支持源切换、分类筛选、防误覆盖提示、参数/目录选择、`$LOOM:KEY` 密钥创建与一键安装同步。
- [x] 补充前后端单元测试，覆盖内联密钥展开、Registry 解析、CLI/API 绑定与右栏推进安装流，通过全部 Rust 与前端校验。

## Non-Goals

- 不自动扫描或执行未经用户显式配置的第三方二进制程序（运行时检测严格仅用 which 枚举）。
- 不实现自动更新已安装 MCP 包版本或自建第三方社区审核后台。
- 不改动左侧运行模板列表与终端启动契约及既有 MCP Hub 编辑弹窗逻辑。

## Acceptance Criteria

- [x] 用户在右栏点击「浏览商店」可平滑推进到商店目录，支持切换精选/GitHub/Official/自定义源并检索分页加载。
- [x] 选择商店条目推进到安装配置页后，可按安装方式动态填参、绑定或新建 `$LOOM:KEY` 并直接写入 Hub 且可选同步至目标 Agent。
- [x] 全程零额外弹窗遮罩（.modal-overlay 数为 0），Esc 与返回按钮逐级退出，左侧运行区保持不受干扰。
- [x] cargo check / clippy / test --workspace、npm run lint / test / build 与 harnspec validate 全部通过。