use std::fs;
use std::path::{Path, PathBuf};

pub const LOOM_SKILL_VERSION: &str = env!("CARGO_PKG_VERSION");

pub fn get_loom_skill_content() -> String {
    format!(
        r#"---
name: loom
version: {}
description: Loom CLI and Workspace management integration for AI Agents
---

# Loom Skill for AI Agents

This skill enables AI agents to interact with and manage the Loom environment, tools, templates, and workspace processes using the `loom` CLI.

## Core Rules

- **CRITICAL**: Never directly edit the `loom.json` configuration file. Always use the `loom` CLI commands for reading, adding, updating, or deleting resources.
- **SECURITY**: Never spawn or execute discovered CLI tools/executables found during directory scans.

## Step 0: Verify Loom CLI Availability

Before doing anything else, confirm the `loom` CLI is installed and callable:
- Run `loom --version`. If the command fails (binary not found, or non-zero exit code), the CLI is unavailable — stop this workflow immediately and report to the user. Do not proceed with any other step.

## Capabilities & Commands

### 1. View & Manage Projects
- List all projects: `loom project list [--json]`
- Add project: `loom project add <name> <root_path>`
- Delete project: `loom project delete <id-or-name>`
- Reorder projects: `loom project reorder <id1> <id2>...`

### 2. Manage Run Templates (agents)
Templates define how to launch an agent/tool in the Loom workspace (parameters, env vars, working dir).
- List all templates: `loom template list [--json]`
- List templates for a specific agent: `loom template list --agent <agent-name> [--json]`
- Add a template: `loom template add --agent <agent-name-or-id> --name <template-name> [--arg=<arg>]... [--env KEY=VALUE]... [--pwd <dir>] [--env-mode <inherit|isolated>]`
  - **Important**: When passing arguments starting with `-` or `--` (e.g. `--model`), always use the equals syntax `--arg=--model` to avoid CLI flag parsing conflicts.
- Edit a template: `loom template edit --id <id> [--name <template-name>] [--arg=<arg>]... [--env KEY=VALUE]... [--pwd <dir>] [--env-mode <inherit|isolated>]`
- Delete a template: `loom template delete --agent <agent-name-or-id> --name <template-name>`
- Reorder templates: `loom template reorder <id1> <id2>...`

`--agent` accepts a registered tool name, alias or id. Newly added templates make a derivable agent appear in the Loom overview (derive) panel in real time.

### 3. Environment Variables
- List global env vars: `loom env list [--json]`
- Set global env var: `loom env set <key> <value> [description]`
- Delete global env var: `loom env delete <id-or-key>`

### 4. System Status & Tools
- List registered CLI tools: `loom tool list [--json]` (or `loom list [--json]`)
- Search registered CLI tools: `loom tool search <query> [--json]` (or `loom search <query> [--json]`)

### 5. Cross-Agent MCP, Skill & Plugin Hub
- Manage MCP hub (`~/.loom/mcp.json`): `loom mcp-hub <list|add|rm|diff|sync|collect|probe>`
- Manage Skill hub (`~/.loom/skills/`): `loom skill-hub <list|add|rm|diff|sync|collect|group|group-rename|enable|disable>`
  - Supports custom groups via `--group <name>` on `add`, `loom skill-hub group <names...> --set <group>|--clear`, `group-rename <old> --to <new>|--dissolve`, and batch `enable`/`disable` by names or `--group`.
- Manage Plugin hub (`~/.loom/plugins.json`): `loom plugin-hub <list|add|import|rm|diff|sync>`

### 6. Global UI Tab Plugins (Live AI-Drawn Tabs)
- Global UI plugins live in `~/.loom/ui-plugins/<id>/` (Dev mode: `~/.loom-dev/ui-plugins/<id>/`, or `$LOOM_HOME_DIR/ui-plugins/<id>/`).
- Before creating or updating a UI Tab plugin, read `~/.loom/.agents/skills/loom-ui-plugin/SKILL.md` (or `~/.loom-dev/.agents/skills/loom-ui-plugin/SKILL.md` in Dev mode).
"#,
        LOOM_SKILL_VERSION
    )
}

