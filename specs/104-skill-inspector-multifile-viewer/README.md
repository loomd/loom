---
status: complete
created: 2026-12-12
priority: high
tags:
- skill
- inspector
- markdown
- gui
parent: 102-skill-management-and-context-refactor
created_at: 2026-12-12T11:56:34.785618Z
updated_at: 2026-12-12T11:56:34.785618Z
---

# 多文件 Skill 可视化检视与大尺寸模态框

## Overview

为预览优先、微调为辅的 Skill 消费体验构建零外部依赖 MarkdownPreview、SkillInspectorView 与大尺寸 SkillInspectorModal（min(94vw, 1040px) × min(88vh, 780px)），并支撑多文件树浏览、相对路径跳转、新建文件与 Monaco 轻量编辑。

## Tasks
- [x] Core: skill_console::inspect_skill_dir 递归扫描目录、规范化 multiline frontmatter 解析
- [x] Tauri: 注册 skill_inspect_dir IPC 命令
- [x] Frontend: 实现 parseSkillMarkdown / MarkdownPreview（无 dangerouslySetInnerHTML）与 FileEditor onSaved 回调
- [x] Frontend: 实现 SkillInspectorView、SkillInspectorModal 并接入 McpSkillConsolePage