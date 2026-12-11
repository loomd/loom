---
status: complete
created: 2026-12-11
priority: high
tags:
- skill
- core
- cli
- gui
parent: 087-agent-mcp-skill-management
created_at: 2026-12-11T13:00:54.076624700Z
updated_at: 2026-12-11T13:21:12.296346500Z
completed_at: 2026-12-11T13:21:12.296346500Z
transitions:
- status: in-progress
  at: 2026-12-11T13:09:30.136757600Z
- status: complete
  at: 2026-12-11T13:21:12.296346500Z
---

# Skill 中转站（Skill Hub）同步内核与控制台

## Overview

将 Skill 管理对称升级为 ~/.loom 中转站模式：扩展 skill_console 覆盖五根目录，新增 skill_hub.rs 实现基于目录真身与内容指纹台账的三方同步/回收/收集，提供 loom skill-hub CLI 与控制台对称 UI。

## Requirements

- [x] skill_console.rs 扩展至 opencode/mcode/zcode/agy（可写）与 claude（只读）五根目录，并支持环境变量沙箱覆盖。
- [x] 新增 core skill_hub.rs：~/.loom/skills/<name>/ 文件夹真身 + skill-hub.json + skill-ledger.json 目录指纹三方对比同步、原子目录替换、冲突保护、删除精准回收、磁盘自动纳管与一键收集。
- [x] 新增 loom skill-hub <list|add|rm|diff|sync|collect> CLI 子命令，复用结构化退出码约定。
- [x] Tauri 注册 skill_hub_* 命令面；控制台 Skill Tab 对称升级为「中转站 + 各 Agent」视图，支持新建脚手架、配置目标、Monaco 编辑正文、收集、同步、单卡强制覆盖与删除回收。

## Non-Goals

- 保留 storage/manager.rs 既有 GlobalSkillTemplate 项目导入能力不破坏。

## Acceptance Criteria

- [x] core 单测覆盖多文件 Skill 同步、外部漂移 conflict、skill_filter 强制覆盖、删除精准回收、collect 合并/冲突/跳过保留名与幂等。
- [x] CLI E2E 测试覆盖 loom skill-hub 完整生命周期。