/// 生成 `~/.loom/.agents/skills/loom-hub/SKILL.md`：控制台左侧智能扩展工作区专属管理 Skill。
pub fn get_loom_hub_skill_content() -> String {
    format!(
        r#"---
name: loom-hub
version: {ver}
description: Loom 智能扩展中转站运维指南。在 ~/.loom 目录内通过 loom mcp-hub 与 loom skill-hub 统一管理跨 Agent 的 MCP 服务与全局 Skill，含密钥收纳、测活自检与冲突处理。
---

# Loom 智能扩展中转站（`~/.loom`）运维指南

当前工作区 `~/.loom` 是 Loom 的全局扩展中转站（Hub），作为各 Agent（`opencode`、`mcode`、`zcode`、`agy` 等）的单一事实源。

## 核心原则

1. **严禁直接手改各 Agent 原生配置文件**（如 `~/.config/opencode/opencode.json`、`~/.zcode/cli/setting.json`、`~/.minimax/mcp.json`、`~/.gemini/config/mcp_config.json`）或手动篡改 `*-ledger.json` 台账；一切增删改查、收集与扇出同步必须通过 `loom` CLI 完成。
2. **先验证 CLI 可用与来源**：在当前工作区直接执行 `loom --version`（勿盲目绕过配置路径或硬编码其他环境目录）；若提示找不到命令或行为异常，用 `Get-Command loom`（Windows）或 `which loom`（macOS/Linux）确认命中来源是否与当前 Loom 实例一致（Dev 模式下应命中 `target/debug/loom.exe`）。
3. **PowerShell 参数防展开提醒（Windows 必读）**：向 `--env` 或 `--header` 传递 `$LOOM:KEY` 引用时，**必须使用单引号包裹**（例如 `--env 'TAVILY_API_KEY=$LOOM:TAVILY_API_KEY'`），防止 PowerShell 将 `$LOOM:` 展开为空字符串；连字符参数值必须使用等号语法（如 `--arg=-y`）。

---

## 一、MCP 中转站全流程 SOP

### 1. 查询现状与差异
- 查看中转站条目及各 Agent 同步态：`loom mcp-hub list --json`
- 查看未同步详情与冲突原因：`loom mcp-hub diff --json`
- 一键收集各 Agent 存量原生条目入中转站（只写 `~/.loom`，不改 Agent 文件）：`loom mcp-hub collect --json`

### 2. 密钥优先收纳（严禁到处散落明文密钥）
当 MCP 需要 API Key、Token 或认证 Header 时：
1. 先查已有全局变量：`loom env list --json`
2. 若尚未收录或用户提供了新密钥，先存入 Loom 全局变量：`loom env set <KEY_NAME> <VALUE> "<用途说明>"`
3. 在中转站条目中以 `$LOOM:<KEY_NAME>` 引用，Loom 会在 `sync` 与 `probe` 时刻自动展开，且台账列表对外只露键名。

### 3. 新增 / 更新 -> 握手测活 -> 扇出同步（推荐标准闭环）
1. **写入中转站**：
   - 本地 stdio MCP：
     `loom mcp-hub add <name> --command <exe> --arg=-y --arg=<pkg> --env 'KEY=$LOOM:KEY' --target all`
   - 远程 HTTP / SSE MCP：
     `loom mcp-hub add <name> --transport http --url https://example.com/mcp --header 'Authorization=$LOOM:AUTH_TOKEN' --target all`
   - 支持 `--target opencode,zcode` 指定部分 Agent，或加 `--disabled` 暂不投递。
2. **握手测活自检（先测通再同步）**：
   - 运行 `loom mcp-hub probe <name> --json`
   - 确认返回 `"state": "alive"`；若返回 `"dead"`（如包名拼写错误、缺少 `$LOOM:` 变量、端点不可达），根据 `code` / `detail` 当场修正并复测。
3. **扇出同步到各 Agent**：
   - 正常同步：`loom mcp-hub sync --server <name> --json`（或全量 `loom mcp-hub sync --json`）
   - 退出码语义：`0` 全部落定；`2` 存在 `conflict` 或 `env_missing` 被安全跳过；`3` 执行失败。

### 4. 冲突处理与安全回收
- 出现 `conflict` 代表 Agent 侧配置在外部被手动改过。**先运行 `loom mcp-hub diff --json` 向用户说明差异并确认**，得到确认后再用：
  `loom mcp-hub sync --server <name> --force`
- 移除 MCP：`loom mcp-hub rm <name>`，随后运行 `loom mcp-hub sync --server <name>` 依据台账精确回收各 Agent 侧托管条目（非中转站创建的条目不会被误删）。

---

## 二、全局 Skill 中转站全流程 SOP

Skill 中转站真身目录位于 `./skills/<skill-name>/`，分发配置为 `./skill-hub.json`。

### 1. 查询与收集存量 Skill
- 查看状态：`loom skill-hub list --json`
- 查看差异：`loom skill-hub diff --json`
- 从各可写 Agent 全局目录收集存量启用的 Skill 入中转站：`loom skill-hub collect --json`

### 2. 创建或更新 Skill
- **方式 A（单文件快速创建）**：
  `loom skill-hub add <name> --description "<适用场景描述>" --body "<Markdown 正文>" --target all [--group "<分组名>"]`
- **方式 B（多文件完整 Skill，含 `references/` / `scripts/`）**：
  直接在 `./skills/<name>/` 下编写 `SKILL.md`（带 `name`、`description` frontmatter）及附属文件，再执行 `loom skill-hub list`（会自动纳管）或 `loom skill-hub add <name> --target all` 配置目标。
- **方式 C（从现有目录导入）**：
  `loom skill-hub add <name> --from <source_dir> --target all [--group "<分组名>"]`

### 3. 同步、强覆与回收
- 同步全部或指定条目：`loom skill-hub sync [--skill <name>] [--agent <agent>] --json`
- 确认覆盖外部改动：`loom skill-hub sync --skill <name> --force`
- 删除并从各 Agent 精确回收：`loom skill-hub rm <name>` 后执行 `loom skill-hub sync --skill <name>`

### 4. 自定义分组与批量启停管理
`loom skill-hub list --json` 返回的 `group` 字段表示自定义分组名（`null` 表示未分组，仅用于中转站整理与整组管理，不影响各 Agent 物理同步目录）：
- 批量归入分组：`loom skill-hub group <skill1> <skill2> --set "<分组名>"`
- 批量移出分组：`loom skill-hub group <skill1> <skill2> --clear`
- 重命名或解散分组：`loom skill-hub group-rename "<旧分组名>" --to "<新分组名>"`（或 `--dissolve` 解散为未分组）
- 批量启用或停用（按名称或整组）：`loom skill-hub enable --group "<分组名>"` / `loom skill-hub disable --group "<分组名>"`（或直接传 `<skill1> <skill2>`，修改后运行 `loom skill-hub sync` 生效）

---

## 三、Plugin 中转站全流程 SOP（MCP + Skill 组合扇出）

Plugin 将强关联的 MCP 与 Skill 组织为统一能力包（`./plugins.json`），跨 Agent 自动降维扇出为各端原生 MCP + Skill，并对多插件共享组件自动按并集协调保护。

- 查看插件列表与聚合扇出态：`loom plugin-hub list --json`
- 组合现有 MCP 与 Skill 为插件：`loom plugin-hub add <name> --mcp <mcp1> --skill <skill1> --target all`
- 导入本地插件目录（含 `plugin.json` / `.mcp.json` / `skills/`）：`loom plugin-hub import <dir> --target all`
- 同步指定插件或全部插件：`loom plugin-hub sync [--plugin <name>] [--agent <agent>] [--force] --json`
- 移除插件（默认保留底层 MCP/Skill；加 `--purge-exclusive` 一并移除独占组件）：`loom plugin-hub rm <name> [--purge-exclusive]`
"#,
        ver = LOOM_SKILL_VERSION
    )
}

