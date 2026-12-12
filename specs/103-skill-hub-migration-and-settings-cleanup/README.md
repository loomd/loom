---
status: complete
created: 2026-12-12
priority: high
tags:
- skill
- hub
- settings
- migration
parent: 102-skill-management-and-context-refactor
created_at: 2026-12-12T11:56:34.665998800Z
updated_at: 2026-12-12T11:56:34.665998800Z
---

# Skill Hub 存量迁移、目录导入与设置页全局库退场

## Overview

下线设置页全局库（LibsTab）与 legacy global_docs/GlobalSkillModal/GlobalDocModal，在应用启动时将 loom.json 中的存量 global_skills 静默迁移至 Skill Hub（~/.loom/skills/），并在智能扩展控制台补齐本地目录导入入口。

## Tasks
- [x] Core: 删除 GlobalDocTemplate 与 legacy global_skills/global_docs CRUD 方法，新增 migrate_legacy_global_skills() 与 take_legacy_global_skills()
- [x] Core: skill_hub_upsert 支持 from_dir 目录导入并统一 SKILL.md 命名
- [x] Tauri: 清理 legacy global_skills/global_docs IPC 命令，更新 skill_hub_upsert 并在启动线程触发迁移
- [x] Frontend: 移除 LibsTab/GlobalSkillModal/GlobalDocModal 与 SettingsPage 顶部子导航，智能扩展增加「导入文件夹」入口