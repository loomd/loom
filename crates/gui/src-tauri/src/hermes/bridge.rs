use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter};

use super::audit::{current_date_str, current_timestamp_str, AuditLogger, AuditRecord};
use super::client::{
    build_permission_request_card, build_permission_resolved_card, LarkClient, QuotedMessageInfo,
};
use super::ws::{LarkEventHandler, LarkWsClient};
/// 在 ACP 返回的 model 选项列表中匹配目标模型。
///
/// 选项形如：`{"value": "m:custom_provider%3Aloom:claude-sonnet-4-6:v:thinking", "name": "claude-sonnet-4-6 · thinking"}`
/// 目标模型形如：`custom_provider:loom/claude-sonnet-4-6`、`claude-sonnet-4-6` 或全值。
pub fn match_model_option(target: &str, options: &[serde_json::Value]) -> Option<String> {
    let target_clean = target.trim();
    if target_clean.is_empty() || target_clean.eq_ignore_ascii_case("default") {
        return None;
    }

    // 1. 完全精确匹配 value 或 name
    for opt in options {
        if let Some(val) = opt.get("value").and_then(|v| v.as_str()) {
            if val == target_clean {
                return Some(val.to_string());
            }
        }
        if let Some(name) = opt.get("name").and_then(|v| v.as_str()) {
            if name.eq_ignore_ascii_case(target_clean) {
                if let Some(val) = opt.get("value").and_then(|v| v.as_str()) {
                    return Some(val.to_string());
                }
            }
        }
    }

    // 2. 结构化拆解：针对形如 "custom_provider:loom/claude-sonnet-4-6" 或 "provider/model"
    let (target_provider, target_model) = if let Some(slash_idx) = target_clean.find('/') {
        let (p, m) = target_clean.split_at(slash_idx);
        (Some(p.trim()), m[1..].trim())
    } else {
        (None, target_clean)
    };

    let target_provider_encoded = target_provider.map(|p| p.replace(':', "%3A").to_lowercase());
    let target_provider_raw = target_provider.map(|p| p.to_lowercase());
    let target_model_lower = target_model.to_lowercase();

    let mut best_val: Option<String> = None;
    let mut best_score: i32 = -1;

    for opt in options {
        let val = opt.get("value").and_then(|v| v.as_str()).unwrap_or("");
        let name = opt.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let val_lower = val.to_lowercase();
        let name_lower = name.to_lowercase();

        // ACP 模型 value 结构约定为冒号分隔：m : provider : model : ...
        let parts: Vec<&str> = val.split(':').collect();
        let opt_provider = if parts.len() > 1 { parts[1].to_lowercase() } else { String::new() };
        let opt_model = if parts.len() > 2 { parts[2].to_lowercase() } else { String::new() };

        let mut score: i32 = 0;

        // 匹配 model
        if !target_model_lower.is_empty() {
            if opt_model == target_model_lower {
                score += 30;
            } else if opt_model.contains(&target_model_lower)
                || val_lower.contains(&target_model_lower)
                || name_lower.contains(&target_model_lower)
            {
                score += 15;
            }
        }

        // 匹配 provider
        if let Some(ref tp_enc) = target_provider_encoded {
            if opt_provider == *tp_enc {
                score += 40;
            } else if let Some(ref tp_raw) = target_provider_raw {
                if opt_provider == *tp_raw || val_lower.contains(tp_enc) {
                    score += 25;
                }
            }
        }

        // 倾向带有 thinking 变体的选项
        if val.contains(":v:thinking") {
            score += 1;
        }

        if score > best_score && score >= 15 {
            best_score = score;
            best_val = Some(val.to_string());
        }
    }

    best_val
}

#[derive(Debug, PartialEq, Eq)]
pub enum HermesCommand {
    Help,
    NewSession(Option<String>),
    ListModels,
    SwitchModel(String),
    Stop(Option<String>),
}

pub fn parse_hermes_command(text: &str) -> Option<HermesCommand> {
    let trimmed = text.trim();

    // 匹配 /help / @help / help
    if trimmed.eq_ignore_ascii_case("/help")
        || trimmed.eq_ignore_ascii_case("@help")
        || trimmed.eq_ignore_ascii_case("help")
    {
        return Some(HermesCommand::Help);
    }

    // 匹配 /stop / @stop / stop 以及连带新消息（如 /stop 改用 Python 实现）
    for prefix in ["/stop", "@stop", "stop"] {
        if trimmed.eq_ignore_ascii_case(prefix) {
            return Some(HermesCommand::Stop(None));
        }
        if trimmed.to_lowercase().starts_with(prefix) {
            let after = &trimmed[prefix.len()..];
            if after.starts_with(char::is_whitespace)
                || after.starts_with(':')
                || after.starts_with('：')
                || after.starts_with(',')
                || after.starts_with('，')
            {
                let trailing = after
                    .trim_start_matches(|c: char| {
                        c.is_whitespace() || c == ':' || c == '：' || c == ',' || c == '，'
                    })
                    .trim();
                return if !trailing.is_empty() {
                    Some(HermesCommand::Stop(Some(trailing.to_string())))
                } else {
                    Some(HermesCommand::Stop(None))
                };
            }
        }
    }

    // 匹配 /new / @new / new 以及连带新消息（如 /new 请帮我分析项目结构）
    for prefix in ["/new", "@new", "new"] {
        if trimmed.eq_ignore_ascii_case(prefix) {
            return Some(HermesCommand::NewSession(None));
        }
        if trimmed.to_lowercase().starts_with(prefix) {
            let after = &trimmed[prefix.len()..];
            if after.starts_with(char::is_whitespace)
                || after.starts_with(':')
                || after.starts_with('：')
                || after.starts_with(',')
                || after.starts_with('，')
            {
                let trailing = after
                    .trim_start_matches(|c: char| {
                        c.is_whitespace() || c == ':' || c == '：' || c == ',' || c == '，'
                    })
                    .trim();
                return if !trailing.is_empty() {
                    Some(HermesCommand::NewSession(Some(trailing.to_string())))
                } else {
                    Some(HermesCommand::NewSession(None))
                };
            }
        }
    }

    // 匹配单纯的 /models / @models / models / /model-list / @model-list / model-list
    if trimmed.eq_ignore_ascii_case("/models")
        || trimmed.eq_ignore_ascii_case("@models")
        || trimmed.eq_ignore_ascii_case("models")
        || trimmed.eq_ignore_ascii_case("/model-list")
        || trimmed.eq_ignore_ascii_case("@model-list")
        || trimmed.eq_ignore_ascii_case("model-list")
        || trimmed.eq_ignore_ascii_case("/model")
        || trimmed.eq_ignore_ascii_case("@model")
        || trimmed.eq_ignore_ascii_case("model")
    {
        return Some(HermesCommand::ListModels);
    }

    // 匹配带参数的 /models <model> / /model <model> / @models <model> / @model <model>
    for prefix in ["/models", "/model", "@models", "@model", "models", "model"] {
        if trimmed.to_lowercase().starts_with(prefix) {
            let remainder = trimmed[prefix.len()..].trim();
            if remainder.starts_with("-list") {
                return Some(HermesCommand::ListModels);
            }
            if !remainder.is_empty() {
                return Some(HermesCommand::SwitchModel(remainder.to_string()));
            }
        }
    }

    None
}

/// 飞书消息转 Agent Prompt 的上下文参数
#[derive(Debug, Clone, Default)]
pub struct HermesPromptContext<'a> {
    pub sender_name: Option<&'a str>,
    pub sender_id: &'a str,
    pub chat_type: &'a str,
    pub chat_id: &'a str,
    pub chat_name: Option<&'a str>,
    pub include_chat_context: bool,
    pub quoted_info: Option<&'a QuotedMessageInfo>,
}