/// 生成 `~/.loom/.agents/skills/loom-automation/SKILL.md`：自动化工作区专属创建与运维 Skill。
pub fn get_loom_automation_skill_content() -> String {
    format!(
        r#"---
name: loom-automation
version: {ver}
description: Loom 定时自动化任务（Automations）创建与运维指南。在 ~/.loom 目录内通过 loom automation CLI 创建绑定特定项目与 Agent 模板的无人值守任务，默认暂停供人工核对后启用。
---

# Loom 定时自动化（`~/.loom`）运维指南

当前工作区 `~/.loom` 是 Loom 自动化中转站，规则真身位于 `./automations.json`，运行历史与交付产物位于 `./automations/<id>/runs/<run-id>/`。

## 核心原则

1. **严禁直接手改 `./automations.json` 或 `./automations/*/runs.json`**；一切增删改查、启停与试跑必须通过 `loom automation` CLI 完成。
2. **安全默认**：通过 `loom automation create` 创建的新规则默认处于 `enabled: false`（暂停状态），创建完成后请先向用户复述「名称 / 项目 / 绑定模板 / Cron / 时区 / 模式 / 超时」，并询问是否需要立即试跑验证（`loom automation run <id>`）或由用户在右侧面板人工核对后开启。
3. **显式绑定模板**：跨环境/跨权限任务（如内网禅道走模板 A、外网 GitHub 走模板 B）必须明确查询并绑定用户已注册的 `project` 与 `template`，严禁臆造名称或绑定未知扫描工具。
4. **交付产物约定**：每个任务执行时会自动注入 `LOOM_RUN_DIR` 环境变量；提示词可要求将最终 Markdown 报告写入该目录下的 `result.md`，方便右侧面板直接预览。
5. **Windows 参数提醒**：执行 PowerShell 命令时，若提示词或命令包含 `$VAR` / `$LOOM_RUN_DIR`，务必用单引号或正确转义防止提前展开；多行提示词建议先写临时文件或简化为单行。
6. **CLI 来源与同源配置**：在当前工作区直接执行 `loom`（不要绕过当前终端继承的 `LOOM_CONFIG_PATH` / `LOOM_HOME_DIR`）；若命令缺失或子命令异常，先运行 `Get-Command loom` / `which loom` 确认调用来源。

## 标准创建流程（自然语言 -> 规则）

1. **先查现有项目、模板与规则**（严禁猜测 ID 或名称）：
   - `loom project list --json`
   - `loom template list --json`
   - `loom automation list --json`
2. **澄清缺失关键信息**（若用户已说明则直接进入下一步）：
   - 绑定哪个项目（`--project`）
   - 绑定哪个 Agent 模板（`--template`，注意核对目标 CLI 是否支持 `agent_prompt` 无头模式：`agy`、`opencode`、`zcode`、`mcode`、`traecli`；非白名单工具请使用 `--mode command`）
   - 执行周期（5 段 Cron 或 `@hourly` / `@daily` / `@weekly`）与时区（默认 `Local`，或 `Asia/Shanghai` / `UTC`）
   - 执行模式：`agent_prompt`（模板 + 无头提示词）或 `command`（纯脚本命令，适合确定性拉取数据）
   - 超时上限（秒，默认 `600`）与冲突策略（`skip` 或 `replace`，默认 `skip`）
3. **创建规则（默认暂停）**：
   - Agent 提示词模式：
     `loom automation create --name "禅道晚间巡检" --project "<项目ID或名>" --template "<模板ID或名>" --mode agent_prompt --cron "0 20 * * *" --timezone "Asia/Shanghai" --timeout 600 --prompt "检查今日新增禅道问题单并输出优先级汇总到 result.md" --json`
   - 纯命令模式：
     `loom automation create --name "GitHub 问题拉取" --project "<项目ID或名>" --template "<模板ID或名>" --mode command --cron "0 21 * * *" --timezone "Local" --timeout 180 --prompt "gh issue list --state open > %LOOM_RUN_DIR%\\result.md" --json`
4. **试跑与核查**：
   - 立即试跑一次：`loom automation run <id> --json`
   - 查看最近运行记录：`loom automation runs <id> --json`
   - 查看产物与完整日志：`loom automation artifact <id> --json`
   - 若返回 `status: "blocked"`，代表无人值守时命中权限拦截或需要审批，提醒用户检查 `output.log` 并确认对应 Agent 的权限配置。

## 常用运维命令

- 查看全部规则与下次执行时间：`loom automation list --json`
- 查看单条规则与解析后命令预览：`loom automation show <id> --json`
- 启用 / 停用规则：`loom automation enable <id>` / `loom automation disable <id>`
- 全局暂停 / 恢复调度：`loom automation pause-all` / `loom automation resume-all`
- 更新规则：`loom automation update <id> [--name ...] [--cron ...] [--template ...] [--prompt ...] [--timeout ...]`
- 删除规则：`loom automation rm <id> [--purge-runs]`

## 仅在 Loom 运行期间调度

自动化调度器随 Loom 桌面应用（含最小化到系统托盘）运行，不会修改系统计划任务或 crontab；应用重启时默认不补跑已错过的历史触发时刻。
"#,
        ver = LOOM_SKILL_VERSION
    )
}

