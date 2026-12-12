//! 后端界面文案国际化：统一语言归一化 + 静态词典查表。
//!
//! 设计要点：
//! - [`Language::parse`] 是全库唯一的语言归一化入口，托盘菜单、系统通知、
//!   错误文案都复用它，避免各调用点各写一套判断。
//! - 语言来源优先级：进程级显式设置（GUI 切换语言时写入）> 配置文件中的
//!   `language` 字段 > 地区默认语言检测（见 [`crate::storage::models::default_language`]）。
//! - 词典查表失败时回退到 key 本身，与前端 `translate()` 的行为保持一致，
//!   便于快速发现漏翻译。

use std::sync::RwLock;

/// 界面语言。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Language {
    /// 简体中文。
    Zh,
    /// 英文。
    En,
}

impl Language {
    /// 归一化语言标识：`en` / `en-US` / `en_US` 归为 [`Language::En`]，
    /// 其余（含 `zh`、`zh-CN`、空串与未知值）归为 [`Language::Zh`]。
    pub fn parse(raw: &str) -> Language {
        let normalized = raw.trim().to_ascii_lowercase().replace('_', "-");
        if normalized == "en" || normalized.starts_with("en-") {
            Language::En
        } else {
            Language::Zh
        }
    }

    /// 语言标识字符串，与配置文件中 `language` 字段取值一致。
    pub fn as_str(self) -> &'static str {
        match self {
            Language::Zh => "zh",
            Language::En => "en",
        }
    }
}

/// 进程级语言覆盖（GUI 切换语言、CLI 强制英文等场景）。
static LANGUAGE_OVERRIDE: RwLock<Option<Language>> = RwLock::new(None);

/// 惰性检测到的语言缓存，避免每次渲染文案都重新读取配置文件。
static DETECTED_LANGUAGE: RwLock<Option<Language>> = RwLock::new(None);

/// 显式设置进程级语言。传入 `None` 表示恢复为自动检测。
pub fn set_language(lang: Option<Language>) {
    if let Ok(mut slot) = LANGUAGE_OVERRIDE.write() {
        *slot = lang;
    }
    if let Ok(mut slot) = DETECTED_LANGUAGE.write() {
        *slot = None;
    }
}

/// 当前生效的界面语言。
pub fn current_language() -> Language {
    if let Ok(slot) = LANGUAGE_OVERRIDE.read() {
        if let Some(lang) = *slot {
            return lang;
        }
    }
    if let Ok(slot) = DETECTED_LANGUAGE.read() {
        if let Some(lang) = *slot {
            return lang;
        }
    }
    let detected = detect_language();
    if let Ok(mut slot) = DETECTED_LANGUAGE.write() {
        *slot = Some(detected);
    }
    detected
}

/// 检测语言：优先读取配置文件中的 `language` 字段，读取失败时回退到地区默认语言。
fn detect_language() -> Language {
    if let Some(stored) = stored_language() {
        return Language::parse(&stored);
    }
    Language::parse(&crate::storage::models::default_language())
}

/// 静默读取配置文件中的 `language` 字段（任何失败都视为「未设置」）。
fn stored_language() -> Option<String> {
    let path = crate::storage::manager::get_config_path();
    let content = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&content).ok()?;
    value
        .get("language")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// 文案词典：`(key, 中文, English)`。