/// 格式化飞书消息为 Agent Prompt（注入发言者身份、首轮群聊元信息和引用回复上下文）
pub fn format_hermes_prompt(
    ctx: &HermesPromptContext,
    raw_text: &str,
) -> String {
    let mut parts = Vec::new();

    // 1. 群聊感知：仅在首轮对话时注入群聊名称和群聊 ID，声明仅作背景参考，无需主动拉取群历史记录
    if ctx.chat_type == "group" && ctx.include_chat_context {
        let chat_desc = if let Some(name) = ctx.chat_name.filter(|s| !s.trim().is_empty()) {
            format!("「{}」(群ID: {})", name, ctx.chat_id)
        } else {
            format!("(群ID: {})", ctx.chat_id)
        };
        parts.push(format!(
            "[当前处于群聊{}，仅作会话背景参考，请直接回答当前发言，无需也不要主动拉取群历史记录]",
            chat_desc
        ));
    }

    // 2. 引用回复感知：当用户回复了某条消息时注入被回复内容
    if let Some(quoted) = ctx.quoted_info {
        let q_sender = quoted
            .sender_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&quoted.sender_id);

        if quoted.text.contains('\n') {
            parts.push(format!(
                "[引用回复: {}说:\n\"\"\"\n{}\n\"\"\"]",
                q_sender, quoted.text
            ));
        } else {
            parts.push(format!("[引用回复: {}说: \"{}\"]", q_sender, quoted.text));
        }
    }

    // 3. 发言者身份感知：在发言前注入 "xxx说："
    let speaker = ctx.sender_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(ctx.sender_id);
    parts.push(format!("{}说：\n{}", speaker, raw_text));

    parts.join("\n")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HermesLogEntry {
    pub timestamp: String,
    pub direction: String, // "in" | "out"
    pub user_name: String,
    pub chat_type: String, // "p2p" | "group"
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HermesStatus {
    pub state: String, // "stopped" | "connecting" | "connected" | "error"
    pub error_message: Option<String>,
    pub log_entries: Vec<HermesLogEntry>,
    pub connected_since: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct HermesConfig {
    pub app_id: String,
    pub app_secret: String,
    pub default_project_id: String,
    #[serde(default)]
    pub auto_start: bool,
}

struct PendingPermission {
    acp_request_id: serde_json::Value,
    tool_name: String,
    #[allow(dead_code)]
    chat_id: String,
    card_message_id: Option<String>,
    allow_option_id: Option<String>,
}

struct ActiveChatSession {
    current_chunk_buffer: String,
    accumulated_content: String,
    #[allow(dead_code)]
    last_updated: Instant,
    is_finished: bool,
    chat_type: String,
    current_message_id: Option<String>,
}

struct PendingSessionRequest {
    chat_id: String,
    chat_type: String,
    initial_prompt: Option<String>,
}

pub struct HermesBridge {
    app_handle: Option<AppHandle>,
    client: Arc<LarkClient>,
    project_path: String,
    stop_signal: Arc<AtomicBool>,
    status: Arc<Mutex<HermesStatus>>,
    acp_stdin: Arc<Mutex<Option<ChildStdin>>>,
    acp_child: Arc<Mutex<Option<Child>>>,
    next_rpc_id: AtomicI64,
    active_chats: Arc<Mutex<HashMap<String, ActiveChatSession>>>,
    pending_permissions: Arc<Mutex<HashMap<String, PendingPermission>>>,
    current_acp_session_id: Arc<Mutex<Option<String>>>,
    chat_to_session: Arc<Mutex<HashMap<String, String>>>,
    session_to_chat: Arc<Mutex<HashMap<String, String>>>,
    model_options: Arc<Mutex<Vec<serde_json::Value>>>,
    current_model: Arc<Mutex<String>>,
    pending_model_configs: Arc<Mutex<HashMap<String, String>>>,
    pending_session_requests: Arc<Mutex<HashMap<i64, PendingSessionRequest>>>,
    pending_prompt_to_chat: Arc<Mutex<HashMap<i64, String>>>,
    known_context_chats: Arc<Mutex<HashSet<String>>>,
    pub audit_logger: Arc<AuditLogger>,
}

impl HermesBridge {
    pub fn new(
        app_handle: Option<AppHandle>,
        app_id: String,
        app_secret: String,
        project_path: String,
    ) -> Self {
        let client = Arc::new(LarkClient::new(app_id, app_secret));
        let status = Arc::new(Mutex::new(HermesStatus {
            state: "connecting".to_string(),
            error_message: None,
            log_entries: Vec::new(),
            connected_since: None,
        }));

        Self {
            app_handle,
            client,
            project_path,
            stop_signal: Arc::new(AtomicBool::new(false)),
            status,
            acp_stdin: Arc::new(Mutex::new(None)),
            acp_child: Arc::new(Mutex::new(None)),
            next_rpc_id: AtomicI64::new(1),
            active_chats: Arc::new(Mutex::new(HashMap::new())),
            pending_permissions: Arc::new(Mutex::new(HashMap::new())),
            current_acp_session_id: Arc::new(Mutex::new(None)),
            chat_to_session: Arc::new(Mutex::new(HashMap::new())),
            session_to_chat: Arc::new(Mutex::new(HashMap::new())),
            model_options: Arc::new(Mutex::new(Vec::new())),
            current_model: Arc::new(Mutex::new(String::new())),
            pending_model_configs: Arc::new(Mutex::new(HashMap::new())),
            pending_session_requests: Arc::new(Mutex::new(HashMap::new())),
            pending_prompt_to_chat: Arc::new(Mutex::new(HashMap::new())),
            known_context_chats: Arc::new(Mutex::new(HashSet::new())),
            audit_logger: Arc::new(AuditLogger::new()),
        }
    }

    pub fn get_status(&self) -> HermesStatus {
        self.status.lock().unwrap().clone()
    }

    pub fn stop(&self) {
        self.stop_signal.store(true, Ordering::Relaxed);

        // 终止 ACP 子进程
        if let Ok(mut child_guard) = self.acp_child.lock() {
            if let Some(mut child) = child_guard.take() {
                let _ = child.kill();
            }
        }
        if let Ok(mut stdin_guard) = self.acp_stdin.lock() {
            *stdin_guard = None;
        }

        // 更新状态为已停止
        if let Ok(mut s) = self.status.lock() {
            s.state = "stopped".to_string();
            s.error_message = None;
            self.broadcast_status(&s);
        }
    }

    pub fn start(self: Arc<Self>) {
        // 初始广播 connecting 状态，确保前端第一时间展示连接状态
        if let Ok(s) = self.status.lock() {
            self.broadcast_status(&s);
        }

        // 1. 启动 ACP 子进程并启动 stdout 消费线程
        if let Err(err) = self.spawn_acp_process(&self) {
            eprintln!("[Hermes] 启动 ACP 失败: {}", err);
            let mut s = self.status.lock().unwrap();
            s.state = "error".to_string();
            s.error_message = Some(loom_core::i18n::msgf(
                "hermes.acp_start_failed",
                &[("detail", &err)],
            ));
            self.broadcast_status(&s);
            return;
        }

        // 2. 启动飞书长连接客户端
        let ws_client = LarkWsClient::new(
            self.client.clone(),
            self.clone(),
            self.stop_signal.clone(),
        );
        ws_client.start_loop();
    }

    fn broadcast_status(&self, status: &HermesStatus) {
        if let Some(app) = &self.app_handle {
            let _ = app.emit("hermes-status-update", status);
        }
    }

    fn add_log(&self, direction: &str, user_name: &str, chat_type: &str, summary: &str) {
        let now_str = chrono_like_now();
        let entry = HermesLogEntry {
            timestamp: now_str,
            direction: direction.to_string(),
            user_name: user_name.to_string(),
            chat_type: chat_type.to_string(),
            summary: summary.to_string(),
        };

        if let Ok(mut s) = self.status.lock() {
            s.log_entries.push(entry);
            // 最多保留 200 条日志
            if s.log_entries.len() > 200 {
                s.log_entries.remove(0);
            }
            self.broadcast_status(&s);
        }
    }

    /// 启动 ACP 子进程 (mcode acp)
    fn spawn_acp_process(&self, arc_self: &Arc<Self>) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        use std::os::windows::process::CommandExt;
        #[cfg(target_os = "windows")]
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        #[cfg(target_os = "windows")]
        let (mut cmd, args_display) = {
            let mut c = Command::new("cmd");
            c.args(["/C", "mcode", "acp"]);
            (c, "cmd /C mcode acp".to_string())
        };

        #[cfg(not(target_os = "windows"))]
        let (mut cmd, args_display) = {
            let acp_bin = resolve_acp_executable()?;
            let mut c = Command::new(&acp_bin);
            c.arg("acp");
            (c, format!("{} acp", acp_bin))
        };

        println!("[Hermes] 拉起 ACP 进程: {}, cwd: {}", args_display, self.project_path);

        cmd.current_dir(&self.project_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        let mut child = cmd.spawn().map_err(|e| {
            loom_core::i18n::msgf("hermes.acp_spawn_failed", &[("detail", &e.to_string())])
        })?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| loom_core::i18n::msg("hermes.acp_stdout_unavailable"))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| loom_core::i18n::msg("hermes.acp_stdin_unavailable"))?;

        *self.acp_stdin.lock().unwrap() = Some(stdin);
        *self.acp_child.lock().unwrap() = Some(child);

        // 发送 initialize
        let init_id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
        let init_req = json!({
            "jsonrpc": "2.0",
            "id": init_id,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "capabilities": {},
                "clientInfo": {
                    "name": "loom-hermes",
                    "version": "0.1"
                }
            }
        });
        self.send_to_acp(&init_req)?;

        // 监听 ACP stdout
        let self_clone = arc_self.clone();
        thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line_res in reader.lines() {
                if self_clone.stop_signal.load(Ordering::Relaxed) {
                    break;
                }
                match line_res {
                    Ok(line) => {
                        let trimmed = line.trim();
                        if !trimmed.is_empty() {
                            self_clone.handle_acp_line(trimmed);
                        }
                    }
                    Err(e) => {
                        eprintln!("[Hermes] 读取 ACP stdout 异常: {}", e);
                        break;
                    }
                }
            }

            // 若非主动停止且有在途任务，向所有在途会话发送异常终止通知并收尾
            if !self_clone.stop_signal.load(Ordering::Relaxed) {
                let mut chats = self_clone.active_chats.lock().unwrap();
                for (cid, s) in chats.iter_mut() {
                    if !s.is_finished {
                        s.is_finished = true;
                        let _ = self_clone.client.send_text_message(
                            "chat_id",
                            cid,
                            "❌ [Hermes] Agent 后台进程异常断开，当前任务已中断。",
                        );
                    }
                }
            }
        });

        Ok(())
    }

    fn send_to_acp(&self, val: &serde_json::Value) -> Result<(), String> {
        let mut guard = self.acp_stdin.lock().unwrap();
        if let Some(stdin) = guard.as_mut() {
            let mut s = serde_json::to_string(val).map_err(|e| e.to_string())?;
            s.push('\n');
            stdin
                .write_all(s.as_bytes())
                .map_err(|e| loom_core::i18n::msgf("hermes.write_acp_stdin_failed", &[("detail", &e.to_string())]))?;
            stdin.flush().map_err(|e| e.to_string())?;
            Ok(())
        } else {
            Err(loom_core::i18n::msg("hermes.acp_not_running"))
        }
    }

    /// 处理从 ACP stdout 收到的 JSON-RPC 消息
    fn handle_acp_line(&self, line: &str) {
        let parsed: serde_json::Value = match serde_json::from_str(line) {
            Ok(v) => v,
            Err(_) => return,
        };

        // 1. 如果是响应 initialize 的结果 -> 发送 notifications/initialized & session/new
        if let Some(id) = parsed.get("id").and_then(|i| i.as_i64()) {
            if id == 1 && parsed.get("result").is_some() {
                let _ = self.send_to_acp(&json!({
                    "jsonrpc": "2.0",
                    "method": "notifications/initialized",
                    "params": {}
                }));
                let session_id_req = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
                let _ = self.send_to_acp(&json!({
                    "jsonrpc": "2.0",
                    "id": session_id_req,
                    "method": "session/new",
                    "params": {
                        "cwd": self.project_path,
                        "mcpServers": []
                    }
                }));
                return;
            }

            // 如果是 session/new 的响应
            if let Some(res) = parsed.get("result") {
                if let Some(sid) = res.get("sessionId").and_then(|s| s.as_str()) {
                    // 1. 缓存可用模型列表及当前模型
                    if let Some(config_options) = res.get("configOptions").and_then(|v| v.as_array()) {
                        for opt_cfg in config_options {
                            if opt_cfg.get("id").and_then(|v| v.as_str()) == Some("model") {
                                if let Some(cur) = opt_cfg.get("currentValue").and_then(|v| v.as_str()) {
                                    let mut cur_guard = self.current_model.lock().unwrap();
                                    if cur_guard.is_empty() {
                                        *cur_guard = cur.to_string();
                                    }
                                }
                                if let Some(opts) = opt_cfg.get("options").and_then(|v| v.as_array()) {
                                    *self.model_options.lock().unwrap() = opts.clone();
                                }
                                break;
                            }
                        }
                    }

                    // 2. 检查是否为指定群聊/用户发起的 session/new 请求（自动创建或 /new / /model 指令）
                    let maybe_pending = self.pending_session_requests.lock().unwrap().remove(&id);
                    if let Some(pending) = maybe_pending {
                        let chat_id = pending.chat_id;
                        let chat_type = pending.chat_type;

                        if let Some(old_sid) = self.chat_to_session.lock().unwrap().insert(chat_id.clone(), sid.to_string()) {
                            self.session_to_chat.lock().unwrap().remove(&old_sid);
                        }
                        self.session_to_chat.lock().unwrap().insert(sid.to_string(), chat_id.clone());

                        // 若该会话有待配置的目标模型，立即发送 session/set_config_option
                        let pending_model = self.pending_model_configs.lock().unwrap().remove(&chat_id);
                        if let Some(model_val) = pending_model {
                            let cfg_id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
                            let _ = self.send_to_acp(&json!({
                                "jsonrpc": "2.0",
                                "id": cfg_id,
                                "method": "session/set_config_option",
                                "params": {
                                    "sessionId": sid,
                                    "configId": "model",
                                    "value": model_val
                                }
                            }));
                        }

                        if let Some(prompt_text) = pending.initial_prompt {
                            // 注册为当前活跃会话，以便接收后续 agent chunk 流式推送
                            {
                                let mut chats = self.active_chats.lock().unwrap();
                                chats.insert(
                                    chat_id.clone(),
                                    ActiveChatSession {
                                        current_chunk_buffer: String::new(),
                                        accumulated_content: String::new(),
                                        last_updated: Instant::now(),
                                        is_finished: false,
                                        chat_type: chat_type.clone(),
                                        current_message_id: None,
                                    },
                                );
                            }

                            // 首次接入自动建会话或 /new 连带任务：继续发起 prompt
                            let prompt_req_id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
                            self.pending_prompt_to_chat.lock().unwrap().insert(prompt_req_id, chat_id.clone());
                            let prompt_req = json!({
                                "jsonrpc": "2.0",
                                "id": prompt_req_id,
                                "method": "session/prompt",
                                "params": {
                                    "sessionId": sid,
                                    "prompt": [
                                        {
                                            "type": "text",
                                            "text": prompt_text
                                        }
                                    ]
                                }
                            });
                            if let Err(e) = self.send_to_acp(&prompt_req) {
                                eprintln!("[Hermes] 向 ACP 发送初始 prompt 失败: {}", e);
                                self.add_log("out", "Hermes", &chat_type, &format!("向 ACP 发送初始 prompt 失败: {}", e));
                                let _ = self.client.send_text_message(
                                    "chat_id",
                                    &chat_id,
                                    &format!("❌ [Hermes] 发送初始指令至 Agent 失败: {}", e),
                                );
                                let mut chats = self.active_chats.lock().unwrap();
                                if let Some(s) = chats.get_mut(&chat_id) {
                                    s.is_finished = true;
                                }
                            }
                        } else {
                            let _ = self.client.send_text_message(
                                "chat_id",
                                &chat_id,
                                &format!("🎉 [Hermes] 新对话就绪！Session ID: `{}`", sid),
                            );
                        }
                    } else {
                        // 首次启动默认 session（预热会话，等待首个接入的会话认领）
                        *self.current_acp_session_id.lock().unwrap() = Some(sid.to_string());
                    }

                    println!("[Hermes] ACP Session 创建成功: {}", sid);
                    return;
                }
            }

            // 检查是否有 pending_session_requests 出错
            if let Some(err) = parsed.get("error") {
                if let Some(pending) = self.pending_session_requests.lock().unwrap().remove(&id) {
                    let err_msg = err.get("message").and_then(|m| m.as_str()).unwrap_or("创建会话失败");
                    let _ = self.client.send_text_message(
                        "chat_id",
                        &pending.chat_id,
                        &format!("❌ [Hermes] 启动新会话失败: {}", err_msg),
                    );
                    let mut chats = self.active_chats.lock().unwrap();
                    if let Some(s) = chats.get_mut(&pending.chat_id) {
                        s.is_finished = true;
                    }
                }
            }

            // 如果是 session/prompt 的完成响应
            if parsed.get("result").is_some() || parsed.get("error").is_some() {
                let target_chat_id = parsed
                    .get("id")
                    .and_then(|i| i.as_i64())
                    .and_then(|req_id| self.pending_prompt_to_chat.lock().unwrap().remove(&req_id));

                if let Some(err) = parsed.get("error") {
                    let err_msg = err
                        .get("message")
                        .and_then(|m| m.as_str())
                        .unwrap_or("ACP 返回执行错误");
                    eprintln!("[Hermes] ACP 回复错误: {}", err);
                    if let Some(ref cid) = target_chat_id {
                        let _ = self.client.send_text_message(
                            "chat_id",
                            cid,
                            &format!("❌ [Hermes] 任务执行出错: {}", err_msg),
                        );
                    } else {
                        let chats = self.active_chats.lock().unwrap();
                        for cid in chats.keys() {
                            let _ = self.client.send_text_message(
                                "chat_id",
                                cid,
                                &format!("❌ [Hermes] 任务执行出错: {}", err_msg),
                            );
                        }
                    }
                }

                if let Some(chat_id) = target_chat_id {
                    self.flush_chat_finish(&chat_id);
                } else {
                    self.flush_all_active_chats_finish();
                }
                return;
            }
        }

        // 2. 如果是 ACP 发来的通知 (Notification)
        if let Some(method) = parsed.get("method").and_then(|m| m.as_str()) {
            match method {
                "session/update" => {
                    if let Some(params) = parsed.get("params") {
                        self.handle_session_update(params);
                    }
                }
                "session/request_permission" => {
                    let req_id = parsed.get("id").cloned().unwrap_or(json!(null));
                    if let Some(params) = parsed.get("params") {
                        self.handle_permission_request(req_id, params);
                    }
                }
                _ => {}
            }
        }
    }

    /// 发送单段回复文本（采用纯净 Markdown 卡片排版，异常时自动降级纯文本）
    fn send_segment(&self, chat_id: &str, chat_type: &str, segment: &str) {
        if segment.trim().is_empty() {
            return;
        }
        if let Err(e) = self.client.send_markdown_message("chat_id", chat_id, segment) {
            eprintln!("[Hermes] 发送回复文本段落失败: {}", e);
        }
        self.add_log(
            "out",
            "Hermes Agent",
            chat_type,
            &format!("发送回复: {}", truncate_str(segment, 40)),
        );
    }

    /// 提取并清空指定会话的当前文本缓冲，将其累加至总回复内容中
    fn flush_chat_buffer(&self, target_chat_id: &str) -> Option<(String, String)> {
        let mut chats = self.active_chats.lock().unwrap();
        let session = chats.get_mut(target_chat_id)?;
        let segment = session.current_chunk_buffer.trim().to_string();
        if segment.is_empty() {
            return None;
        }
        if !session.accumulated_content.is_empty() {
            session.accumulated_content.push_str("\n\n");
        }
        session.accumulated_content.push_str(&segment);
        session.current_chunk_buffer.clear();
        session.current_message_id = None;
        Some((session.chat_type.clone(), segment))
    }

    /// 处理流式内容更新：
    /// - 收到正式回复增量 (agent_message_chunk) 时在内存缓冲
    /// - 遇到工具调用、工具更新或思考过程时，立即将当前已缓冲文本作为独立段落发出
    /// - 彻底忽略思考过程和工具调用本身，不向飞书用户展示中间过程
    fn handle_session_update(&self, params: &serde_json::Value) {
        let sid = params.get("sessionId").and_then(|s| s.as_str());
        let target_chat_id = sid.and_then(|s| self.session_to_chat.lock().unwrap().get(s).cloned());

        let update = match params.get("update") {
            Some(u) => u,
            None => return,
        };

        let session_update = update
            .get("sessionUpdate")
            .and_then(|v| v.as_str())
            .unwrap_or("");

        if session_update == "agent_message_chunk" {
            let chunk = update
                .pointer("/content/text")
                .and_then(|t| t.as_str())
                .unwrap_or("");
            if chunk.is_empty() {
                return;
            }

            let msg_id = update
                .get("messageId")
                .and_then(|m| m.as_str())
                .map(|s| s.to_string());

            let mut to_flush = Vec::new();
            {
                let mut chats = self.active_chats.lock().unwrap();
                for (chat_id, session) in chats.iter_mut() {
                    if session.is_finished {
                        continue;
                    }
                    if let Some(ref target) = target_chat_id {
                        if chat_id != target {
                            continue;
                        }
                    }

                    // 若 messageId 发生变化且当前缓冲非空，先冲刷上一条消息段落
                    if let Some(ref mid) = msg_id {
                        if let Some(ref cur_mid) = session.current_message_id {
                            if cur_mid != mid {
                                let segment = session.current_chunk_buffer.trim().to_string();
                                if !segment.is_empty() {
                                    if !session.accumulated_content.is_empty() {
                                        session.accumulated_content.push_str("\n\n");
                                    }
                                    session.accumulated_content.push_str(&segment);
                                    session.current_chunk_buffer.clear();
                                    to_flush.push((chat_id.clone(), session.chat_type.clone(), segment));
                                }
                            }
                        }
                        session.current_message_id = Some(mid.clone());
                    }

                    session.current_chunk_buffer.push_str(chunk);
                    session.last_updated = Instant::now();
                }
            }

            for (cid, ctype, seg) in to_flush {
                self.send_segment(&cid, &ctype, &seg);
            }
        } else if session_update == "tool_call"
            || session_update == "tool_call_update"
            || session_update == "agent_thought_chunk"
        {
            // 当 Agent 转向工具调用或思考过程时：
            // 若当前段落存在已缓冲的正式文本，立即将其作为独立段落发出；
            // 严格忽略思考过程和工具调用本身，不向群里发送任何思考或工具状态。
            let mut to_flush = Vec::new();
            {
                let mut chats = self.active_chats.lock().unwrap();
                for (chat_id, session) in chats.iter_mut() {
                    if session.is_finished {
                        continue;
                    }
                    if let Some(ref target) = target_chat_id {
                        if chat_id != target {
                            continue;
                        }
                    }
                    let segment = session.current_chunk_buffer.trim().to_string();
                    if !segment.is_empty() {
                        if !session.accumulated_content.is_empty() {
                            session.accumulated_content.push_str("\n\n");
                        }
                        session.accumulated_content.push_str(&segment);
                        session.current_chunk_buffer.clear();
                        session.current_message_id = None;
                        to_flush.push((chat_id.clone(), session.chat_type.clone(), segment));
                    }
                }
            }

            for (cid, ctype, seg) in to_flush {
                self.send_segment(&cid, &ctype, &seg);
            }
        }
    }

    /// 在任务执行完毕后，冲刷剩余文本段落，并落盘审计日志
    fn flush_chat_finish(&self, target_chat_id: &str) {
        if let Some((chat_type, segment)) = self.flush_chat_buffer(target_chat_id) {
            self.send_segment(target_chat_id, &chat_type, &segment);
        }

        let (c_type, total_content) = {
            let mut chats = self.active_chats.lock().unwrap();
            if let Some(session) = chats.get_mut(target_chat_id) {
                if session.is_finished {
                    return;
                }
                session.is_finished = true;
                (session.chat_type.clone(), session.accumulated_content.clone())
            } else {
                return;
            }
        };

        // 审计落盘：回答完成
        let cur_m = self.current_model.lock().unwrap().clone();
        self.audit_logger.record(&AuditRecord {
            timestamp: current_timestamp_str(),
            date: current_date_str(),
            direction: "out".to_string(),
            event_type: "agent_reply".to_string(),
            chat_id: target_chat_id.to_string(),
            chat_type: c_type,
            sender_id: "Hermes Agent".to_string(),
            model: if cur_m.is_empty() { None } else { Some(cur_m) },
            content: total_content,
            meta: json!({}),
        });
    }

    /// 冲刷所有活跃会话的剩余文本
    fn flush_all_active_chats_finish(&self) {
        let chat_ids: Vec<String> = {
            let chats = self.active_chats.lock().unwrap();
            chats.keys().cloned().collect()
        };
        for cid in chat_ids {
            self.flush_chat_finish(&cid);
        }
    }

    /// 处理权限申请
    fn handle_permission_request(&self, req_id: serde_json::Value, params: &serde_json::Value) {
        let tool_name = params
            .get("toolCall")
            .and_then(|t| t.get("name"))
            .and_then(|n| n.as_str())
            .unwrap_or("unknown_tool");
        let description = params
            .get("description")
            .and_then(|d| d.as_str())
            .unwrap_or("请求调用系统工具");

        let uuid_str = format!("perm_{}", self.next_rpc_id.fetch_add(1, Ordering::SeqCst));

        // 优先根据 sessionId 定位目标 chat_id 发送权限确认卡片，兜底使用当前首个活跃 chat
        let sid_opt = params.get("sessionId").and_then(|s| s.as_str());
        let target_chat_id = sid_opt
            .and_then(|s| self.session_to_chat.lock().unwrap().get(s).cloned())
            .or_else(|| {
                let chats = self.active_chats.lock().unwrap();
                chats.keys().next().cloned()
            });

        let target_chat_id = match target_chat_id {
            Some(id) => id,
            None => return,
        };

        // 在发送权限卡片前，先冲刷前面已生成的说明文本段落
        if let Some((chat_type, segment)) = self.flush_chat_buffer(&target_chat_id) {
            self.send_segment(&target_chat_id, &chat_type, &segment);
        }

        // 解析 ACP 附带的权限选项列表，提取第一个允许类选项 ID
        let mut allow_option_id = None;
        if let Some(opts) = params.get("options").and_then(|o| o.as_array()) {
            for opt in opts {
                let kind = opt.get("kind").and_then(|k| k.as_str()).unwrap_or("");
                let oid = opt.get("optionId").and_then(|o| o.as_str());
                if (kind == "allow_once" || kind == "allow_always") && oid.is_some() {
                    allow_option_id = oid.map(|s| s.to_string());
                    break;
                }
            }
        }

        let perm_card = build_permission_request_card(&uuid_str, tool_name, description);
        let msg_id = match self.client.send_card_message("chat_id", &target_chat_id, &perm_card) {
            Ok(id) => {
                self.add_log("out", "Hermes", "p2p", &format!("已发送权限确认卡片: {}", tool_name));
                Some(id)
            }
            Err(e) => {
                eprintln!("[Hermes] 发送权限卡片失败: {}", e);
                let fallback_text = format!(
                    "⚠️ [Hermes] Agent 申请执行工具 `{}`，但交互卡片推送失败: {}\n如需继续，请检查飞书应用权限或配置。",
                    tool_name, e
                );
                let _ = self.client.send_text_message("chat_id", &target_chat_id, &fallback_text);
                self.add_log("out", "Hermes", "p2p", &format!("发送权限卡片失败: {}", tool_name));
                None
            }
        };

        self.pending_permissions.lock().unwrap().insert(
            uuid_str,
            PendingPermission {
                acp_request_id: req_id,
                tool_name: tool_name.to_string(),
                chat_id: target_chat_id,
                card_message_id: msg_id,
                allow_option_id,
            },
        );
    }

    fn handle_command_help(&self, chat_id: &str, chat_type: &str) {
        let reply = "🤖 **Hermes 指令帮助**\n\n\
                     支持的快捷指令如下：\n\
                     - `/help` : 查看指令帮助说明\n\
                     - `/stop` : 强制停止当前正在回答的任务\n\
                     - `/new` : 重置当前会话，开启全新的上下文对话\n\
                     - `/models` : 查看当前生效模型及支持切换的模型列表\n\
                     - `/model <模型名称>` (或 `/models <名称>`) : 切换指定模型并自动开启新会话\n\n\
                     💡 **使用提示:** 在群聊中可直接 `@机器人 /help` 或在私聊中直接发送。";
        let _ = self.client.send_text_message("chat_id", chat_id, reply);
        self.add_log("out", "Hermes", chat_type, "已返回指令帮助指南");
    }

    fn handle_command_stop(&self, chat_id: &str, chat_type: &str, has_follow_up: bool) {
        let sid_opt = self.chat_to_session.lock().unwrap().get(chat_id).cloned();

        let mut was_running = false;

        {
            let mut chats = self.active_chats.lock().unwrap();
            if let Some(session) = chats.get_mut(chat_id) {
                if !session.is_finished {
                    was_running = true;
                    session.is_finished = true;
                }
            }
        }

        if was_running {
            // 向 ACP 发送 session/cancel
            if let Some(ref sid) = sid_opt {
                let cancel_notify = json!({
                    "jsonrpc": "2.0",
                    "method": "session/cancel",
                    "params": {
                        "sessionId": sid
                    }
                });
                let _ = self.send_to_acp(&cancel_notify);
            }

            // 冲刷中止前已产生的部分文本段落
            if let Some((c_type, segment)) = self.flush_chat_buffer(chat_id) {
                self.send_segment(chat_id, &c_type, &segment);
            }

            if has_follow_up {
                let _ = self.client.send_text_message("chat_id", chat_id, "🛑 [Hermes] 任务已手动中止，正在执行新任务...");
                self.add_log("out", "Hermes", chat_type, "任务已手动强制停止并流转新任务");
            } else {
                let _ = self.client.send_text_message("chat_id", chat_id, "🛑 [Hermes] 任务已手动中止。");
                self.add_log("out", "Hermes", chat_type, "任务已手动强制停止");
            }
        } else if !has_follow_up {
            let _ = self.client.send_text_message("chat_id", chat_id, "ℹ️ [Hermes] 当前没有正在执行的任务。");
            self.add_log("out", "Hermes", chat_type, "当前无正在执行任务，忽略 /stop");
        }
    }

    fn handle_command_new(&self, chat_id: &str, chat_type: &str, initial_prompt: Option<String>) {
        // 重置该会话的群聊上下文记录，使新会话的首轮对话重新注入群聊信息
        self.known_context_chats.lock().unwrap().remove(chat_id);

        let req_id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
        self.pending_session_requests.lock().unwrap().insert(
            req_id,
            PendingSessionRequest {
                chat_id: chat_id.to_string(),
                chat_type: chat_type.to_string(),
                initial_prompt: initial_prompt.clone(),
            },
        );

        // 清理当前会话进行中的卡片状态
        self.active_chats.lock().unwrap().remove(chat_id);

        let _ = self.send_to_acp(&json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "session/new",
            "params": {
                "cwd": self.project_path,
                "mcpServers": []
            }
        }));

        if initial_prompt.is_some() {
            let reply = "🎉 **Hermes 新会话启动中**\n已请求建立全新上下文，正在为你执行新任务...";
            let _ = self.client.send_text_message("chat_id", chat_id, reply);
            self.add_log("out", "Hermes", chat_type, "已请求开启全新会话并执行新任务");
        } else {
            let reply = "🎉 **Hermes 新会话启动中**\n已请求重置当前会话，正在为你建立全新上下文...";
            let _ = self.client.send_text_message("chat_id", chat_id, reply);
            self.add_log("out", "Hermes", chat_type, "已请求开启全新会话");
        }
    }

    fn handle_command_model_list(&self, chat_id: &str, chat_type: &str) {
        let opts = self.model_options.lock().unwrap().clone();
        let cur = self.current_model.lock().unwrap().clone();

        let mut reply = String::new();
        reply.push_str("🤖 **Hermes 模型列表**\n\n");
        if !cur.is_empty() {
            reply.push_str(&format!("**当前生效模型:** `{}`\n\n", cur));
        }

        if opts.is_empty() {
            reply.push_str("当前正在连接 Agent，暂未获取到动态模型列表。常用支持模型:\n");
            reply.push_str("- `M3.1-Flash · thinking` (默认)\n");
            reply.push_str("- `M3.1-Flash`\n");
            reply.push_str("- `M3 · thinking`\n");
            reply.push_str("- `gemini-3.8-flash-tiered`\n");
            reply.push_str("- `claude-sonnet-4-6`\n");
        } else {
            reply.push_str("**支持切换的模型列表:**\n");
            for (idx, opt) in opts.iter().enumerate() {
                let name = opt.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let val = opt.get("value").and_then(|v| v.as_str()).unwrap_or("");
                let is_cur = if !cur.is_empty() && (val == cur || name == cur) {
                    " *(当前)*"
                } else {
                    ""
                };
                reply.push_str(&format!("{}. `{}`{}\n", idx + 1, name, is_cur));
            }
        }

        reply.push_str("\n💡 **切换方式:** 发送 `/model <模型名称>` (或 `/models <名称>`) 即可切换并自动启动新对话。");
        let _ = self.client.send_text_message("chat_id", chat_id, &reply);
        self.add_log("out", "Hermes", chat_type, "已返回支持的模型列表");
    }

    fn handle_command_switch_model(&self, chat_id: &str, chat_type: &str, target: &str) {
        let opts = self.model_options.lock().unwrap().clone();
        let matched = match_model_option(target, &opts);
        match matched {
            Some(matched_val) => {
                let display_name = opts
                    .iter()
                    .find(|o| o.get("value").and_then(|v| v.as_str()) == Some(&matched_val))
                    .and_then(|o| o.get("name").and_then(|v| v.as_str()))
                    .unwrap_or(&matched_val)
                    .to_string();

                *self.current_model.lock().unwrap() = matched_val.clone();

                let req_id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
                self.pending_session_requests.lock().unwrap().insert(
                    req_id,
                    PendingSessionRequest {
                        chat_id: chat_id.to_string(),
                        chat_type: chat_type.to_string(),
                        initial_prompt: None,
                    },
                );
                self.pending_model_configs.lock().unwrap().insert(chat_id.to_string(), matched_val);

                // 清理旧状态
                self.known_context_chats.lock().unwrap().remove(chat_id);
                self.active_chats.lock().unwrap().remove(chat_id);

                let _ = self.send_to_acp(&json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": "session/new",
                    "params": {
                        "cwd": self.project_path,
                        "mcpServers": []
                    }
                }));

                let reply = format!(
                    "✅ **Hermes 模型已切换**\n已将模型切换为: `{}`\n正在自动为您启动全新会话...",
                    display_name
                );
                let _ = self.client.send_text_message("chat_id", chat_id, &reply);
                self.add_log("out", "Hermes", chat_type, &format!("已切换模型至: {}", display_name));
            }
            None => {
                let reply = format!(
                    "⚠️ 未找到匹配的模型: `{}`\n💡 请发送 `/models` 查看支持的模型名称列表。",
                    target
                );
                let _ = self.client.send_text_message("chat_id", chat_id, &reply);
                self.add_log("out", "Hermes", chat_type, &format!("未匹配到模型: {}", target));
            }
        }
    }
}

