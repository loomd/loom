---
status: complete
created: 2026-12-03
priority: high
tags:
- gui
- agent
- backend
- frontend
- agy
created_at: 2026-12-03T14:36:53.299668400Z
updated_at: 2026-12-03T14:38:40.729541Z
completed_at: 2026-12-03T14:38:40.729541Z
transitions:
- status: complete
  at: 2026-12-03T14:38:40.729541Z
---

# AGY 配置引导采用独立 settings.gemini.json 与 --settings 隔离

## Overview
在配置引导页写入 Antigravity CLI (agy) 自定义 Gemini API 配置时，不再向全局 settings.json 写入 modelProvider=gemini，而是写入独立的 settings.gemini.json，并在 Loom 运行模板中通过 --settings 参数会话级注入，确保 GCP Project 通道与自定义 API 通道无冲突共存。

## Requirements
- [x] 在 crates/core/src/agent_config.rs 新增 agy_gemini_config_path() 与 write_agy_config_to_paths()，写入 settings.gemini.json 并清理全局 settings.json 中遗留的 modelProvider
- [x] configure_agy_provider 返回 settings.gemini.json 路径
- [x] AgentManagementPage 保存 agy 配置时，在 Loom 运行模板 args 中注入 --settings <settings.gemini.json>
- [x] 同步更新本地 settings.gemini.json 与既有 Loom 自定义 API 模板参数
- [x] 补充 Rust 与前端单元测试并通过全量校验