/// 生成 `~/.loom/.agents/skills/loom-ui-plugin/SKILL.md`：Loom 插件创建与宿主能力开发指南。
pub fn get_loom_ui_plugin_skill_content() -> String {
    format!(
        r#"---
name: loom-ui-plugin
version: {ver}
description: Loom 插件创建、宿主能力（权限、网络/SSE、下载、KV、外链、命令/后台进程）与实时热更新指南。通过写入 ~/.loom/ui-plugins/<id>/（Dev 模式为 ~/.loom-dev/ui-plugins/<id>/）下的 manifest.json 与静态 HTML/JS 页面，在派生列表中挂载并驱动交互式 Tab 页。
---

# Loom 插件开发指南

**Loom 插件**（底层目录仍保持 `ui-plugins/`，Skill ID 保持 `loom-ui-plugin` 以兼容既有插件）是一套**入口可控、能力可扩展**的零构建交互面板宿主：
- 插件挂载在 **派生列表（Spawn Panel）** 中，点击后在当前项目工作区打开专属 Tab 页（单项目单例，切 Tab 时保活隐藏）。
- 插件通过 `manifest.json` 的 `permissions` 声明所需宿主能力（**声明即生效、未声明拒绝**），所有能力统一经由 `window.loom.*` Bridge 调用 Rust 宿主，不直接暴露 Tauri `invoke` 或主窗口 DOM。
- 与 `plugins.json`（`loom plugin-hub` 跨 Agent MCP/Skill 扇出）完全独立，互不干扰。

## 一、目录与环境隔离

- **优先遵守环境变量 `LOOM_HOME_DIR`**（若已设置，根目录为 `$LOOM_HOME_DIR`）。
- **Release 模式**：代码在 `~/.loom/ui-plugins/<id>/`，运行期状态在 `~/.loom/ui-plugin-state/<id>/`。
- **Dev 模式**：代码在 `~/.loom-dev/ui-plugins/<id>/`，运行期状态在 `~/.loom-dev/ui-plugin-state/<id>/`。

```text
<loom_home>/ui-plugins/<id>/
├── manifest.json   # 必填：插件元数据、项目绑定、dataRoots 与 permissions
├── index.html      # 可选：入口界面（保存即自动热重载）
└── data.json       # 可选：插件私有数据文件（插件自身目录默认允许读写）

<loom_home>/ui-plugin-state/<id>/   # 由 Loom 宿主自动管理，避免写入触发热重载
├── kv.json         # kv* API 持久化数据
└── cookies.json    # net useCookieJar 持久化 Cookie（按插件隔离）
```

> 删除插件时，Loom 会自动终止其活跃流/下载/进程并连带删除对应的 `ui-plugin-state/<id>/`。

### 项目内源码真相源约定（可选，用于 Git 多端同步）

当某个 Loom 插件需要随项目仓库一起做 Git 多端同步时，约定将其**源码真相源**统一放在 **`<project>/.loom/plugins/<id>/`**（而非散落在自定义目录名如 `loom-plugins/`）：

```text
<project>/.loom/plugins/<id>/
├── index.html              # 唯一源码真相源（单文件零构建界面）
├── manifest.template.json  # 新电脑初始化模板（含默认 permissions 等）
├── install.ps1             # 一键安装/更新到 <loom_home>/ui-plugins/<id>/（保留本机 manifest.json）
└── README.md               # 功能与同步说明
```

- **职责分离**：`<project>/.loom/plugins/<id>/` 存放随 Git 同步的源码；`<loom_home>/ui-plugins/<id>/` 为本机运行目录；`<project>/.agents/skills/loom-ui-plugins/SKILL.md` 仍为 Loom 自动维护的只读指针（供 Agent 自动发现已绑定插件，并被写入 `.git/info/exclude`）。
- **多端同步原则**：安装/同步脚本只覆盖界面源码（如 `index.html`），保留各电脑本机的 `manifest.json`（避免互相覆盖 `dataRoots` / `projectIds`）。

## 二、`manifest.json` 规范

```json
{{
  "id": "my-panel",
  "name": "示例面板",
  "description": "可交互并接入网络/本地能力的 Loom 插件",
  "entry": "index.html",
  "icon": "list",
  "version": "0.1.0",
  "dataRoots": [
    "/path/to/your/data"
  ],
  "projectIds": [],
  "permissions": [
    "net",
    "openUrl",
    "kv"
  ]
}}
```

- `id`：必填，小写字母/数字开头，仅含小写字母、数字、`-`、`_`，且必须与目录名完全一致。
- `name`：必填，显示在派生列表和 Tab 标题上。
- `entry`：可选，默认 `"index.html"`，必须是插件目录内的相对路径（禁止 `..`）。
- `dataRoots`：可选，未声明 `fs:all` 时允许读/写/监听的外部目录白名单（支持绝对路径、`~/` 前缀或相对插件目录）。**插件自身目录始终默认允许读写**。
- `projectIds`：可选，绑定的项目 ID 列表；留空 `[]` 表示未绑定任何项目（所有项目均不可见），绑定后 Loom 会自动在对应项目注入只读指针 `<project>/.agents/skills/loom-ui-plugins/SKILL.md`（并写入 `.git/info/exclude`）。
- `permissions`：可选，简单字符串数组，允许值：
  - `"net"`：启用 `httpRequest`、`httpStream`（SSE/分块）、`downloadToFile`、`abortRequest`、`clearCookies`（由 Rust 侧 `reqwest` 代理，彻底绕开 CORS、`Origin: null` 与浏览器 Forbidden Headers）。
  - `"openUrl"`：启用 `openUrl(url)`（仅允许 `http://` / `https://`），拉起系统默认浏览器。
  - `"kv"`：启用 `kvGet` / `kvSet` / `kvDelete` / `kvKeys`（替代沙箱受限的 `localStorage`）。
  - `"fs:all"`：放开 `readFile` / `writeFile` / `listDir` / `downloadToFile` 对任意绝对路径的读写权限（未声明时仍受 `[plugin_dir] + dataRoots` 限制）。
  - `"exec"`：启用一次性命令执行 `exec(opts)`。
  - `"spawn"`：启用后台长驻进程 / sidecar 管理 `spawn(opts)`、`killProcess`、`listProcesses`。
  - 旧插件省略 `permissions` 时默认空数组，仅保留基础能力。

## 三、运行时 SDK：`window.loom`

Loom 通过自定义协议 `loom-plugin` 在 `<iframe sandbox="allow-scripts allow-forms allow-popups">`（不启用 `allow-same-origin`）中加载入口 HTML，并自动在 `<head>` 注入 `window.loom`：

### 1. 基础能力（无需额外权限）
```js
window.loom.pluginId                                    // 当前插件 ID
await window.loom.getContext()                          // {{ pluginId, name, dirPath, entryPath, dataRoots, projectIds, permissions, projectRoot }}
await window.loom.getTheme()                            // {{ theme, vars }}
window.loom.applyThemeVars(vars)                        // 将 Loom CSS 变量应用到 :root
await window.loom.readFile(path)                        // -> {{ path, content, mtimeMs }}
await window.loom.writeFile(path, content, mtimeMs?)    // -> {{ path, mtimeMs }}（原子写入；传 mtimeMs 开启乐观并发锁）
await window.loom.listDir(path?)                        // -> {{ entries: [{{ name, path, isDir, size, mtimeMs }}] }}
await window.loom.openInEditor(path)                    // 在 Loom 编辑器 Tab 中打开文件

const offData = window.loom.onDataChange(({{ paths }}) => {{ /* 局部刷新，不丢状态 */ }});
const offTheme = window.loom.onThemeChange(({{ theme, vars }}) => {{ window.loom.applyThemeVars(vars); }});
```

### 2. 外部链接与 KV 存储（需 `"openUrl"` / `"kv"`）
```js
await window.loom.openUrl("https://example.com");       // 仅放行 http:// 和 https://
await window.loom.kvSet("prefs", {{ pageSize: 20 }});
const prefs = await window.loom.kvGet("prefs");         // -> {{ pageSize: 20 }} | null
const keys = await window.loom.kvKeys();                // -> ["prefs"]
await window.loom.kvDelete("prefs");                    // -> true | false
```

### 3. 网络代理、持久化 Cookie Jar、下载与流式 SSE（需 `"net"`）
```js
// 常规请求（支持自定义 Cookie/Referer/Origin；responseType: "auto" | "text" | "base64"；内存响应上限 32MB）
const res = await window.loom.httpRequest({{
  url: "https://example.com/api",
  method: "GET",
  headers: {{ "Referer": "https://example.com/" }},
  body: undefined,          // 或 bodyBase64
  responseType: "auto",
  timeoutMs: 30000,
  followRedirects: true,
  useCookieJar: true,       // 自动按插件隔离读写 cookies.json，重定向逐跳独立处理 Cookie
}});
// -> {{ requestId, status, statusText, url, headers, setCookies, body, isBase64 }}

// 清理持久化 Cookie（省略 domain 表示清空该插件全部 Cookie）
await window.loom.clearCookies("example.com");

// 大文件直接落盘下载（目标路径受 fs:all 或 plugin_dir + dataRoots 约束）
const offProg = window.loom.onDownloadProgress((p) => {{
  // {{ pluginId, requestId, received, total, done, cancelled }}
}});
const dl = await window.loom.downloadToFile({{
  url: "https://example.com/book.epub",
  savePath: "downloads/book.epub",
  useCookieJar: true,
}});
// -> {{ requestId, path, bytes, status, url, contentType }}

// 通用流式 HTTP / SSE（立刻返回 requestId，分片通过事件推送）
const offChunk = window.loom.onResponseChunk((ev) => {{
  // ev.event: "meta" | "chunk" | "done" | "error"
  // meta: {{ status, statusText, url, headers }}
  // chunk: {{ data, isBase64 }}
  // done: {{ cancelled }}
  // error: {{ error }}
}});
const {{ requestId }} = await window.loom.httpStream({{
  url: "https://example.com/events",
  method: "GET",
  headers: {{ "Accept": "text/event-stream" }},
  useCookieJar: true,
}});
await window.loom.abortRequest(requestId);              // 取消流 / 下载 / exec
```

### 4. 命令执行与后台进程（需 `"exec"` / `"spawn"`）
```js
// 一次性执行（返回完整输出与退出码，Windows 无黑框）
const r = await window.loom.exec({{
  cmd: "node",
  args: ["-v"],
  cwd: undefined,
  env: {{}},
  timeoutMs: 60000,
}});
// -> {{ requestId, stdout, stderr, exitCode, timedOut, cancelled }}

// 后台长驻进程 / sidecar（Windows 绑定 Job Object，退出 Loom 自动销毁）
const offOut = window.loom.onProcessOutput((ev) => {{
  // {{ pluginId, procId, stream: "stdout" | "stderr", data }}
}});
const offExit = window.loom.onProcessExit((ev) => {{
  // {{ pluginId, procId, exitCode }}
}});
const proc = await window.loom.spawn({{ cmd: "python", args: ["server.py"] }});
// -> {{ procId, pid, cmd, args, startedAtMs }}
const running = await window.loom.listProcesses();
await window.loom.killProcess(proc.procId);
```

## 四、双层热更新与生命周期规则

1. **新增 / 修改 `manifest.json`**：派生列表与权限实时更新；`index.html` 或静态资源变更自动重载 iframe。
2. **数据文件变更**：通过 `onDataChange` 无感推送，不整页重载；写入 `kv.json` / `cookies.json` 位于 `ui-plugin-state/`，绝不触发误刷新。
3. **切 Tab vs 关闭 Tab**：Loom 切换 Tab 时保持 iframe 保活（后台流与进程继续运行）；**真正关闭 Tab 或退出 Loom 时，宿主会自动取消该插件全部活跃流/下载并销毁其全部 `spawn` 进程**。

## 五、AI 编写最佳实践

1. **最小必要权限**：只声明插件实际用到的 `permissions`，如需跨域请求或鉴权优先使用 `window.loom.httpRequest` + `useCookieJar: true`，不要退回受 CORS/opaque origin 限制的原生 `fetch`。
2. **单文件零构建优先**：优先将 HTML/CSS/JS 写进单个 `index.html`，启动时调用 `window.loom.getTheme()` 并 `applyThemeVars(vars)`，使用 `var(--bg-app)`、`var(--bg-card)`、`var(--text-primary)`、`var(--text-secondary)`、`var(--border-mid)` 等变量；克制分割线、少堆砌 Emoji。
3. **并发安全与持久化**：共享数据文件写入请传上次读取的 `mtimeMs` 开启乐观并发锁；插件私有配置与登录态优先使用 `kv*` 和 `useCookieJar`，不要依赖受限的 `localStorage`。
4. **流与进程收尾**：大文件下载用 `downloadToFile`，流式接口用 `httpStream` 并在 UI 提供取消按钮；页面重渲染或重新订阅事件时注意调用取消订阅函数 `off*()`。
5. **真相源与环境核对**：若当前项目存在 `<project>/.loom/plugins/<id>/`（或插件需随仓库多端同步），优先在 `<project>/.loom/plugins/<id>/` 维护源码并通过安装/同步脚本部署到本机运行目录；Dev 环境运行目录为 `~/.loom-dev/ui-plugins/<id>/`，Release 为 `~/.loom/ui-plugins/<id>/`（设置了 `LOOM_HOME_DIR` 则以其为准）。
"#,
        ver = LOOM_SKILL_VERSION
    )
}

