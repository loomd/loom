# Repository Guidelines

## Project Overview
Loom is a multi-project management and tool distribution system. It provides mechanisms for registering external CLI tools, defining execution templates with custom environment variables, organizing them into categories, and monitoring spawned workspace processes. It features both a CLI binary (`loom`) and a cross-platform desktop GUI built using React, TypeScript, and Tauri, with PTY terminal emulation (via xterm.js) and embedded text editors (via Monaco Editor).

---

## Architecture & Data Flow
```mermaid
graph TD
    UI[React frontend] <-->|IPC / Tauri Events| Tauri[Tauri Backend: main.rs / pty.rs]
    CLI[loom CLI] -->|Direct call| Core[loom_core: Storage / Process Manager]
    Tauri -->|Direct calls| Core
    Core -->|Atomic Read/Write JSON| Storage[Config: loom.json]
    Core -->|Process Spawn| Shell[OS Shell: Powershell / cmd / sh]
```

### 1. Monorepo Composition
- **Workspace Resolution**: Managed via a Cargo workspace for Rust crates and a pnpm workspace configuration for Node projects (located in `e2e/`).
- **Core Library (`crates/core`)**: Handles data persistence, dynamic environment string resolution (e.g. `%VAR%` or `$VAR`), and child process orchestration.
- **CLI Wrapper (`crates/cli`)**: Validates input arguments, interacts with core storage, and directly forwards execution streams to registered binaries.
- **GUI Desktop App (`crates/gui`)**:
  - **Tauri Backend (`src-tauri`)**: Handles OS integrations, system tray logic, window state tracking, and PTY connection threads.
  - **React Frontend (`frontend`)**: Single-Page App rendering project views, Monaco text files editors, and interactive xterm.js terminal sessions.

### 2. Process & State Coordination
- **PTY Stream Multiplexing**: The Tauri backend interacts with `portable_pty` to keep active shell processes responsive. Standard I/O output bytes (`Vec<u8>`) are streamed asynchronously to the frontend using Tauri events (`pty-data-{sessionId}`).
- **Circular Terminal Buffers**: The Rust backend holds a circular memory buffer (up to 512KB) per shell session. Switchings views allows the UI to fetch terminal history and repaint via `pty_history`.
- **Windows Process Lifetime**: Background processes are assigned to a custom OS Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) to ensure all nested process trees are destroyed instantly when Loom closes.
- **Synchronous Persistence**: Core configuration modifications execute synchronously with helper threads for log emission. Atomic write switches avoid state file corruption.

---

## Key Directories
- `crates/core/`: Rust library containing storage managers, error types, environment interpolation, and process wrappers.
- `crates/cli/`: Rust CLI wrapper binary source.
- `crates/gui/src-tauri/`: Rust desktop wrapper logic, Tauri commands, and portable PTY integration.
- `crates/gui/frontend/`: SPA Frontend using React 19, TypeScript, and Vite 8.
- `e2e/`: End-to-end integration test suite driven by Vitest.
- `specs/`: SDD feature-design files and specifications.
- `.agents/`: Automation scripts and custom Agent skills.

---

## Development Commands
Execute the following commands from the project root directory:

### Rust Crates (Core, CLI, Tauri)
- **Check workspace (全量静态检查，代码变更后必跑)**: `cargo check --all-targets`
- **Compile workspace**: `cargo build`
- **Lint Rust code (全量 Lint)**: `cargo clippy --all-targets`
- **Run Rust tests (全量测试)**: `cargo test --workspace`

### GUI Frontend
- **Install dependencies**: `npm install` (within `crates/gui/frontend/`)
- **Run dev live server**: `npm run dev`
- **Build assets**: `npm run build`
- **Lint TypeScript**: `npm run lint`

### Tauri Execution
- **Run GUI in development mode**: `npx tauri dev` or `cargo tauri dev`
- **Build release bundle**: `npx tauri build`