// ─── LarkEventHandler 实现 ──────────────────────────────────────────────────

impl LarkEventHandler for HermesBridge {
    fn on_connected(&self) {
        println!("[Hermes] 飞书 WebSocket 长连接已就绪");
        if let Ok(mut s) = self.status.lock() {
            s.state = "connected".to_string();
            s.error_message = None;
            s.connected_since = Some(chrono_like_now());
            self.broadcast_status(&s);
        }
    }

    fn on_disconnected(&self, reason: &str) {
        eprintln!("[Hermes] 飞书长连接中断: {}", reason);
        if let Ok(mut s) = self.status.lock() {
            if s.state != "stopped" && s.state != "error" {
                s.state = "connecting".to_string();
                s.error_message = Some(reason.to_string());
                self.broadcast_status(&s);
            }
        }
    }

    fn on_error(&self, reason: &str) {
        eprintln!("[Hermes] 飞书长连接发生致命错误: {}", reason);
        if let Ok(mut s) = self.status.lock() {
            if s.state != "stopped" {
                s.state = "error".to_string();
                s.error_message = Some(reason.to_string());
                self.broadcast_status(&s);
            }
        }
    }

    fn on_text_message(
        &self,
        chat_id: String,
        chat_type: String,
        message_id: String,
        sender_open_id: String,
        text: String,
        parent_id: Option<String>,
    ) {
        let mut text = text;
        let mut maybe_cmd = parse_hermes_command(&text);

        // 1. 获取发送者姓名（用于日志展示与 Prompt 增强）
        let sender_name = self.client.get_user_name(&sender_open_id);
        let display_sender = sender_name.as_deref().unwrap_or(&sender_open_id);

        // 2. /stop 指令优先响应，绕过在途互斥拦截以强制中止当前任务
        if let Some(HermesCommand::Stop(ref follow_up_prompt)) = maybe_cmd {
            if !message_id.is_empty() {
                let client = self.client.clone();
                let mid = message_id.clone();
                thread::spawn(move || {
                    let _ = client.add_reaction(&mid, "OK");
                });
            }
            self.add_log("in", display_sender, &chat_type, &text);
            let has_follow_up = follow_up_prompt.is_some();
            self.handle_command_stop(&chat_id, &chat_type, has_follow_up);

            if let Some(new_text) = follow_up_prompt {
                // 中止旧任务后，将连带的新消息转入正常 Prompt 流程继续处理
                text = new_text.clone();
                maybe_cmd = None;
            } else {
                return;
            }
        }

        // 3. 会话在途互斥保护：若当前会话上一条任务还在执行中，忽略并发重发消息，避免并发冲突与双重回复
        {
            let chats = self.active_chats.lock().unwrap();
            if let Some(existing) = chats.get(&chat_id) {
                if !existing.is_finished {
                    println!("[Hermes] 会话 {} 正在执行上一条任务，忽略并发输入: {}", chat_id, text);
                    return;
                }
            }
        }

        // 4. 开始处理消息：第一时间对用户消息添加表情回复 (Reaction)
        if !message_id.is_empty() {
            let client = self.client.clone();
            let mid = message_id.clone();
            thread::spawn(move || {
                let _ = client.add_reaction(&mid, "OK");
            });
        }

        self.add_log("in", display_sender, &chat_type, &text);

        // 5. 其他指令判断：/help / /new / /models / /model <name>
        if let Some(cmd) = maybe_cmd {
            let cur_m = self.current_model.lock().unwrap().clone();
            self.audit_logger.record(&AuditRecord {
                timestamp: current_timestamp_str(),
                date: current_date_str(),
                direction: "in".to_string(),
                event_type: "command".to_string(),
                chat_id: chat_id.clone(),
                chat_type: chat_type.clone(),
                sender_id: sender_open_id.clone(),
                model: if cur_m.is_empty() { None } else { Some(cur_m) },
                content: text.clone(),
                meta: json!({ "message_id": message_id }),
            });

            match cmd {
                HermesCommand::Help => {
                    self.handle_command_help(&chat_id, &chat_type);
                    return;
                }
                HermesCommand::NewSession(initial_prompt) => {
                    let formatted_initial = initial_prompt.map(|prompt_str| {
                        let prompt_ctx = HermesPromptContext {
                            sender_name: sender_name.as_deref(),
                            sender_id: &sender_open_id,
                            chat_type: &chat_type,
                            chat_id: &chat_id,
                            chat_name: None,
                            include_chat_context: chat_type == "group",
                            quoted_info: None,
                        };
                        format_hermes_prompt(&prompt_ctx, &prompt_str)
                    });
                    self.handle_command_new(&chat_id, &chat_type, formatted_initial);
                    return;
                }
                HermesCommand::ListModels => {
                    self.handle_command_model_list(&chat_id, &chat_type);
                    return;
                }
                HermesCommand::SwitchModel(target) => {
                    self.handle_command_switch_model(&chat_id, &chat_type, &target);
                    return;
                }
                HermesCommand::Stop(_) => unreachable!(),
            }
        }

        // 6. 注册为当前活跃会话（无占位卡片，待收到 Agent 正式文本段落时直接发送）
        {
            let mut chats = self.active_chats.lock().unwrap();
            chats.insert(
                chat_id.clone(),
                ActiveChatSession {
                    current_chunk_buffer: String::new(),
                    accumulated_content: String::new(),
                    last_updated: Instant::now(),
                    is_finished: false,
                    chat_type: chat_type.clone(),
                    current_message_id: None,
                },
            );
        }

        // 7. 增强 Prompt 上下文：群聊感知与引用回复消息获取
        // 群聊信息仅在会话的首轮对话注入，后续轮次无需重复携带
        let include_chat_context = if chat_type == "group" {
            let mut known = self.known_context_chats.lock().unwrap();
            known.insert(chat_id.clone())
        } else {
            false
        };

        let chat_name = if chat_type == "group" && include_chat_context {
            self.client.get_chat_name(&chat_id)
        } else {
            None
        };

        let quoted_info = if let Some(ref pid) = parent_id {
            match self.client.get_quoted_message_info(pid) {
                Ok(info) => Some(info),
                Err(e) => {
                    eprintln!("[Hermes] 获取被引用消息 {} 失败: {}", pid, e);
                    None
                }
            }
        } else {
            None
        };

        let prompt_ctx = HermesPromptContext {
            sender_name: sender_name.as_deref(),
            sender_id: &sender_open_id,
            chat_type: &chat_type,
            chat_id: &chat_id,
            chat_name: chat_name.as_deref(),
            include_chat_context,
            quoted_info: quoted_info.as_ref(),
        };

        let full_prompt = format_hermes_prompt(&prompt_ctx, &text);

        // 审计落盘：忠实留存实际喂给 Agent 的完整 Prompt（含发信人、群聊环境与引用内容）
        let cur_m = self.current_model.lock().unwrap().clone();
        self.audit_logger.record(&AuditRecord {
            timestamp: current_timestamp_str(),
            date: current_date_str(),
            direction: "in".to_string(),
            event_type: "user_message".to_string(),
            chat_id: chat_id.clone(),
            chat_type: chat_type.clone(),
            sender_id: sender_open_id.clone(),
            model: if cur_m.is_empty() { None } else { Some(cur_m) },
            content: full_prompt.clone(),
            meta: json!({ "message_id": message_id }),
        });

        // 8. 检查当前 chat_id 是否已有绑定的独立 Session
        let session_id_opt = {
            let mut chat_to_sess = self.chat_to_session.lock().unwrap();
            if let Some(sid) = chat_to_sess.get(&chat_id).cloned() {
                Some(sid)
            } else {
                // 首次接入：尝试认领启动时的初始预热 session（仅首个接入的会话可认领一次，认领后消耗为 None）
                if let Some(prewarmed_sid) = self.current_acp_session_id.lock().unwrap().take() {
                    chat_to_sess.insert(chat_id.clone(), prewarmed_sid.clone());
                    self.session_to_chat.lock().unwrap().insert(prewarmed_sid.clone(), chat_id.clone());
                    println!("[Hermes] 会话 {} 认领了初始独立 ACP Session: {}", chat_id, prewarmed_sid);
                    Some(prewarmed_sid)
                } else {
                    None
                }
            }
        };

        match session_id_opt {
            Some(session_id_str) => {
                let prompt_req_id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
                self.pending_prompt_to_chat.lock().unwrap().insert(prompt_req_id, chat_id.clone());
                let prompt_req = json!({
                    "jsonrpc": "2.0",
                    "id": prompt_req_id,
                    "method": "session/prompt",
                    "params": {
                        "sessionId": session_id_str,
                        "prompt": [
                            {
                                "type": "text",
                                "text": full_prompt
                            }
                        ]
                    }
                });

                if let Err(e) = self.send_to_acp(&prompt_req) {
                    eprintln!("[Hermes] 向 ACP 发送 prompt 失败: {}", e);
                    self.add_log("out", "Hermes", &chat_type, &format!("向 ACP 发送 prompt 失败: {}", e));
                    let _ = self.client.send_text_message(
                        "chat_id",
                        &chat_id,
                        &format!("❌ [Hermes] 发送指令至 Agent 失败: {}", e),
                    );
                    let mut chats = self.active_chats.lock().unwrap();
                    if let Some(s) = chats.get_mut(&chat_id) {
                        s.is_finished = true;
                    }
                }
            }
            None => {
                // 首次接入且无可用预热 session：为该会话自动创建专属独立的 ACP Session，待创建成功后发送 prompt
                let new_session_req_id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
                self.pending_session_requests.lock().unwrap().insert(
                    new_session_req_id,
                    PendingSessionRequest {
                        chat_id: chat_id.clone(),
                        chat_type: chat_type.clone(),
                        initial_prompt: Some(full_prompt),
                    },
                );

                let cur_m = self.current_model.lock().unwrap().clone();
                if !cur_m.is_empty() {
                    self.pending_model_configs.lock().unwrap().insert(chat_id.clone(), cur_m);
                }

                println!(
                    "[Hermes] 会话 {} 首次接入，自动为其创建独立 ACP Session (req_id: {})",
                    chat_id, new_session_req_id
                );
                let _ = self.send_to_acp(&json!({
                    "jsonrpc": "2.0",
                    "id": new_session_req_id,
                    "method": "session/new",
                    "params": {
                        "cwd": self.project_path,
                        "mcpServers": []
                    }
                }));
            }
        }
    }

