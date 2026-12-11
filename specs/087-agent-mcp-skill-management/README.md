---
status: complete
created: 2026-12-10
priority: high
tags:
- agent
- mcp
- skill
created_at: 2026-12-10T15:42:37.579146100Z
updated_at: 2026-12-11T13:21:12.608676100Z
completed_at: 2026-12-11T13:21:12.608676100Z
transitions:
- status: in-progress
  at: 2026-12-11T03:26:22.116291300Z
- status: complete
  at: 2026-12-11T13:21:12.608676100Z
---





# 跨 Agent 的 MCP 与 Skill 管理

## 概览

在 Loom 中集中管理已探测到的 Agent 所配置的 MCP，并逐步加入 Skill 的可视化管理。两项能力都列为高优先级，先推进 MCP，再推进 Skill。

## 第一阶段：MCP 管理

- [x] 以 Loom 已发现的 Agent 清单为起点，集中展示各 Agent 的 MCP 配置、来源和可用的管理操作。覆盖范围随 Agent 适配扩展。
- [x] 管理入口兼容多种 Agent 和 MCP 类型，例如本地 stdio、远程 HTTP。保留各 Agent 的原生配置差异，标明可编辑、只读、暂不支持或读取失败的状态。
- [x] 对支持写入的配置，允许用户在 Loom 中新增和编辑条目，并在 Agent 支持时启用或停用条目。保存时标明目标 Agent 和配置作用域，保留其他条目及未编辑的字段。

## 第二阶段：Skill 可视化管理

- [x] 按 Agent 查看已发现的 Skill，展示来源、适用范围、当前状态及其描述的用途。
- [x] 在界面中预览和编辑 Skill 的说明、使用条件和正文。对支持状态切换的 Agent，展示可用的状态操作和生效范围。
- [x] 具体状态模型和编辑交互在设计阶段细化，界面区分已保存的配置和 Agent 当前报告的状态。

## 验收标准

- [x] Loom 能在同一入口列出至少两种已适配 Agent 的 MCP 配置，展示本地和远程类型，并对已探测但尚未适配的 Agent 说明当前状态。
- [x] 从 Loom 保存一项受支持的 MCP 配置后，重新读取时可见变更，其他配置内容保持原样。
- [x] 用户能从 Loom 看清一个 Skill 的用途、适用 Agent 和状态，预览并保存正文编辑，并根据 Agent 的能力看到对应的状态操作。

## 范围与关联

本规格覆盖已有 Agent 的 MCP 配置和 Skill 管理。首批可写 Agent、各配置作用域的适配顺序，以及 Skill 状态如何生效，在实现前细化。

相关规格为 `055-agent-auto-config-skill-ecosystem`（Loom 自带 Skill 自动分发）和 `085-cross-terminal-agent-orchestration`（经 CLI 与 MCP 编排 Agent 会话）。