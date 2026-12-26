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

/// 生成 `~/.loom/.agents/skills/loom-ui-plugin/SKILL.md`：全局 UI Tab 插件创建与实时热更新指南。
pub fn get_loom_ui_plugin_skill_content() -> String {
    format!(
        r#"---
name: loom-ui-plugin
version: {ver}
description: Loom 全局 UI Tab 插件创建与实时热更新指南。通过写入 ~/.loom/ui-plugins/<id>/（Dev 模式为 ~/.loom-dev/ui-plugins/<id>/）下的 manifest.json 与纯静态 HTML/JS 页面，在派生列表中挂载入口并实时驱动交互式 Tab 页。
---

# Loom 全局 UI Tab 插件（实时画布）开发指南

Loom 的 **UI Tab 插件** 是一套轻量、零构建、沙箱隔离的全局交互面板机制：
- 插件挂载在 **派生列表（Spawn Panel）** 中，点击后在当前项目工作区打开一个专属 Tab 页。
- 插件页默认是空白画布，由 AI 直接编写 `index.html` 绘制界面、挂载数据并持续实时更新。
- 与 `plugins.json`（`loom plugin-hub` 跨 Agent MCP/Skill 扇出）完全独立，互不干扰。

## 一、目录与环境隔离

- **优先遵守环境变量 `LOOM_HOME_DIR`**（若已设置，插件根目录为 `$LOOM_HOME_DIR/ui-plugins/`）。
- **Release 模式**：`~/.loom/ui-plugins/<id>/`
- **Dev 模式**：`~/.loom-dev/ui-plugins/<id>/`

每个插件是一个独立子目录（`<id>` 仅允许小写字母、数字、`-`、`_`，且以字母或数字开头）：

```text
<loom_home>/ui-plugins/<id>/
├── manifest.json   # 必填：插件元数据与数据目录白名单
├── index.html      # 可选：入口界面（可先留空，写完即自动热重载）
└── data.json       # 可选：插件私有数据（插件自身目录默认允许读写）
```

## 二、`manifest.json` 规范

```json
{{
  "id": "my-panel",
  "name": "示例面板",
  "description": "可交互并实时同步本地数据文件的面板",
  "entry": "index.html",
  "icon": "list",
  "version": "0.1.0",
  "dataRoots": [
    "/path/to/your/data"
  ],
  "projectIds": []
}}
```

- `id`：必填，必须与目录名完全一致。
- `name`：必填，显示在派生列表和 Tab 标题上。
- `entry`：可选，默认 `"index.html"`，必须是插件目录内的相对路径（禁止 `..`）。
- `dataRoots`：可选，声明插件允许读/写/监听的外部目录路径列表（支持绝对路径、`~/` 前缀或相对插件目录）。**插件自身目录始终默认允许读写**；越界路径会被 Rust 后端严格拒绝。
- `projectIds`：可选，绑定的项目 ID 列表；留空 `[]` 表示未绑定任何项目（所有项目均不可见），勾选/指定一个或多个项目 ID 后仅在对应项目的派生列表与 `+` 面板中显示，同时 Loom 会自动向对应项目注入只读指引指针 `<project>/.agents/skills/loom-ui-plugins/SKILL.md`（并写入 `.git/info/exclude`）。每个插件在单个项目中为单例 Tab（不会重复派生多个页）。

## 三、运行时 SDK：`window.loom`

Loom 通过自定义协议 `loom-plugin` 在 `<iframe sandbox="allow-scripts">` 中加载入口 HTML，并自动在 `<head>` 注入 `window.loom`（插件脚本可直接同步访问，无握手竞态）：

```js
window.loom.pluginId                                    // 当前插件 ID
await window.loom.getContext()                          // {{ pluginId, name, dirPath, entryPath, dataRoots, projectRoot }}
await window.loom.getTheme()                            // {{ theme, vars }}（Loom 当前主题与 CSS 变量）
window.loom.applyThemeVars(vars)                        // 将 Loom CSS 变量应用到 :root
await window.loom.readFile(path)                        // -> {{ path, content, mtimeMs }}
await window.loom.writeFile(path, content, mtimeMs?)    // -> {{ path, mtimeMs }}（原子写入；传入 mtimeMs 开启乐观并发锁）
await window.loom.listDir(path?)                        // -> {{ entries: [{{ name, path, isDir, size, mtimeMs }}] }}
await window.loom.openInEditor(path)                    // 在 Loom 编辑器 Tab 中打开白名单内文件

const offData = window.loom.onDataChange(({{ paths }}) => {{
  // 插件自身目录或 manifest.dataRoots 中有文件变更时触发
  // 在此处重新 readFile 并局部更新 DOM，可保留滚动位置与筛选状态
}});
const offTheme = window.loom.onThemeChange(({{ theme, vars }}) => {{
  window.loom.applyThemeVars(vars);
}});
```

## 四、双层实时热更新规则

1. **新增 / 修改 `manifest.json`**：派生列表实时出现或更新入口；已打开的 Tab 自动同步标题与监听目录。
2. **新增 / 修改 `index.html` 或其他前端资源（`.js` / `.css` / `.svg`）**：Loom 自动重载对应插件 `<iframe>`，无需重启应用，无需构建工具。
3. **修改数据文件（如 `.jsonl` / `.json` / `.md` / `.csv`）**：Loom 通过 `onDataChange` 事件无感推送给插件前端，不整页重载，用户当前滚动位置和筛选条件不会丢失。

## 五、AI 编写插件最佳实践

1. **单文件零构建优先**：优先把 HTML/CSS/JS 写进单个 `index.html`（原生 JS + CSS 变量），避免引入需要打包的框架或外部 CDN 依赖（保证离线可用与秒级热更新）。
2. **视觉融合**：启动时调用 `window.loom.getTheme()` 并 `applyThemeVars(vars)`，使用 `var(--bg-app)`、`var(--bg-card)`、`var(--text-primary)`、`var(--text-secondary)`、`var(--border-mid)` 等变量；界面克制分割线，优先靠留白和背景层级区分模块；除非用户要求，不要堆砌 Emoji。
3. **并发安全（重要）**：写入共享数据文件（例如与终端 AI 共用的 `data.jsonl` 或 `state.json`）时，**务必传入上次读取得到的 `mtimeMs`** 作为 `expectedMtimeMs`；若捕获到 `CONFLICT:` 错误，提示用户或重新读取后再合并写入，严禁静默覆盖终端侧的新增内容。
4. **保活与容错**：对 `JSON.parse` / 逐行解析 `.jsonl` 做 `try/catch`，数据为空或存在空行时保持界面可用。
5. **变更前自检**：修改完 `manifest.json` 后确认 JSON 合法且 `id` 与目录名一致；若用户正在 Dev 环境测试，确认写入的是 `~/.loom-dev/ui-plugins/<id>/` 而非 `~/.loom/ui-plugins/<id>/`（若设置了 `LOOM_HOME_DIR` 则以它为准）。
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
- 当用户要求新增、绘制、修改或实时更新 **全局 UI Tab 插件**（挂载在派生列表、在 Tab 中打开交互界面）时，**请先阅读 `./.agents/skills/loom-ui-plugin/SKILL.md`** 并直接在 `./ui-plugins/<id>/` 下编写 `manifest.json` 与 `index.html`。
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