    fn on_card_action(&self, operator_open_id: String, action_value: serde_json::Value) {
        let action = action_value
            .get("action")
            .and_then(|a| a.as_str())
            .unwrap_or_default();
        let req_id = action_value
            .get("req_id")
            .and_then(|r| r.as_str())
            .unwrap_or_default();

        let pending_opt = self.pending_permissions.lock().unwrap().remove(req_id);
        if let Some(pending) = pending_opt {
            let approved = action == "approve";
            let decision_str = if approved { "approved" } else { "rejected" };

            // 1. 回复 ACP 权限结果（严格按照 ACP 规范的 outcome 对象结构）
            let outcome = if approved {
                let option_id = pending
                    .allow_option_id
                    .as_deref()
                    .unwrap_or("allow_once");
                json!({
                    "outcome": "selected",
                    "optionId": option_id
                })
            } else {
                json!({
                    "outcome": "cancelled"
                })
            };

            let rpc_resp = json!({
                "jsonrpc": "2.0",
                "id": pending.acp_request_id,
                "result": {
                    "outcome": outcome
                }
            });
            let _ = self.send_to_acp(&rpc_resp);

            // 2. 更新卡片为已处理状态
            if let Some(msg_id) = pending.card_message_id {
                let resolved_card = build_permission_resolved_card(
                    &pending.tool_name,
                    action,
                    &operator_open_id,
                );
                let _ = self.client.update_card_message(&msg_id, &resolved_card);
            }

            self.add_log(
                "in",
                &operator_open_id,
                "p2p",
                &format!("权限确认结果: {} -> {}", pending.tool_name, decision_str),
            );
        }
    }
}