/// 生成 `~/.loom/AGENTS.md`：兼容不自动扫描 `.agents/skills` 的 CLI Agent 的入口指引。
pub fn get_loom_hub_agents_md_content() -> String {
    format!(
        r#"<!-- loom-version: {} -->
# Loom 工作区（~/.loom）

本目录是 Loom 的全局智能扩展与本地自动化工作区。

- 当用户要求新增、修改、排查、测活、收集或同步 **MCP 服务**、**全局 Skill** 或 **Plugin 组合插件** 时，**请先阅读 `./.agents/skills/loom-hub/SKILL.md`** 并严格按其中的 `loom mcp-hub` / `loom skill-hub` / `loom plugin-hub` SOP 执行。
- 当用户要求用自然语言创建、修改、启用、停用、试跑或排查 **定时自动化任务（Automations）** 时，**请先阅读 `./.agents/skills/loom-automation/SKILL.md`** 并严格按其中的 `loom automation` SOP 执行；严禁直接手改 `automations.json`。
- 当用户要求新增、绘制、修改或实时更新 **Loom 插件**（挂载在派生列表、在 Tab 中打开并支持声明 `permissions` 接入网络/KV/外链/进程能力的插件）时，**请先阅读 `./.agents/skills/loom-ui-plugin/SKILL.md`** 并直接在 `./ui-plugins/<id>/` 下编写 `manifest.json` 与 `index.html`。
- 在当前工作区请直接执行 `loom`（保持继承 `LOOM_CONFIG_PATH` / `LOOM_HOME_DIR`，不要硬编码切换环境）；如遇命令缺失或异常，先用 `Get-Command loom` / `which loom` 核实来源。
- 严禁直接修改各 Agent 的原生配置文件（如 `opencode.json`、`setting.json`、`mcp_config.json`、`mcp.json`）或手改 `*-ledger.json` 台账文件。
- 涉及密钥或敏感环境变量时，优先使用 `loom env list --json` / `loom env set` 收纳，并在中转站以 `'$LOOM:VAR_NAME'` 引用（PowerShell 中务必使用单引号包裹）。
"#,
        LOOM_SKILL_VERSION
    )
}

