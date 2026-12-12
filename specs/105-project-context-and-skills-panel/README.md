---
status: complete
created: 2026-12-12
priority: high
tags:
- project
- context
- skill
- gui
parent: 102-skill-management-and-context-refactor
created_at: 2026-12-12T11:56:34.925233500Z
updated_at: 2026-12-12T11:56:34.925233500Z
---

# 项目页 Master-Detail 上下文与 Skill 工作区

## Overview

保留项目页 agents-skills Tab 载体，内部全面升级为 Master-Detail ProjectContextPanel：左侧分组展示项目文档、项目专属 Skill 与只读全局生效 Skill；右侧嵌入 Markdown 检视/微调工作画布，打通从全局 Skill Hub 引入及项目 Skill 收录至中转站的双向流转。

## Tasks
- [x] Core: 重写 get_project_skills 直接扫描 .agents/skills 与 .claude/skills（脱钩 skills-lock.json），补全 in_hub/file_count/frontmatter；实现 import_hub_skill_to_project、promote_project_skill_to_hub、delete_project_skill；增强 scan_project_agent_docs
- [x] Tauri: 注册项目 Skill 新命令并同步更新 toggle_project_skill scope 参数
- [x] Frontend: 实现 ProjectContextPanel 与 ProjectWorkspace 集成，清理 useWorkspaceData 与旧版模态框