// ─── 辅助函数 ─────────────────────────────────────────────────────────────

#[allow(dead_code)]
fn resolve_acp_executable() -> Result<String, String> {
    // 1. 尝试环境变量中的 mcode
    if let Ok(path) = which::which("mcode") {
        return Ok(path.to_string_lossy().to_string());
    }
    // 2. 检查常见安装路径
    let home_opt = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(std::path::PathBuf::from);

    if let Some(home) = home_opt {
        let standard_path = home.join(".minimax").join("bin").join("mcode.exe");
        if standard_path.exists() {
            return Ok(standard_path.to_string_lossy().to_string());
        }
        let standard_sh = home.join(".minimax").join("bin").join("mcode");
        if standard_sh.exists() {
            return Ok(standard_sh.to_string_lossy().to_string());
        }
    }
    // 3. 回退为直接运行 "mcode"（依靠系统 PATH）
    Ok("mcode".to_string())
}

#[cfg(test)]
fn extract_content_chunk(params: &serde_json::Value) -> String {
    let mut chunk = String::new();
    if let Some(update) = params.get("update") {
        let session_update = update
            .get("sessionUpdate")
            .and_then(|v| v.as_str())
            .unwrap_or("");

        // 核心过滤：只提取正式回复消息 (agent_message_chunk)，严禁提取思考过程 (agent_thought_chunk)
        // 与工具调用 (tool_call / tool_call_update) 发送给飞书用户。
        if session_update == "agent_message_chunk" {
            if let Some(text) = update.pointer("/content/text").and_then(|t| t.as_str()) {
                chunk.push_str(text);
            }
        } else if session_update.is_empty() {
            // 兜底无 sessionUpdate 标识的情况：严格排除包含 thought 或 tool 的内容
            if update.get("thought").is_none() && update.get("toolCall").is_none() {
                if let Some(content) = update.get("content") {
                    if let Some(text) = content.get("text").and_then(|t| t.as_str()) {
                        chunk.push_str(text);
                    }
                }
            }
        }
    }
    chunk
}