pub fn get_skill_target_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = dirs::home_dir() {
        // OpenCode skill directories
        dirs.push(home.join(".agents").join("skills").join("loom"));
        dirs.push(home.join(".config").join("opencode").join("skills").join("loom"));
    }
    dirs
}

pub fn get_existing_skill_paths() -> Vec<String> {
    let mut paths = Vec::new();
    for dir in get_skill_target_dirs() {
        let file_path = dir.join("SKILL.md");
        if file_path.exists() {
            if let Some(s) = file_path.to_str() {
                paths.push(s.to_string());
            }
        }
    }
    paths
}

fn parse_version(content: &str) -> Option<String> {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("version:") {
            let parts: Vec<&str> = trimmed.split(':').collect();
            if parts.len() >= 2 {
                return Some(parts[1].trim().trim_matches('"').trim_matches('\'').to_string());
            }
        }
        if let Some(rest) = trimmed.strip_prefix("<!--") {
            if let Some(inner) = rest.strip_suffix("-->") {
                if let Some(ver) = inner.trim().strip_prefix("loom-version:") {
                    let v = ver.trim().trim_matches('"').trim_matches('\'');
                    if !v.is_empty() {
                        return Some(v.to_string());
                    }
                }
            }
        }
    }
    None
}

fn should_write_versioned(file_path: &Path) -> bool {
    if !file_path.exists() {
        return true;
    }
    match fs::read_to_string(file_path) {
        Ok(existing_content) => {
            if existing_content.contains("user-override: true") {
                false
            } else if let Some(existing_ver) = parse_version(&existing_content) {
                is_version_newer(LOOM_SKILL_VERSION, &existing_ver)
            } else {
                true
            }
        }
        Err(_) => true,
    }
}

