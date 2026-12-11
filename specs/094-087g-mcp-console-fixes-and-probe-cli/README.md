---
status: complete
created: 2026-12-11
priority: high
tags:
- mcp
- gui
- cli
- core
parent: 087-agent-mcp-skill-management
created_at: 2026-12-11T13:00:53.953507200Z
updated_at: 2026-12-11T13:21:12.160387300Z
completed_at: 2026-12-11T13:21:12.160387300Z
transitions:
- status: in-progress
  at: 2026-12-11T13:01:10.458824800Z
- status: complete
  at: 2026-12-11T13:21:12.160387300Z
---

# MCP 控制台修复、单条强制同步、测活闭环与实时刷新

## Overview

修复 MCP/Skill 控制台二期的已知缺陷，补齐单条目强制同步与中转站握手测活闭环，为左栏终端注入 ~/.loom/bin PATH，并在后端监听 ~/.loom 文件变更自动刷新控制台。

## Requirements

- [x] 修复 McpEntryModal 中 zcode 缺失 env/enabled 支持的问题，以及命令按空白切分破坏含空格路径的问题（新增引号安全解析与格式化工具函数）。
- [x] hub_sync 增加 server_filter 支持（CLI 增加 --server），前端单卡强制覆盖仅作用于当前条目；单 Agent 视图展示中转站托管标识及编辑提示。
- [x] Core 抽取 probe_raw_entry 与 hub_probe_server，CLI 新增 loom mcp-hub probe <name>，Tauri 注册 hub_probe_entry，中转站卡片增加测活按钮与结果徽章。
- [x] pty.rs 的 fresh_path_value 前置注入 ~/.loom/bin（dev 下含 current_exe 目录）并统一清理大小写 PATH 键；Tauri 新增 spawn_loom_hub_watcher 发送 hub-changed 事件触发前端静默刷新。

## Non-Goals

- 不修改 ProjectWorkspace 的业务终端布局与灯态逻辑。

## Acceptance Criteria

- [x] 单测覆盖引号命令解析、server_filter 隔离覆盖、hub_probe 缺失变量与不存在条目处理、前端 zcode 弹窗与单卡强制覆盖行为。
- [x] cargo check/clippy/test 与前端 tsc/lint/test 全绿。