fn chrono_like_now() -> String {
    use std::time::SystemTime;
    let dur = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default();
    let secs = dur.as_secs();
    let hour = (secs / 3600 + 8) % 24; // UTC+8
    let min = (secs / 60) % 60;
    let sec = secs % 60;
    format!("{:02}:{:02}:{:02}", hour, min, sec)
}

fn truncate_str(s: &str, max_len: usize) -> String {
    if s.chars().count() <= max_len {
        s.to_string()
    } else {
        format!("{}...", s.chars().take(max_len).collect::<String>())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_hermes_command() {
        assert_eq!(parse_hermes_command("/help"), Some(HermesCommand::Help));
        assert_eq!(parse_hermes_command("@help"), Some(HermesCommand::Help));
        assert_eq!(parse_hermes_command("help"), Some(HermesCommand::Help));

        assert_eq!(parse_hermes_command("/stop"), Some(HermesCommand::Stop(None)));
        assert_eq!(parse_hermes_command("@stop"), Some(HermesCommand::Stop(None)));
        assert_eq!(parse_hermes_command("stop"), Some(HermesCommand::Stop(None)));
        assert_eq!(
            parse_hermes_command("/stop 别写了，改成用 Python 实现"),
            Some(HermesCommand::Stop(Some("别写了，改成用 Python 实现".to_string())))
        );
        assert_eq!(
            parse_hermes_command("stop: 先停一下"),
            Some(HermesCommand::Stop(Some("先停一下".to_string())))
        );

        assert_eq!(parse_hermes_command("/new"), Some(HermesCommand::NewSession(None)));
        assert_eq!(parse_hermes_command("@new"), Some(HermesCommand::NewSession(None)));
        assert_eq!(parse_hermes_command("new"), Some(HermesCommand::NewSession(None)));
        assert_eq!(
            parse_hermes_command("/new 请帮我分析下这个项目"),
            Some(HermesCommand::NewSession(Some("请帮我分析下这个项目".to_string())))
        );
        assert_eq!(
            parse_hermes_command("new: 重置上下文并写个测试"),
            Some(HermesCommand::NewSession(Some("重置上下文并写个测试".to_string())))
        );

        // 避免误伤以 new / stop 开头的普通单词
        assert_eq!(parse_hermes_command("news"), None);
        assert_eq!(parse_hermes_command("newline"), None);
        assert_eq!(parse_hermes_command("stopping"), None);

        assert_eq!(parse_hermes_command("/models"), Some(HermesCommand::ListModels));
        assert_eq!(parse_hermes_command("@models"), Some(HermesCommand::ListModels));
        assert_eq!(parse_hermes_command("models"), Some(HermesCommand::ListModels));
        assert_eq!(parse_hermes_command("/model"), Some(HermesCommand::ListModels));
        assert_eq!(parse_hermes_command("@model-list"), Some(HermesCommand::ListModels));

        assert_eq!(
            parse_hermes_command("/models M3.1-Flash"),
            Some(HermesCommand::SwitchModel("M3.1-Flash".to_string()))
        );
        assert_eq!(
            parse_hermes_command("/model claude-sonnet-4-6"),
            Some(HermesCommand::SwitchModel("claude-sonnet-4-6".to_string()))
        );
        assert_eq!(
            parse_hermes_command("@model gemini-3.8-flash-tiered"),
            Some(HermesCommand::SwitchModel("gemini-3.8-flash-tiered".to_string()))
        );

        assert_eq!(parse_hermes_command("你好，请帮我写个脚本"), None);
        assert_eq!(parse_hermes_command(""), None);
    }

    #[test]
    fn test_extract_content_chunk_filters_thought_and_tools() {
        // 1. 正式回答内容应当被提取
        let msg_update = json!({
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": {
                    "type": "text",
                    "text": "你好！这是回答正文"
                }
            }
        });
        assert_eq!(extract_content_chunk(&msg_update), "你好！这是回答正文");

        // 2. 思考过程 (thought) 必须被完全过滤
        let thought_update1 = json!({
            "update": {
                "sessionUpdate": "agent_thought_chunk",
                "content": {
                    "type": "text",
                    "text": "正在深入思考中..."
                }
            }
        });
        assert_eq!(extract_content_chunk(&thought_update1), "");

        let thought_update2 = json!({
            "update": {
                "sessionUpdate": "agent_thought_chunk",
                "thought": {
                    "text": "思考链细节"
                }
            }
        });
        assert_eq!(extract_content_chunk(&thought_update2), "");

        // 3. 工具调用 (tool_call) 必须被完全过滤
        let tool_update = json!({
            "update": {
                "sessionUpdate": "tool_call",
                "toolCall": {
                    "name": "bash",
                    "content": "ls -la"
                }
            }
        });
        assert_eq!(extract_content_chunk(&tool_update), "");
    }

    #[test]
    fn test_format_hermes_prompt() {
        // 1. 私聊场景（有姓名）
        let prompt_p2p = format_hermes_prompt(
            &HermesPromptContext {
                sender_name: Some("张三"),
                sender_id: "ou_123",
                chat_type: "p2p",
                chat_id: "oc_chat1",
                chat_name: None,
                include_chat_context: false,
                quoted_info: None,
            },
            "请帮我写个脚本",
        );
        assert_eq!(prompt_p2p, "张三说：\n请帮我写个脚本");

        // 2. 群聊场景首轮（有群名、有姓名）：必须注入群聊信息
        let prompt_group_first = format_hermes_prompt(
            &HermesPromptContext {
                sender_name: Some("李四"),
                sender_id: "ou_456",
                chat_type: "group",
                chat_id: "oc_group1",
                chat_name: Some("前端研发群"),
                include_chat_context: true,
                quoted_info: None,
            },
            "项目打包失败了",
        );
        assert_eq!(
            prompt_group_first,
            "[当前处于群聊「前端研发群」(群ID: oc_group1)，仅作会话背景参考，请直接回答当前发言，无需也不要主动拉取群历史记录]\n李四说：\n项目打包失败了"
        );

        // 3. 群聊场景后续轮次（include_chat_context 为 false）：不再重复注入群聊信息
        let prompt_group_subsequent = format_hermes_prompt(
            &HermesPromptContext {
                sender_name: Some("李四"),
                sender_id: "ou_456",
                chat_type: "group",
                chat_id: "oc_group1",
                chat_name: Some("前端研发群"),
                include_chat_context: false,
                quoted_info: None,
            },
            "另外再查下 release notes",
        );
        assert_eq!(prompt_group_subsequent, "李四说：\n另外再查下 release notes");

        // 4. 群聊场景（无群名、无姓名兜底为 ID）
        let prompt_group_fallback = format_hermes_prompt(
            &HermesPromptContext {
                sender_name: None,
                sender_id: "ou_unknown",
                chat_type: "group",
                chat_id: "oc_group2",
                chat_name: None,
                include_chat_context: true,
                quoted_info: None,
            },
            "有人在吗",
        );
        assert_eq!(
            prompt_group_fallback,
            "[当前处于群聊(群ID: oc_group2)，仅作会话背景参考，请直接回答当前发言，无需也不要主动拉取群历史记录]\nou_unknown说：\n有人在吗"
        );

        // 5. 群聊场景后续轮次（带单行引用回复）：不重复注入群信息，但保留引用信息
        let quoted_single = QuotedMessageInfo {
            sender_id: "ou_author".to_string(),
            sender_name: Some("王五".to_string()),
            msg_type: "text".to_string(),
            text: "我刚才提交了 PR #42".to_string(),
        };
        let prompt_reply = format_hermes_prompt(
            &HermesPromptContext {
                sender_name: Some("赵六"),
                sender_id: "ou_reviewer",
                chat_type: "group",
                chat_id: "oc_group3",
                chat_name: Some("核心仓库群"),
                include_chat_context: false,
                quoted_info: Some(&quoted_single),
            },
            "收到，我马上 review",
        );
        assert_eq!(
            prompt_reply,
            "[引用回复: 王五说: \"我刚才提交了 PR #42\"]\n赵六说：\n收到，我马上 review"
        );

        // 6. 群聊首轮（带多行引用回复）
        let quoted_multiline = QuotedMessageInfo {
            sender_id: "ou_author".to_string(),
            sender_name: Some("王五".to_string()),
            msg_type: "text".to_string(),
            text: "第一行报错\n第二行堆栈".to_string(),
        };
        let prompt_reply_multiline = format_hermes_prompt(
            &HermesPromptContext {
                sender_name: Some("赵六"),
                sender_id: "ou_reviewer",
                chat_type: "group",
                chat_id: "oc_group3",
                chat_name: Some("核心仓库群"),
                include_chat_context: true,
                quoted_info: Some(&quoted_multiline),
            },
            "这个看下网络配置",
        );
        assert!(prompt_reply_multiline.contains("[当前处于群聊「核心仓库群」(群ID: oc_group3)"));
        assert!(prompt_reply_multiline.contains("[引用回复: 王五说:\n\"\"\"\n第一行报错\n第二行堆栈\n\"\"\"]"));
        assert!(prompt_reply_multiline.contains("赵六说：\n这个看下网络配置"));
    }
}