fn is_version_newer(new_ver: &str, old_ver: &str) -> bool {
    let parse_v = |v: &str| -> Vec<u32> {
        v.split('.')
            .filter_map(|s| s.parse::<u32>().ok())
            .collect()
    };
    let v1 = parse_v(new_ver);
    let v2 = parse_v(old_ver);
    v1 > v2
}

pub fn inject_loom_skills() -> Result<usize, String> {
    let dirs = get_skill_target_dirs();
    let mut injected_count = 0;

    for dir in dirs {
        if let Err(e) = fs::create_dir_all(&dir) {
            eprintln!("[SkillInjector] Failed to create dir {:?}: {}", dir, e);
            continue;
        }

        let file_path = dir.join("SKILL.md");
        if should_write_versioned(&file_path) {
            let content = get_loom_skill_content();
            if let Err(e) = fs::write(&file_path, content) {
                eprintln!("[SkillInjector] Failed to write skill to {:?}: {}", file_path, e);
            } else {
                injected_count += 1;
                println!("[SkillInjector] Successfully injected Loom Skill to {:?}", file_path);
            }
        }
    }

    let _ = inject_loom_hub_workspace();
    Ok(injected_count)
}

fn should_write_workspace_doc(file_path: &Path, required_marker: &str) -> bool {
    if should_write_versioned(file_path) {
        return true;
    }
    fs::read_to_string(file_path)
        .map(|c| !c.contains("user-override: true") && !c.contains(required_marker))
        .unwrap_or(false)
}

/// 向指定 `loom_home` 目录（如 `~/.loom` 或 Dev 模式 `~/.loom-dev`）注入工作区级 `loom-hub` / `loom-automation` / `loom-ui-plugin` Skill 与 `AGENTS.md` 双层指引，
/// 并确保 `skills/`、`automations/`、`ui-plugins/` 真身目录就绪。支持版本升级与 `user-override: true` 保护。
pub fn inject_loom_hub_workspace_at(loom_home: &Path) -> Result<usize, String> {
    fs::create_dir_all(loom_home.join("skills")).map_err(|e| e.to_string())?;
    fs::create_dir_all(loom_home.join("automations")).map_err(|e| e.to_string())?;
    fs::create_dir_all(loom_home.join("ui-plugins")).map_err(|e| e.to_string())?;
    let skill_dir = loom_home.join(".agents").join("skills").join("loom-hub");
    fs::create_dir_all(&skill_dir).map_err(|e| e.to_string())?;
    let auto_skill_dir = loom_home.join(".agents").join("skills").join("loom-automation");
    fs::create_dir_all(&auto_skill_dir).map_err(|e| e.to_string())?;
    let ui_plugin_skill_dir = loom_home.join(".agents").join("skills").join("loom-ui-plugin");
    fs::create_dir_all(&ui_plugin_skill_dir).map_err(|e| e.to_string())?;

    let mut written = 0usize;
    let skill_file = skill_dir.join("SKILL.md");
    if should_write_workspace_doc(&skill_file, "Get-Command loom") {
        fs::write(&skill_file, get_loom_hub_skill_content()).map_err(|e| e.to_string())?;
        written += 1;
    }

    let auto_skill_file = auto_skill_dir.join("SKILL.md");
    if should_write_workspace_doc(&auto_skill_file, "Get-Command loom") {
        fs::write(&auto_skill_file, get_loom_automation_skill_content()).map_err(|e| e.to_string())?;
        written += 1;
    }

    let ui_plugin_skill_file = ui_plugin_skill_dir.join("SKILL.md");
    if should_write_workspace_doc(&ui_plugin_skill_file, "window.loom") {
        fs::write(&ui_plugin_skill_file, get_loom_ui_plugin_skill_content()).map_err(|e| e.to_string())?;
        written += 1;
    }

    let agents_file = loom_home.join("AGENTS.md");
    if should_write_workspace_doc(&agents_file, "loom-ui-plugin") {
        fs::write(&agents_file, get_loom_hub_agents_md_content()).map_err(|e| e.to_string())?;
        written += 1;
    }

    Ok(written)
}

