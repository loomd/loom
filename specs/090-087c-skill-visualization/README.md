---
status: complete
created: 2026-12-11
priority: medium
tags:
- gui
- skill
depends_on:
- 089-087b-mcp-skill-console-page
parent: 087-agent-mcp-skill-management
created_at: 2026-12-11T03:08:26.879858200Z
updated_at: 2026-12-11T03:26:10.967667600Z
completed_at: 2026-12-11T03:26:10.967667600Z
transitions:
- status: complete
  at: 2026-12-11T03:26:10.967667600Z
---

# Skill 可视化管理（控制台 Skill Tab）

## Overview

在 MCP/Skill 控制台右侧 Skill Tab 中，按 Agent 展示已发现 Skill 的来源、描述与状态，支持预览编辑正文与文件系统级启停。对应 087 第二阶段。

## Requirements

- [x] core 新增 skill 总览枚举：按已知根目录扫描（`~/.agents/skills` 共享/zcode、`~/.config/opencode/skills` opencode、`~/.claude/skills` 仅展示），解析每个条目的 SKILL.md frontmatter（name、description），标注 启用/停用/缺少 SKILL.md 状态与来源路径。
- [x] 启停遵循 Loom 现有约定：SKILL.md 与 SKILL.md.disabled 重命名（对齐 `storage/manager.rs` 项目 skill 逻辑）。
- [x] 编辑正文复用 082 的 `AgentConfigEditorModal`（Monaco）+ 现有 `read_text_file`/`write_text_file`。
- [x] Tauri 注册 `skills_overview` / `skill_set_enabled` 命令；Skill Tab 前端展示与状态操作。
- [x] 界面区分「已保存的文件状态」与 Agent 运行时报告能力（本期只呈现文件系统可见状态，并注明）。
- [x] core 枚举与状态判断纯函数单测（临时目录）。

## Non-Goals

- 不做 Skill 新装、下载、市场或跨 Agent 同步（055 的 loom skill 分发保持原样）。
- 不做 Agent 内部 skill 生效态（如 zcode skills.roots 动态解析）逆向。
- 不做项目级 skill 管理（现有功能保留在工作区）。

## Technical Notes

- 复用 `skills.rs` 已有目录常量（`get_skill_target_dirs`）与 frontmatter 解析惯例。
- 087 验收表述：「看清 Skill 的用途、适用 Agent 和状态，预览并保存正文编辑」。

## Acceptance Criteria

- Skill Tab 至少列出两个根目录下的条目，含名称、描述、来源、状态。
- 停用再启用后文件名与状态与既有约定一致；编辑保存后重读内容一致。
- 全量 cargo/前端校验通过。