///
/// 新增文案时保持两列同时补齐；`zh` 与 `en` 都不可为空。
pub const MESSAGES: &[(&str, &str, &str)] = &[
    ("storage.validation.file_not_exists", "文件不存在: {path}", "File does not exist: {path}"),
    ("storage.validation.path_not_file", "路径不是文件: {path}", "Path is not a file: {path}"),
    ("storage.validation.file_not_executable", "文件不可执行: {path}", "File is not executable: {path}"),
    ("storage.validation.command_empty", "命令名称或路径不能为空", "Command name or path cannot be empty"),
    ("storage.validation.command_not_found", "未在环境变量或指定路径找到可执行命令: {command}", "Executable command not found in PATH or specified path: {command}"),
    ("storage.validation.directory_not_exists", "目录不存在: {path}", "Directory does not exist: {path}"),
    ("storage.validation.category_name_empty", "分类名称不能为空", "Category name cannot be empty"),
    ("storage.validation.category_name_too_long", "分类名称过长", "Category name is too long"),
    ("storage.validation.category_name_exists", "分类名称 {name} 已存在", "Category with name {name} already exists"),
    ("storage.validation.env_key_empty", "环境变量键不能为空", "Environment variable key cannot be empty"),
    ("storage.validation.env_key_invalid", "环境变量键包含非法字符: {key}", "Invalid character in environment key: {key}"),
    ("storage.validation.alias_conflict", "别名 '{alias}' 与内置命令冲突", "Alias '{alias}' conflicts with built-in commands"),
    ("storage.validation.alias_exists", "别名 '{alias}' 已存在", "Alias '{alias}' already exists"),
    ("storage.validation.template_name_empty", "模板名称不能为空", "Template name cannot be empty"),
    ("storage.validation.template_name_exists", "该 CLI 下已存在同名模板 {name}", "Template with name {name} already exists for this CLI"),
    ("storage.validation.workdir_not_exists", "工作目录不存在: {path}", "Working directory does not exist: {path}"),
    ("storage.validation.cli_path_not_exists", "CLI 工具路径不存在: {path}", "CLI tool path does not exist: {path}"),
    ("storage.validation.env_duplicate", "环境变量 '{key}' 的值 '{value}' 已存在", "Environment variable '{key}' with value '{value}' already exists"),
    ("storage.validation.env_not_found", "未找到环境变量", "Environment variable not found"),
    ("storage.validation.env_exists", "环境变量 '{key}' 已存在", "Environment variable '{key}' already exists"),
    ("storage.validation.project_root_not_exists", "项目根目录不存在: {path}", "Project root directory does not exist: {path}"),
    ("storage.validation.project_not_found", "未找到项目", "Project not found"),
    ("storage.validation.project_name_empty", "项目名称不能为空", "Project name cannot be empty"),
    ("storage.validation.project_id_not_found", "未找到 ID 为 {id} 的项目", "Project with ID {id} not found"),
    ("storage.validation.skill_dir_not_found", "映射到本项目的技能 '{name}' 目录不存在", "Skill '{name}' directory does not exist mapping this project"),
    ("storage.validation.skill_enable_failed", "启用技能失败: {detail}", "Failed to enable skill: {detail}"),
    ("storage.validation.skill_md_create_failed", "创建 SKILL.md 失败: {detail}", "Failed to create SKILL.md: {detail}"),
    ("storage.validation.skill_disable_failed", "禁用技能失败: {detail}", "Failed to disable skill: {detail}"),
    ("storage.validation.document_exists", "文档 '{path}' 已存在", "Document at '{path}' already exists"),
    ("storage.validation.dir_create_failed", "创建目录结构失败: {detail}", "Failed to create directory structure: {detail}"),
    ("storage.validation.invalid_file_path", "非法的文件目标路径", "Invalid file target path"),
    ("storage.validation.agent_doc_write_failed", "写入 Agent 文档失败: {detail}", "Failed to write agent document: {detail}"),
    ("storage.validation.global_skill_name_exists", "全局技能 '{name}' 已存在", "Global skill with name '{name}' already exists"),
    ("storage.validation.global_skill_id_not_found", "未找到 ID 为 {id} 的全局技能", "Global skill with ID {id} not found"),
    ("storage.validation.global_doc_alias_exists", "全局文档模板别名 '{alias}' 已存在", "Global doc template with alias '{alias}' already exists"),
    ("storage.validation.global_doc_id_not_found", "未找到 ID 为 {id} 的全局文档模板", "Global doc template with ID {id} not found"),
    ("storage.validation.global_skill_template_not_found", "未找到 ID 为 {id} 的全局技能模板", "Global skill template with ID {id} not found"),
    ("storage.validation.skill_dir_create_failed", "创建技能目录失败: {detail}", "Failed to create skill directory: {detail}"),
    ("storage.validation.skill_md_write_failed", "写入 SKILL.md 失败: {detail}", "Failed to write SKILL.md: {detail}"),
    ("storage.validation.skill_file_dir_failed", "创建技能文件目录结构失败: {detail}", "Failed to create directory structure for skill file: {detail}"),
    ("storage.validation.skill_file_write_failed", "写入技能文件 '{path}' 失败: {detail}", "Failed to write skill file '{path}': {detail}"),
    ("storage.validation.document_write_failed", "写入文档失败: {detail}", "Failed to write document: {detail}"),
    ("storage.validation.invalid_folder_path", "非法的目录路径", "Invalid folder path"),
    ("storage.validation.skill_md_read_failed", "读取 SKILL.md 失败: {detail}", "Failed to read SKILL.md: {detail}"),
    ("storage.validation.selected_path_invalid", "所选路径不存在或不是目录", "Selected path does not exist or is not a directory"),
    ("storage.validation.skill_md_missing", "目录中必须包含 'SKILL.md' 或 'Skill.md' 文件", "The directory must contain a 'SKILL.md' or 'Skill.md' file"),
    ("storage.error.scan_path", "扫描 PATH 失败: {detail}", "Failed to scan PATH: {detail}"),
    ("storage.error.load_config", "加载配置失败: {detail}", "Failed to load config: {detail}"),
    ("storage.error.save_config", "保存配置失败: {detail}", "Failed to save config: {detail}"),
    // ---- 存储层错误 ----
    ("storage.error.directory", "无法解析本地 AppData 或配置目录", "Could not resolve local AppData or configuration directory"),
    ("storage.error.io", "I/O 错误: {detail}", "I/O error occurred: {detail}"),
    ("storage.error.serialization", "配置解析或序列化失败: {detail}", "Failed to parse or serialize configuration: {detail}"),
    ("storage.error.cli_tool_not_found", "未找到 CLI 工具: {name}", "CLI tool not found: {name}"),
    ("storage.error.category_not_found", "未找到分类: {name}", "Category not found: {name}"),
    ("storage.error.template_not_found", "未找到模板: {name}", "Template not found: {name}"),
    ("storage.error.validation", "校验失败: {detail}", "Validation error: {detail}"),
    // ---- 托盘与系统通知 ----
    ("tray.show", "显示主窗口", "Show Loom"),
    ("tray.maximize", "最大化", "Maximize"),
    ("tray.minimize", "最小化", "Minimize"),
    ("tray.quit", "退出", "Quit"),
    ("notify.completed.title", "任务已完成", "Task Completed"),
    ("notify.completed.body", "任务已执行完毕", "Task finished"),
    ("notify.question.title", "需要确认", "Needs Confirmation"),
    ("notify.question.body", "需要用户输入确认", "Waiting for user input"),
    ("notify.error.title", "执行异常", "Execution Error"),
    ("notify.error.body", "执行发生错误", "An error occurred"),
    // ---- CLI 注入 ----
    ("cli_install.not_embedded", "当前构建未内嵌 loom CLI（开发模式）。", "This build does not embed the loom CLI (development mode)."),
    ("cli_install.home_unresolved", "无法解析用户主目录。", "Could not resolve the user home directory."),
    ("cli_install.create_dir_failed", "创建目录 {path} 失败: {detail}", "Failed to create directory {path}: {detail}"),
    ("cli_install.write_temp_failed", "写入临时文件 {path} 失败: {detail}", "Failed to write temp file {path}: {detail}"),
    ("cli_install.replace_failed", "替换 {path} 失败（可能被占用，请关闭正在运行的 loom 命令后重试）: {detail}", "Failed to replace {path} (it may be in use; close running loom commands and retry): {detail}"),
    ("cli_install.write_version_failed", "写入版本元数据 {path} 失败: {detail}", "Failed to write version metadata {path}: {detail}"),
    ("cli_install.open_registry_failed", "打开注册表 HKCU\\Environment 失败: {detail}", "Failed to open registry HKCU\\Environment: {detail}"),
    ("cli_install.write_path_failed", "写入用户 PATH 失败: {detail}", "Failed to write user PATH: {detail}"),
    // ---- Git ----
    ("git.run_failed", "执行 git 命令失败: {args}: {detail}", "Failed to run git command {args}: {detail}"),
    ("git.timeout", "git 命令超时: {timeout}", "git command timed out: {timeout}"),
    ("git.fetch_failed", "拉取远端失败: {detail}", "Fetch failed: {detail}"),
    ("git.path_not_exists", "项目路径不存在", "Project path does not exist"),
    ("git.updated_successfully", "更新成功", "Updated successfully"),
    ("git.failed_without_message", "失败但没有错误信息", "Failed without message"),
    ("git.pull_error", "执行 pull 出错: {detail}", "Pull execution error: {detail}"),
    // ---- Agent 配置 ----
    ("agent.http_client_failed", "构建 HTTP 客户端失败: {detail}", "Failed to build HTTP client: {detail}"),
    ("agent.unsupported", "不支持的 Agent: {name}", "Unsupported agent: {name}"),
    ("agent.version_parse_failed", "无法从更新器清单中解析版本号", "Failed to parse version from updater manifest"),
    ("agent.version_parse_failed_response", "无法从响应中解析版本号", "Failed to parse version from response"),
    ("agent.http_status", "HTTP {status}", "HTTP {status}"),
    ("agent.request_failed", "请求失败: {detail}", "Request failed: {detail}"),
    ("agent.server_error", "服务端返回错误状态 {status}: {body}", "Server returned error status {status}: {body}"),
    ("agent.parse_json_failed", "解析响应 JSON 失败: {detail}", "Failed to parse response JSON: {detail}"),
    ("agent.unknown_models_payload", "无法识别的模型列表结构: {detail}", "Unrecognized models payload structure: {detail}"),
    ("agent.create_config_dir_failed", "创建配置目录失败: {detail}", "Failed to create config dir: {detail}"),
    ("agent.serialize_failed", "序列化 {file} 失败: {detail}", "Failed to serialize {file}: {detail}"),
    ("agent.write_tmp_failed", "写入临时文件 {file} 失败: {detail}", "Failed to write temp file {file}: {detail}"),
    ("agent.rename_failed", "重命名 {file} 失败: {detail}", "Failed to rename {file}: {detail}"),
    ("agent.home_missing", "无法定位用户主目录", "Could not find user home directory"),
    // ---- MCP 适配层 ----
    ("mcp.unsupported", "该 Agent 暂不支持 MCP 管理: {name}", "MCP management is not supported for this agent: {name}"),
    ("mcp.no_primary", "适配层缺少主配置来源: {name}", "Adapter has no primary config source: {name}"),
    ("mcp.name_empty", "MCP 条目名称不能为空", "MCP entry name must not be empty"),
    ("mcp.entry_not_object", "MCP 条目必须是 JSON 对象", "MCP entry must be a JSON object"),
    ("mcp.entry_target_missing", "条目必须包含 command 或 url", "Entry must define a command or url"),
    ("mcp.opencode_type_required", "opencode 条目需声明 local 或 remote 类型", "opencode entry requires a local or remote type"),
    ("mcp.source_bad_shape", "配置文件结构不符: {file}", "Config file shape invalid: {file}"),
    ("mcp.source_parse_error", "配置 JSON 解析失败: {detail}", "Config JSON parse failed: {detail}"),
    ("mcp.entry_not_found", "未找到条目: {name}", "Entry not found: {name}"),
    ("mcp.toggle_unsupported", "该 Agent 不支持启用/停用条目: {name}", "This agent does not support toggling entries: {name}"),
    ("mcp.read_failed", "读取配置失败: {detail}", "Failed to read config: {detail}"),
    // ---- MCP 中转站 (hub) ----
    ("hub.dir_unresolved", "无法定位 ~/.loom 目录", "Could not resolve the ~/.loom directory"),
    ("hub.env_ref_missing", "$LOOM 全局变量缺失: {keys}", "Missing $LOOM global variables: {keys}"),
    ("hub.transport_invalid", "非法的传输类型: {transport}", "Invalid transport type: {transport}"),
    ("hub.drift_detail", "Agent 侧条目已被外部修改，与台账不一致", "The agent-side entry was modified externally and no longer matches the ledger"),
    ("hub.adopt_detail", "条目内容与目标一致（非台账托管）", "Entry matches the target (not ledger-managed)"),
    ("hub.shadow_detail", "同名条目由外部创建且内容不同", "A same-named entry exists externally with different content"),
    ("hub.skip_unmanaged", "条目非台账托管，跳过删除", "Entry is not ledger-managed; deletion skipped"),
    // ---- Skill 可视化 ----
    ("skill.name_invalid", "Skill 名称非法", "Invalid skill name"),
    ("skill.name_reserved", "Skill 名称 '{name}' 为 Loom 保留名称，不可覆盖或回收", "Skill name '{name}' is reserved by Loom"),
    ("skill.dir_not_found", "未找到 Skill 目录: {name}", "Skill directory not found: {name}"),
    ("skill.md_missing", "Skill 目录缺少 SKILL.md: {path}", "Skill directory is missing SKILL.md: {path}"),
    ("skill.drift_detail", "Agent 侧 Skill 内容已被外部修改，与台账不一致", "The agent-side skill was modified externally and no longer matches the ledger"),
    ("skill.adopt_detail", "Skill 内容与中转站一致（非台账托管）", "Skill matches the hub (not ledger-managed)"),
    ("skill.shadow_detail", "同名 Skill 由外部创建且内容不同", "A same-named skill exists externally with different content"),
    ("skill.skip_unmanaged", "Skill 非台账托管，跳过删除", "Skill is not ledger-managed; deletion skipped"),
    ("skill.toggle_failed", "切换 Skill 状态失败: {detail}", "Failed to toggle skill state: {detail}"),
    ("agent.extra_config_label", "自定义 API 配置", "Custom API Configuration"),
    ("agent.fetch_thread_panic", "拉取线程执行异常", "Model fetch thread panicked"),
    ("agent.write_thread_panic", "写入线程执行异常", "Config write thread panicked"),
    // ---- 默认分类 ----
    ("category.default.system", "系统", "System"),
    ("category.default.development", "开发", "Development"),
    ("category.default.system_desc", "系统指令与工具", "System commands and tools"),
    ("category.default.development_desc", "开发工具与编译器", "Development tools and compilers"),
    // ---- GUI 文件操作 ----
    ("file.dir_not_exists", "目录不存在: {path}", "Directory does not exist: {path}"),
    ("file.not_a_directory", "路径不是目录: {path}", "Path is not a directory: {path}"),
    ("file.read_dir_failed", "读取目录失败: {detail}", "Failed to read directory: {detail}"),
    ("file.item_not_exists", "文件或文件夹不存在: {path}", "File/Folder does not exist: {path}"),
    ("file.open_command_failed", "执行打开命令失败: {detail}", "Failed to run open command: {detail}"),
    ("file.open_command_status", "打开命令退出码: {status}", "Open command exited with status: {status}"),
    ("file.target_not_exists", "目标不存在: {path}", "Item does not exist: {path}"),
    ("file.not_exists", "文件不存在: {path}", "File does not exist: {path}"),
    ("file.target_is_directory", "目标为目录而非文本文件: {path}", "Target is a directory, not a text file: {path}"),
    ("file.read_failed", "读取文件失败 ({path}): {detail}", "Failed to read file ({path}): {detail}"),
    ("file.create_parent_failed", "创建父目录失败 ({path}): {detail}", "Failed to create parent directory ({path}): {detail}"),
    ("file.write_failed", "写入文件失败 ({path}): {detail}", "Failed to write file ({path}): {detail}"),
    ("file.path_not_exists", "路径不存在", "Path does not exist"),
    ("file.dialog_thread_panic", "文件选择对话框线程异常: {detail}", "File dialog thread panicked: {detail}"),
    // ---- 终端 (PTY) ----
    ("pty.create_stdin_pipe_failed", "创建 stdin 管道失败: {detail}", "Failed to create stdin pipe: {detail}"),
    ("pty.create_stdout_pipe_failed", "创建 stdout 管道失败: {detail}", "Failed to create stdout pipe: {detail}"),
    ("pty.create_pseudo_console_failed", "CreatePseudoConsole 失败: HRESULT 0x{code}", "CreatePseudoConsole failed: HRESULT 0x{code}"),
    ("pty.init_attr_list_failed", "InitializeProcThreadAttributeList 失败: {detail}", "InitializeProcThreadAttributeList failed: {detail}"),
    ("pty.update_attr_failed", "UpdateProcThreadAttribute 失败: {detail}", "UpdateProcThreadAttribute failed: {detail}"),
    ("pty.create_process_failed", "CreateProcessW 失败: {detail}", "CreateProcessW failed: {detail}"),
    ("pty.session_not_found", "未找到终端会话", "Terminal session not found"),
    ("pty.write_failed", "写入终端失败: {detail}", "Failed to write to terminal: {detail}"),
    ("pty.resize_failed", "调整终端尺寸失败: HRESULT 0x{code}", "Resize failed: HRESULT 0x{code}"),
    // ---- Hermes ----
    ("hermes.credentials_required", "App ID 和 App Secret 不能为空", "App ID and App Secret cannot be empty"),
    ("hermes.acp_start_failed", "启动 ACP 失败: {detail}", "Failed to start ACP: {detail}"),
    ("hermes.acp_not_running", "ACP 子进程未运行", "ACP subprocess is not running"),
    ("hermes.write_acp_stdin_failed", "写入 ACP stdin 失败: {detail}", "Failed to write ACP stdin: {detail}"),
    ("hermes.acp_spawn_failed", "启动 ACP 进程错误: {detail}", "Failed to spawn ACP process: {detail}"),
    ("hermes.acp_stdout_unavailable", "无法获取 ACP stdout", "Failed to obtain ACP stdout"),
    ("hermes.acp_stdin_unavailable", "无法获取 ACP stdin", "Failed to obtain ACP stdin"),
    // ---- Hermes 飞书长连接 ----
    ("hermes.ws.request_endpoint_failed", "请求飞书长连接接入点失败: {detail}", "Failed to request the Lark long-connection endpoint: {detail}"),
    ("hermes.ws.endpoint_http_status", "获取接入点接口返回 HTTP 状态码: {status}", "Endpoint API returned HTTP status: {status}"),
    ("hermes.ws.endpoint_parse_failed", "解析接入点响应失败: {detail}", "Failed to parse the endpoint response: {detail}"),
    ("hermes.ws.invalid_credentials", "飞书凭据无效，请检查 App ID 与 App Secret 是否匹配", "Invalid Lark credentials; check whether App ID and App Secret match"),
    ("hermes.ws.app_secret_invalid", "App Secret 错误", "Invalid App Secret"),
    ("hermes.ws.app_id_missing", "App ID 不存在", "App ID does not exist"),
    ("hermes.ws.websocket_mode_disabled", "应用尚未在飞书开放平台配置长连接 (WebSocket) 模式", "The app has not enabled long-connection (WebSocket) mode on the Lark platform"),
    ("hermes.ws.unknown_error_code", "飞书错误码: {code}", "Lark error code: {code}"),
    ("hermes.ws.endpoint_failed", "获取长连接失败 ({code}): {detail}", "Failed to obtain the long connection ({code}): {detail}"),
    ("hermes.ws.endpoint_no_data", "接入点响应未包含数据", "The endpoint response contained no data"),
    ("hermes.ws.endpoint_url_empty", "飞书返回的 WebSocket URL 为空", "Lark returned an empty WebSocket URL"),
    ("hermes.ws.retry_exhausted", "多次连接失败 (已重试 {attempts} 次): {detail}", "Connection failed repeatedly ({attempts} retries): {detail}"),
    ("hermes.ws.endpoint_unreachable", "获取端点失败: {detail}", "Failed to obtain the endpoint: {detail}"),
    ("hermes.ws.connect_failed", "WebSocket 建连失败: {detail}", "Failed to establish the WebSocket connection: {detail}"),
    ("hermes.ws.gateway_unreachable", "无法连接飞书长连接网关 (已尝试 {attempts} 次): {detail}", "Cannot reach the Lark long-connection gateway ({attempts} attempts): {detail}"),
    ("hermes.ws.heartbeat_failed", "发送心跳失败: {detail}", "Failed to send the heartbeat: {detail}"),
    ("hermes.ws.link_dropped", "WebSocket 链接中断: {detail}", "WebSocket link dropped: {detail}"),
    ("hermes.ws.server_closed", "服务端关闭连接", "The server closed the connection"),
];