/// 向默认 `~/.loom` 工作区注入 `loom-hub` Skill 与 `AGENTS.md` 双层指引。
pub fn inject_loom_hub_workspace() -> Result<usize, String> {
    let Some(home) = crate::cli_install::loom_home_dir() else {
        return Ok(0);
    };
    inject_loom_hub_workspace_at(&home)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_version_parse() {
        let content = "---\nname: loom\nversion: 0.1.0\n---";
        assert_eq!(parse_version(content), Some("0.1.0".to_string()));
        assert_eq!(parse_version("<!-- loom-version: 0.8.28 -->\n# Title"), Some("0.8.28".to_string()));
    }

    #[test]
    fn test_is_version_newer() {
        assert!(is_version_newer("0.2.0", "0.1.0"));
        assert!(is_version_newer("0.1.1", "0.1.0"));
        assert!(!is_version_newer("0.1.0", "0.1.0"));
        assert!(!is_version_newer("0.1.0", "0.2.0"));
    }

    #[test]
    fn test_inject_loom_hub_workspace_lifecycle() {
        let base = std::env::temp_dir().join(format!(
            "loom_hub_ws_test_{}",
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        let _ = fs::remove_dir_all(&base);

        // 1) 首次注入写入 loom-hub / loom-automation / loom-ui-plugin SKILL.md 与 AGENTS.md，并创建真身目录。
        let n1 = inject_loom_hub_workspace_at(&base).unwrap();
        assert_eq!(n1, 4);
        let skill_md = base.join(".agents").join("skills").join("loom-hub").join("SKILL.md");
        let auto_skill_md = base.join(".agents").join("skills").join("loom-automation").join("SKILL.md");
        let ui_plugin_skill_md = base.join(".agents").join("skills").join("loom-ui-plugin").join("SKILL.md");
        let agents_md = base.join("AGENTS.md");
        assert!(skill_md.is_file());
        assert!(auto_skill_md.is_file());
        assert!(ui_plugin_skill_md.is_file());
        assert!(agents_md.is_file());
        assert!(base.join("skills").is_dir());
        assert!(base.join("automations").is_dir());
        assert!(base.join("ui-plugins").is_dir());
        let agents_text = fs::read_to_string(&agents_md).unwrap();
        assert!(agents_text.contains("loom-automation"));
        assert!(agents_text.contains("loom-ui-plugin"));

        // 2) 同版本幂等跳过。
        let n2 = inject_loom_hub_workspace_at(&base).unwrap();
        assert_eq!(n2, 0);

        // 3) 低版本自动升级（含旧版 AGENTS.md 缺少 loom-ui-plugin 指引）。
        fs::write(&skill_md, "---\nname: loom-hub\nversion: 0.0.1\n---\nold").unwrap();
        fs::write(&auto_skill_md, "---\nname: loom-automation\nversion: 0.0.1\n---\nold").unwrap();
        fs::write(&ui_plugin_skill_md, "---\nname: loom-ui-plugin\nversion: 0.0.1\n---\nold").unwrap();
        fs::write(&agents_md, "<!-- loom-version: 0.0.1 -->\nold").unwrap();
        let n3 = inject_loom_hub_workspace_at(&base).unwrap();
        assert_eq!(n3, 4);
        assert!(fs::read_to_string(&skill_md).unwrap().contains("loom mcp-hub probe"));
        assert!(fs::read_to_string(&auto_skill_md).unwrap().contains("loom automation create"));
        assert!(fs::read_to_string(&ui_plugin_skill_md).unwrap().contains("window.loom"));

        // 4) user-override: true 保护不被覆盖。
        fs::write(&skill_md, "---\nname: loom-hub\nversion: 0.0.1\nuser-override: true\n---\ncustom").unwrap();
        fs::write(&auto_skill_md, "---\nname: loom-automation\nversion: 0.0.1\nuser-override: true\n---\ncustom").unwrap();
        fs::write(&ui_plugin_skill_md, "---\nname: loom-ui-plugin\nversion: 0.0.1\nuser-override: true\n---\ncustom").unwrap();
        fs::write(&agents_md, "<!-- loom-version: 0.0.1 -->\n<!-- user-override: true -->\ncustom").unwrap();
        let n4 = inject_loom_hub_workspace_at(&base).unwrap();
        assert_eq!(n4, 0);
        assert!(fs::read_to_string(&skill_md).unwrap().contains("custom"));
        assert!(fs::read_to_string(&auto_skill_md).unwrap().contains("custom"));
        assert!(fs::read_to_string(&ui_plugin_skill_md).unwrap().contains("custom"));
        assert!(fs::read_to_string(&agents_md).unwrap().contains("custom"));

        let _ = fs::remove_dir_all(&base);
    }
}