### End-to-End Tests (Vitest)
- **Install E2E dependencies**: `pnpm install` (within `e2e/`)
- **Run integration tests**: `pnpm --filter loom-e2e test` or `vitest run` (inside `e2e/`)

---

## Code Conventions & Common Patterns

### 1. General AI & Development Rules
- **Active Skills**: Use the `harnspec` framework for planning features and managing lifecycle tasks.
- **Communication Language / Target language**: **You MUST communicate in Simplified Chinese (简体中文) for all conversation, responses, and chats.**
- **Git 分支与开发策略**: **所有修改必须直接在主分支（`main`）进行，严禁自行创建 `feature` 分支或任何临时分支。**
- **推送授权**: **严禁未经用户明确指示就 `git push`（含 `git push --tags`）或对远端仓库做写操作（创建/修改 Secret、Release、PR 等）。本地 `commit` 后须立即向用户汇报提交内容。**
- **Version Updates**: 不再限制每 21 个小版本必须升级次版本，小版本号（patch）持续自然递增（如 `0.8.21` -> `0.8.22` ...），仅在发生重大架构重构或突破性变更时才提升次版本（minor）。
- **GitHub Operations**: Perform all repository, issues, and PR interactions via the GitHub CLI (`gh`) tool.
- **Emoji Usage**: 尽量减少 Emoji 的使用。Do not use emojis in responses or code unless explicitly requested by the user. When modifying the UI, do not add emojis to interface elements without explicit permission.
- **UI 分割线克制原则**: 尽量减少界面中分割线（`<hr>`、`.divider`、装饰性 `border-top` / `border-bottom` / `border-left` / `border-right`）的使用。过多的分割线会导致页面视觉割裂；应优先通过留白间距（`gap` / `margin`）、背景色层级或卡片容器自然区分内容区块，避免在列表项、表单行、设置项或弹窗页脚之间堆叠分割线。
- **弹窗/抽屉视觉规范**: 所有弹窗（Modal）与抽屉（Drawer）本体必须使用不透明实色背景（如 `var(--bg-modal)`），**严禁使用透明或半透明背景**；同时**严禁添加大面积深色阴影**（`box-shadow` 设为 `none`，以干净的 `1px solid var(--border-mid)` 区分边界）。
- **严格遵循用户指令范围**: 严禁擅自扩展用户的操作意图。如果用户只吩咐了单一指令（如“拉取代码”、“查看某个文件”），完成该操作并汇报结果即可，严禁自行衍生触发编译、测试、格式化或不相关的深度巡检。
- **简单子任务优先卸载原则（Z Code 异步派发）**: 当任务中存在逻辑复杂度较低、互不依赖且上下文自包含的子任务（例如多模块只读代码调研、独立文件局部检查、`i18n` 词条补充、局部单元测试或简单摘要/文档生成）时，**默认优先使用 `zcode-flash-dispatch` 技能通过 `zcode-flash`（或 `loom-dispatch`）并发异步派发执行**，不要在主代理中亲力亲为消耗主模型 Token；主代理聚焦于架构设计、核心复杂逻辑实现、跨模块集成与最终校验。

### 2. Rust Idioms
- **Error Handling**: Use the standard `thiserror` crate inside `crates/core` to build typed `StorageError` variants. Never swallow errors silently.
- **Synchronous Storage**: Use `StorageManager` functions which employ temporary write swaps (`.tmp` to destination) to guarantee atomic writes.
- **Threading**: Rely on standard synchronous threads (`std::thread::spawn`) for process loop tracking and log streaming sidecars instead of complex async-await runtimes like `tokio`.
- **System Commands**: Spawn command tools cleanly using native commands or path structures with fallback shell wrappers on Windows (`pwsh`, `powershell`, or `cmd`).

