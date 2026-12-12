---
status: complete
created: 2026-12-12
priority: high
tags:
- skill
- hub
- gui
- core
- refactor
created_at: 2026-12-12T11:56:26.316570900Z
updated_at: 2026-12-12T11:56:26.316570900Z
---

# Skill 管理与项目上下文工作区重构

## Overview

将散落在设置页全局库、项目页技能 Tab 与智能扩展 Skill Hub 中的 Skill 管理能力收口为分层清晰的一体化架构：

1. 退场设置页「全局库」（LibsTab）与 legacy global_docs / GlobalSkillModal / GlobalDocModal，启动时静默迁移存量 global_skills 至 Skill Hub（~/.loom/skills/），并在智能扩展控制台新增导入本地文件夹能力。
2. 新增通用多文件 Skill 可视化检视与轻量编辑模块（SkillInspectorView + SkillInspectorModal + MarkdownPreview），在智能扩展页以大尺寸模态框承载。
3. 保留项目页 agents-skills 标签页形态，将其内部重构为 Master-Detail 结构的项目上下文与 Skill 工作区（ProjectContextPanel），整合项目说明文档、项目级 Skill 检视/开关/与 Hub 双向流转、以及只读全局生效 Skill 参考区。

## Acceptance Criteria
- [x] 设置页移除全局库 Tab 与 legacy global_docs/global_skills UI，存量 global_skills 静默迁移至 ~/.loom/skills/
- [x] 智能扩展控制台支持导入本地 Skill 文件夹及大尺寸多文件可视化检视与微调
- [x] 项目页 agents-skills 重构为 Master-Detail 项目上下文工作区（项目文档 + 项目 Skill + 只读全局 Skill）
- [x] Rust 与前端全量检查、单元测试及 E2E 测试全部通过，harnspec validate 通过