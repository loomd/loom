---
status: complete
created: 2026-12-11
priority: high
tags:
- skill
- core
- cli
depends_on:
- 094-087g-mcp-console-fixes-and-probe-cli
- 095-087h-skill-hub-sync-and-console
parent: 087-agent-mcp-skill-management
created_at: 2026-12-11T13:01:00.358227500Z
updated_at: 2026-12-11T13:21:12.449352600Z
completed_at: 2026-12-11T13:21:12.449352600Z
transitions:
- status: in-progress
  at: 2026-12-11T13:16:25.832610400Z
- status: complete
  at: 2026-12-11T13:21:12.449352600Z
---

# ~/.loom 工作区专属 loom-hub Skill 与双层注入

## Overview

为 ~/.loom 工作区注入专属 loom-hub 管理 Skill 与 AGENTS.md 双层指引，使所有在控制台左侧启动的 CLI Agent 开箱掌握密钥收纳（`$LOOM:KEY`）、MCP 握手测活自检、中转站扇出同步与 Skill 中转站编排 SOP。

## Requirements

- [x] skills.rs 新增 get_loom_hub_skill_content、get_loom_hub_agents_md_content 及 inject_loom_hub_workspace / inject_loom_hub_workspace_at。
- [x] 支持版本比对升级（含 HTML 注释 <!-- loom-version: x.y.z --> 解析）与 user-override: true 保护跳过。
- [x] 在 inject_loom_skills 与 Tauri get_loom_home_dir 中自动触发工作区双层注入，确保 ~/.loom/skills、~/.loom/.agents/skills/loom-hub/SKILL.md 与 ~/.loom/AGENTS.md 就位。
- [x] 全局 loom SKILL.md 补充 mcp-hub 与 skill-hub 子命令指引。

## Non-Goals

- 不向全局 ~/.agents/skills 写入中转站长篇运维 SOP，保持全局上下文轻量。

## Acceptance Criteria

- [x] core 单测覆盖首次注入、同版本幂等跳过、低版本升级与 user-override 保护。
- [x] harnspec validate 与全量校验通过。