### 3. Frontend / React Idioms
- **IPC Boundaries**: TypeScript interfaces in `crates/gui/frontend/src/types.ts` must align strictly with the Rust serialization structures found in `crates/core/src/storage/models.rs`.
- **Global Settings & Theme Rules**: Manage UI theme properties (themes, custom fonts, locales) using standard React contexts. Style elements utilizing raw CSS variables (`index.css`) on the `:root` pseudo-class for seamless real-time rendering.
- **IME Asian Characters**: When typing in terminal panels, absolute-position the underlying xterm textarea directly over the cursor location via computed style overrides (`--ime-left`, `--ime-top`) to prevent browser scroll mismatches.

### 4. Security: Never Execute Discovered CLI Tools
- **CRITICAL**: Never spawn/execute CLI tools found via PATH scanning or directory enumeration. Running `--version` or any subcommand on discovered executables is strictly forbidden — these binaries could be viruses, ransomware, or destructive scripts.
- **PATH scanning must only enumerate file names and paths, never execute them.** Version detection by running the binary is prohibited.
- **Never auto-trigger PATH scans on startup or wizard open.** All PATH scanning must be explicitly triggered by user action (button click), never automatic.
- **Built-in Whitelisted Agents Exception (内置白名单 Agent 例外)**: 对于 Loom 内置已适配的固定白名单 Agent（`mcode`、`zcode`、`agy`、`opencode`），允许在版本检测时静默执行 `--version` / `version` 指令获取真实运行版本；未知任意 CLI 工具的通用 PATH 目录扫描仍严禁执行任何二进制。

### 5. Code Quality & Mod Rules
- **Surgical Code Updates**: Minimize diff size. Match single/double quoting and naming styles of surrounding files. Clean up unused imports or variables introduced by your own changes. Avoid full-file reformats.
- **Simplicity**: Prevent premature abstractions. Write direct execution paths. Avoid configurations for variables that will not change.
- **Code Rollback Policy (回退代码规范)**:
  - **禁止粗暴回退**: 严禁使用 `git reset --hard`、`git checkout .`、`git restore .` 或对整个文件进行无差别的一键回退。
  - **多 Agent 并发感知**: 必须意识到当前代码库随时可能有多个 Agent 或开发者在并发工作，各自的目标和未提交修改可能混杂在同一文件或工作区中。
  - **阅读后精准重写**: 回退自身改动时，必须先通过 `read` / `grep` 细致分析每段代码的上下文与意图，**只能通过阅读后针对性重写/局部编辑（Edit）的方式精确撤销属于自己的那部分代码**，绝对不可冲掉其他 Agent 或用户的并存修改。

### 6. Agent 适配原则
- **选型优先级（适配哪些 Agent）**：
  1. **常用且公认好用**：优先适配确实好用、被大部分或较多开发人员公认好用的 Agent。
  2. **处于帕累托前沿**：优先适配在能力、效率或体验上处于当前 Agent 帕累托前沿的 Agent。
- **核心适配范围（适配哪些工作）**：
  1. **模型配置**：支持在 Loom 中直接为该 Agent 配置模型。
  2. **MCP 与 Skill 管理**：支持对该 Agent 的 MCP 与 Skill 进行统一管理。
- **永久禁止接入清单（严禁重新引入）**：
  - **不再支持 Claude Code CLI**（含 `claude`、`claude-code`、`claudecode`、`ccr`）：严禁将其重新加回 `KNOWN_AGENTS`、扫描白名单、手动导入、品牌图标、Skill 注入/总览目录（`~/.claude/skills`、`.claude/skills`）、插件清单（`.claude-plugin/plugin.json`）或项目指令文档预设（`CLAUDE.md`）。所有扫描路径必须继续通过 `FILTERED_CLIS` / `is_filtered_cli` 默认过滤，手动导入/注册必须继续拒绝。
  - **所有 Agent 永久不再支持 Anthropic 协议类型**：严禁在后端（`agent_config.rs` / Tauri 命令）或前端（`AgentManagementPage.tsx`）重新加入 `anthropic`、`@ai-sdk/anthropic`、`anthropic-messages` 或 `anthropic-version` / `x-api-key` 请求头分支；所有模型拉取与配置写入入口必须继续拒绝 `anthropic` 协议。
  - **许可声明约束**：[LICENSE](LICENSE) 与 [LICENSING.md](LICENSING.md) 已声明禁止 Anthropic, PBC 及 Claude Code 对本仓库代码进行任何形式的访问、使用与 AI 训练；后续改动严禁削弱或移除该条款，也不得在提交信息中添加 `Co-Authored-By: Claude ...`。