/// 按 key 取出指定语言下的文案；词典中缺失该 key 时返回 key 本身。
pub fn msg_lang(lang: Language, key: &str) -> &str {
    for (k, zh, en) in MESSAGES {
        if *k == key {
            return match lang {
                Language::Zh => zh,
                Language::En => en,
            };
        }
    }
    key
}

/// 按 key 取出当前语言下的文案。
pub fn msg(key: &str) -> String {
    msg_lang(current_language(), key).to_string()
}

/// 按 key 取出当前语言下的文案，并替换 `{name}` 占位符。
pub fn msgf(key: &str, args: &[(&str, &str)]) -> String {
    msgf_lang(current_language(), key, args)
}

/// 按 key 取出指定语言下的文案，并替换 `{name}` 占位符。
pub fn msgf_lang(lang: Language, key: &str, args: &[(&str, &str)]) -> String {
    let template = msg_lang(lang, key).to_string();
    let mut out = template;
    for (name, value) in args {
        out = out.replace(&format!("{{{}}}", name), value);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_normalizes_language_tags() {
        assert_eq!(Language::parse("en"), Language::En);
        assert_eq!(Language::parse("EN"), Language::En);
        assert_eq!(Language::parse("en-US"), Language::En);
        assert_eq!(Language::parse("en_GB"), Language::En);
        assert_eq!(Language::parse("zh"), Language::Zh);
        assert_eq!(Language::parse("zh-CN"), Language::Zh);
        assert_eq!(Language::parse(""), Language::Zh);
        assert_eq!(Language::parse("  "), Language::Zh);
    }

    #[test]
    fn message_lookup_falls_back_to_key() {
        assert_eq!(msg_lang(Language::En, "tray.quit"), "Quit");
        assert_eq!(msg_lang(Language::Zh, "tray.quit"), "退出");
        assert_eq!(msg_lang(Language::En, "does.not.exist"), "does.not.exist");
    }
    #[test]
    fn message_arguments_are_substituted() {
        let text = msgf_lang(Language::En, "storage.error.io", &[("detail", "boom")]);
        assert_eq!(text, "I/O error occurred: boom");
    }

    #[test]
    fn dictionary_has_both_languages() {
        for (key, zh, en) in MESSAGES {
            assert!(!key.is_empty(), "词典条目缺少 key");
            assert!(!zh.is_empty(), "词典条目 {} 缺少中文", key);
            assert!(!en.is_empty(), "词典条目 {} 缺少英文", key);
        }
    }

    #[test]
    fn dictionary_keys_are_unique() {
        let mut seen = std::collections::HashSet::new();
        for (key, _, _) in MESSAGES {
            assert!(seen.insert(*key), "词典存在重复 key: {}", key);
        }
    }

    /// 提取文案中的 `{placeholder}` 占位符集合。
    fn placeholders(value: &str) -> Vec<&str> {
        let mut out = Vec::new();
        let mut rest = value;
        while let Some(start) = rest.find('{') {
            let Some(len) = rest[start..].find('}') else {
                break;
            };
            out.push(&rest[start + 1..start + len]);
            rest = &rest[start + len + 1..];
        }
        out.sort_unstable();
        out
    }

    #[test]
    fn dictionary_placeholders_match_between_languages() {
        for (key, zh, en) in MESSAGES {
            assert_eq!(
                placeholders(zh),
                placeholders(en),
                "词典条目 {} 的占位符在两种语言下不一致",
                key
            );
        }
    }

    #[test]
    fn english_entries_contain_no_cjk() {
        for (key, _, en) in MESSAGES {
            assert!(
                !en.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)),
                "英文条目 {} 残留中文: {}",
                key,
                en
            );
        }
    }
}