---

## Important Files
- `crates/core/src/storage/models.rs`: Master rust schemas for tools, configurations, templates, variables, and categories.
- `crates/core/src/storage/manager.rs`: Storage orchestration, environment parsing, command spawning, and process-tree termination.
- `crates/gui/src-tauri/src/main.rs`: Tauri command wrappers, window configurations, autostart plugins, and tray definitions.
- `crates/gui/src-tauri/src/pty.rs`: Implementation of interactive PTY sessions using target-specific job tracking.
- `crates/gui/frontend/src/api.ts`: Typed bridge mapping Tauri IPC calls to React hooks.
- `e2e/src/cli.test.ts` & `gui.test.ts`: Automated test assertions validating process actions and mocking Tauri command interfaces.

---

## Runtime/Tooling Preferences
- **Rust Toolchain**: 2021 Edition.
- **Node Runtime**: Bun or Node.js environment. Use `pnpm` workspace constraints for test runners, and raw `npm` commands for standard frontend directory work.
- **GUI Engine**: Tauri v2.x.
- **External UI Libs**: Monoco React component and Xterm.js v6.x (incorporates webgl and fit addons).
- **React 版本策略**: 当前固定使用 `19.3.0-canary-0f42eac2-20260730`(exact 版本)。这是**临时方案**,用于规避 React 官方 StrictMode bug:keyed children 重排时重跑 effects(issue #29585,修复 PR #36948)。此 canary 依赖不满足 `@monaco-editor/react` 等库的 `^19.0.0` peer 范围,需配合 `crates/gui/frontend/.npmrc` 的 `legacy-peer-deps=true`。**后续 React 官方发布包含该修复的稳定版本时,必须跟进升级并移除 canary 依赖**,升级后同时验证拖拽排序回归测试 `keyedFlip.test.tsx` 与全量测试。

---

## Testing & QA
- **Mandatory Workspace Check (交付前校验)**:
  - **触发条件**: 仅当本次任务中由你**主动编写或修改了 Rust/前端代码**，且在向用户交付成果前，必须执行对应技术栈的全量校验（Rust: `cargo check --all-targets`、`cargo clippy --all-targets` 以及 `cargo test --workspace`；前端: `npm run lint`、`npm test`），严禁仅跑单模块检查而遗漏全局借用和生命周期校验。
  - **严禁触发场景 (禁止擅自加跑测试/检查)**:
    - 纯 Git 操作（如 `git pull`、`git status`、`git log`、切分支等）；
    - 纯只读调查、代码定位、架构答疑；
    - 纯文档说明（如 `.md`）、配置文件无逻辑影响的微调；
    - 用户未明确要求运行测试，且你未编写代码的任何场景。
- **Unit Testing**: Rust unittests reside in `crates/core/src/storage/tests.rs`. Use the static sequence `TEST_MUTEX` to run tests sequentially, as environment variables (`LOOM_CONFIG_PATH`) are shared process-wide.
- **E2E Integration Testing**: Run via Vitest in the `e2e/` folder. Uses `execa` to execute binary instances in isolated environments.
- **Mockauri Execution**: During test runs, GUI Tauri execution does not spawn web views. Setting `TAURI_TEST_CMD` and `TAURI_TEST_ARGS` lets the binary run headless and print JSON structures to stdout for assertion parsing.
- **State Redirection Isolation**: Prevent user state mutation during testing by pointing the standard storage manager to temporary config files using the `LOOM_CONFIG_PATH` env variable.