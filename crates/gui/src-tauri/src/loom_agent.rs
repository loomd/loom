use crate::acp_driver::{
    extract_acp_launch_hints, resolve_acp_args, AcpMcpServerSpec, AcpPermissionReply,
    AcpPermissionRequest, AcpSessionHandle, AcpStreamEvent,
};
use crate::agent_monitor::{self, AgentMonitor, AgentState};
use crate::pty::{
    close_pty_session_by_id, is_pty_session_running, read_pty_clean_tail, spawn_pty_session,
    write_pty_bytes, PtyState,
};
use loom_core::orchestrator::{
    build_leader_brief, list_leader_candidates, list_registered_agents_summary, LeaderCandidate,
    OrchestratorError,
};
use loom_core::storage::{self as cstore, LoomAgentConfig};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

static NEXT_UID: AtomicU64 = AtomicU64::new(1);

fn next_uid(prefix: &str) -> String {
    let seq = NEXT_UID.fetch_add(1, Ordering::Relaxed);
    format!("{}_{}_{}", prefix, now_ms(), seq)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LoomAgentToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoomAgentUiMessage {
    pub id: String,
    pub role: String, // "user" | "assistant" | "tool" | "error"
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<LoomAgentToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoomAgentWorkerView {
    pub worker_id: String,
    pub project_id: String,
    pub template_name: String,
    pub cli_name: String,
    pub driver: String, // "acp" | "pty"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pty_session_id: Option<String>,
    pub status: String, // "running" | "waiting" | "completed" | "error"
    pub read_only: bool,
    pub output_preview: String,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoomAgentPermissionOptionView {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoomAgentPendingPermission {
    pub request_id: String,
    pub tool_name: String,
    pub title: String,
    pub description: String,
    pub options: Vec<LoomAgentPermissionOptionView>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoomAgentStateSnapshot {
    pub project_id: String,
    pub running: bool,
    #[serde(default)]
    pub thinking: bool,
    pub messages: Vec<LoomAgentUiMessage>,
    pub workers: Vec<LoomAgentWorkerView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_permission: Option<LoomAgentPendingPermission>,
}

#[derive(Debug, Clone, Serialize)]
pub struct WorkerSpawnedEvent {
    pub project_id: String,
    pub session_id: String,
    pub title: String,
    pub cwd: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub is_opencode: bool,
}

struct WorkerRuntime {
    view: LoomAgentWorkerView,
    cwd: PathBuf,
    agent_type: Option<String>,
    acp: Option<Arc<AcpSessionHandle>>,
    cancel_flag: Arc<AtomicBool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct WorkerCompletionEvent {
    worker_id: String,
    template_name: String,
    driver: String,
    status: String,
    output: String,
}

struct PendingPermissionWaiter {
    view: LoomAgentPendingPermission,
    tx: mpsc::Sender<AcpPermissionReply>,
}

#[derive(Default)]
struct ProjectOrchestratorSession {
    running: bool,
    thinking: bool,
    cancel_flag: Arc<AtomicBool>,
    ui_messages: Vec<LoomAgentUiMessage>,
    workers: HashMap<String, Arc<Mutex<WorkerRuntime>>>,
    leader_acp: Option<Arc<AcpSessionHandle>>,
    active_leader_ref: String,
    session_brief_sent: bool,
    pending_permission: Option<PendingPermissionWaiter>,
    auto_approved_tools: HashSet<String>,
    pending_worker_events: Vec<WorkerCompletionEvent>,
    auto_wakeup_epoch: u64,
}

static PROJECT_SESSIONS: OnceLock<Mutex<HashMap<String, Arc<Mutex<ProjectOrchestratorSession>>>>> =
    OnceLock::new();

fn project_session(project_id: &str) -> Arc<Mutex<ProjectOrchestratorSession>> {
    let map_lock = PROJECT_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut map = map_lock.lock().unwrap();
    map.entry(project_id.to_string())
        .or_insert_with(|| Arc::new(Mutex::new(ProjectOrchestratorSession::default())))
        .clone()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn snapshot_of(project_id: &str, session: &ProjectOrchestratorSession) -> LoomAgentStateSnapshot {
    let mut workers: Vec<LoomAgentWorkerView> = session
        .workers
        .values()
        .map(|w| w.lock().unwrap().view.clone())
        .filter(|view| view.status != "stopped")
        .collect();
    workers.sort_by_key(|w| w.created_at_ms);
    LoomAgentStateSnapshot {
        project_id: project_id.to_string(),
        running: session.running,
        thinking: session.thinking,
        messages: session.ui_messages.clone(),
        workers,
        pending_permission: session.pending_permission.as_ref().map(|p| p.view.clone()),
    }
}

fn emit_state(
    app: &AppHandle,
    project_id: &str,
    session_arc: &Arc<Mutex<ProjectOrchestratorSession>>,
) {
    let snap = {
        let guard = session_arc.lock().unwrap();
        snapshot_of(project_id, &guard)
    };
    let _ = app.emit(&format!("loom-agent-state-{}", project_id), snap);
}

// ─── Loopback HTTP Bridge for Leader MCP Tool Calls ──────────────────────────

struct McpBridgeServerInfo {
    endpoint: String,
    token: String,
}

static MCP_BRIDGE_SERVER: OnceLock<Result<McpBridgeServerInfo, String>> = OnceLock::new();

fn ensure_mcp_bridge_server(app: &AppHandle) -> Result<&'static McpBridgeServerInfo, String> {
    let res = MCP_BRIDGE_SERVER.get_or_init(|| {
        let listener = TcpListener::bind("127.0.0.1:0")
            .map_err(|e| format!("Failed to bind local MCP RPC bridge: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed to query MCP bridge port: {e}"))?
            .port();
        let token = format!(
            "loom_mcp_{}_{}_{}",
            std::process::id(),
            now_ms(),
            NEXT_UID.fetch_add(1, Ordering::Relaxed)
        );
        let endpoint = format!("http://127.0.0.1:{port}/rpc");
        let app_clone = app.clone();
        let expected_token = token.clone();

        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let app_handle = app_clone.clone();
                let tok = expected_token.clone();
                std::thread::spawn(move || {
                    handle_bridge_http_connection(stream, &app_handle, &tok);
                });
            }
        });

        Ok(McpBridgeServerInfo { endpoint, token })
    });

    match res {
        Ok(info) => Ok(info),
        Err(e) => Err(e.clone()),
    }
}

fn send_http_json(stream: &mut TcpStream, status_code: u16, status_text: &str, body: &Value) {
    let json_bytes = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let header = format!(
        "HTTP/1.1 {status_code} {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        json_bytes.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(&json_bytes);
    let _ = stream.flush();
}

fn handle_bridge_http_connection(mut stream: TcpStream, app: &AppHandle, expected_token: &str) {
    let mut reader = BufReader::new(match stream.try_clone() {
        Ok(s) => s,
        Err(_) => return,
    });

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
        return;
    }

    let mut content_length: usize = 0;
    let mut auth_header: Option<String> = None;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let key_lower = k.trim().to_ascii_lowercase();
            let val = v.trim();
            if key_lower == "content-length" {
                content_length = val.parse().unwrap_or(0);
            } else if key_lower == "authorization" {
                auth_header = Some(val.to_string());
            }
        }
    }

    let authorized = auth_header
        .as_deref()
        .and_then(|h| h.strip_prefix("Bearer "))
        .map(|tok| tok.trim() == expected_token)
        .unwrap_or(false);
    if !authorized {
        send_http_json(&mut stream, 401, "Unauthorized", &json!({ "error": "Unauthorized" }));
        return;
    }

    if content_length == 0 || content_length > 2 * 1024 * 1024 {
        send_http_json(&mut stream, 400, "Bad Request", &json!({ "error": "Invalid body size" }));
        return;
    }

    let mut body = vec![0u8; content_length];
    if reader.read_exact(&mut body).is_err() {
        send_http_json(&mut stream, 400, "Bad Request", &json!({ "error": "Incomplete body" }));
        return;
    }

    let req: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            send_http_json(&mut stream, 400, "Bad Request", &json!({ "error": format!("Invalid JSON: {e}") }));
            return;
        }
    };

    let project_id = req.get("project_id").and_then(|v| v.as_str()).unwrap_or("").trim();
    let name = req.get("name").and_then(|v| v.as_str()).unwrap_or("").trim();
    let arguments = req.get("arguments").cloned().unwrap_or_else(|| json!({}));

    if project_id.is_empty() || name.is_empty() {
        send_http_json(
            &mut stream,
            400,
            "Bad Request",
            &json!({ "error": "Missing project_id or tool name" }),
        );
        return;
    }

    let project = match cstore::get_projects() {
        Ok(projs) => projs.into_iter().find(|p| p.id == project_id),
        Err(e) => {
            send_http_json(
                &mut stream,
                500,
                "Internal Server Error",
                &json!({ "error": e.to_string() }),
            );
            return;
        }
    };
    let Some(project) = project else {
        send_http_json(
            &mut stream,
            404,
            "Not Found",
            &json!({ "error": format!("Project not found: {project_id}") }),
        );
        return;
    };

    let config = cstore::get_loom_agent_config().unwrap_or_default();
    let session_arc = project_session(project_id);
    let cancel_flag = {
        let guard = session_arc.lock().unwrap();
        guard.cancel_flag.clone()
    };

    let call = LoomAgentToolCall {
        id: next_uid("mcp"),
        name: name.to_string(),
        arguments,
    };

    let result = execute_tool_call(
        app,
        project_id,
        &project.root_path,
        &config,
        &session_arc,
        &cancel_flag,
        &call,
    );

    send_http_json(&mut stream, 200, "OK", &json!({ "result": result }));
}

fn build_mcp_server_spec(
    endpoint: &str,
    project_id: &str,
    token: &str,
) -> Result<AcpMcpServerSpec, String> {
    let exe_name = if cfg!(target_os = "windows") { "loom.exe" } else { "loom" };
    let self_exe = std::env::current_exe()
        .map_err(|e| format!("Failed to locate current executable: {e}"))?;
    let sibling_loom = if cfg!(debug_assertions) {
        None
    } else {
        self_exe.parent().map(|p| p.join(exe_name)).filter(|p| p.is_file())
    };

    let (command, args) = if let Some(cli_path) = sibling_loom {
        (
            cli_path.to_string_lossy().to_string(),
            vec![
                "mcp-bridge".to_string(),
                "--endpoint".to_string(),
                endpoint.to_string(),
                "--project-id".to_string(),
                project_id.to_string(),
                "--token".to_string(),
                token.to_string(),
            ],
        )
    } else {
        (
            self_exe.to_string_lossy().to_string(),
            vec![
                "--mcp-bridge".to_string(),
                "--endpoint".to_string(),
                endpoint.to_string(),
                "--project-id".to_string(),
                project_id.to_string(),
                "--token".to_string(),
                token.to_string(),
            ],
        )
    };

    let mut env = Vec::new();
    if let Ok(cfg_path) = std::env::var("LOOM_CONFIG_PATH") {
        if !cfg_path.trim().is_empty() {
            env.push(("LOOM_CONFIG_PATH".to_string(), cfg_path));
        }
    }

    Ok(AcpMcpServerSpec {
        name: "loom-orchestrator".to_string(),
        command,
        args,
        env,
    })
}

// ─── Worker Dispatch Helpers (Invoked by Leader MCP Bridge) ──────────────────

fn detect_monitored_agent_type(tool_name: &str, tool_path: &str) -> Option<String> {
    let s = format!("{} {}", tool_name, tool_path).to_lowercase();
    if s.contains("agy") || s.contains("antigravity") {
        Some("agy".to_string())
    } else if s.contains("mcode") || s.contains("minimax") {
        Some("mcode".to_string())
    } else if s.contains("zcode") {
        Some("zcode".to_string())
    } else if s.contains("opencode") {
        Some("opencode".to_string())
    } else {
        None
    }
}

fn truncate_preview(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    let count = trimmed.chars().count();
    if count <= max_chars {
        trimmed.to_string()
    } else {
        let skipped: String = trimmed.chars().skip(count - max_chars).collect();
        format!("...{skipped}")
    }
}

fn normalize_pty_prompt_input(prompt: &str) -> String {
    prompt
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

fn is_pty_startup_splash(tail: &str) -> bool {
    let lower = tail.to_lowercase();
    (lower.contains("starting") && lower.contains("ctrl+c"))
        || lower.contains("press ctrl+c to cancel")
        || lower.contains("initializing")
}

fn has_pty_ready_marker(tail: &str, agent_type: Option<&str>) -> bool {
    let lower = tail.to_lowercase();
    if is_pty_startup_splash(&lower)
        && !lower.contains("ask a task")
        && !lower.contains("/help commands")
        && !lower.contains("session 0 tokens")
    {
        return false;
    }

    if let Some("zcode") = agent_type {
        return lower.contains("ask a task")
            || lower.contains("/help commands")
            || lower.contains("session 0 tokens");
    }

    let common_tui_markers = [
        "ask a task",
        "/help commands",
        "ask anything",
        "type a message",
        "send a message",
        "for shortcuts",
        "/help",
        "session 0 tokens",
    ];
    if common_tui_markers.iter().any(|m| lower.contains(m)) {
        return true;
    }

    let trimmed = tail.trim_end();
    trimmed.ends_with('❯') || trimmed.ends_with('›') || trimmed.ends_with("> ")
}

fn send_pty_prompt_when_ready(
    pty_state: &PtyState,
    pty_session_id: &str,
    agent_type: Option<&str>,
    prompt: &str,
    session_cancel: &AtomicBool,
    worker_cancel: &AtomicBool,
) -> Result<(), String> {
    let start = Instant::now();
    let mut last_tail = String::new();
    let mut quiet_ticks: u32 = 0;

    // Wait until TUI/shell has finished booting and shows an input prompt (max 15s).
    // Do NOT trust AgentMonitor::Waiting here: before mark_pty_active() is called,
    // poll_state_for_pty defaults to Waiting immediately even while pwsh/node is still starting.
    loop {
        if session_cancel.load(Ordering::Relaxed) || worker_cancel.load(Ordering::Relaxed) {
            return Err("Worker cancelled during startup".to_string());
        }
        if !is_pty_session_running(pty_state, pty_session_id) {
            return Err("PTY worker exited during startup".to_string());
        }

        let tail = read_pty_clean_tail(pty_state, pty_session_id, 1200).unwrap_or_default();
        if !tail.trim().is_empty() {
            if has_pty_ready_marker(&tail, agent_type) {
                if tail == last_tail {
                    quiet_ticks += 1;
                    if quiet_ticks >= 2 {
                        break;
                    }
                } else {
                    quiet_ticks = 0;
                    last_tail = tail;
                }
            } else if start.elapsed() >= Duration::from_secs(2) && !is_pty_startup_splash(&tail) {
                if tail == last_tail {
                    quiet_ticks += 1;
                    if quiet_ticks >= 5 {
                        break;
                    }
                } else {
                    quiet_ticks = 0;
                    last_tail = tail;
                }
            } else {
                last_tail = tail;
                quiet_ticks = 0;
            }
        }

        if start.elapsed() >= Duration::from_secs(15) {
            break;
        }
        std::thread::sleep(Duration::from_millis(200));
    }

    // Give raw-mode stdin listener a brief settle window after prompt box renders
    std::thread::sleep(Duration::from_millis(250));

    let normalized_prompt = normalize_pty_prompt_input(prompt);
    // Send prompt body first, pause briefly for raw TUI input loops, then submit with CR
    write_pty_bytes(pty_state, pty_session_id, normalized_prompt.as_bytes())?;
    std::thread::sleep(Duration::from_millis(150));
    write_pty_bytes(pty_state, pty_session_id, b"\r")
}

fn wait_for_pty_worker(
    pty_state: &PtyState,
    pty_session_id: &str,
    cwd: &Path,
    agent_type: Option<&str>,
    timeout: Duration,
    session_cancel: &AtomicBool,
    worker_cancel: &AtomicBool,
) -> Result<(String, String), String> {
    let start = Instant::now();
    let deadline = start + timeout;
    let monitor = AgentMonitor::new();
    let mut saw_active = false;
    let mut stable_waiting_ticks: u32 = 0;
    let mut last_waiting_tail = String::new();
    let cwd_str = cwd.to_string_lossy().to_string();

    loop {
        if session_cancel.load(Ordering::Relaxed) || worker_cancel.load(Ordering::Relaxed) {
            return Err("Worker cancelled".to_string());
        }
        if !is_pty_session_running(pty_state, pty_session_id) {
            let tail = read_pty_clean_tail(pty_state, pty_session_id, 2500).unwrap_or_default();
            return Ok(("completed".to_string(), tail));
        }

        if start.elapsed() >= Duration::from_secs(2) {
            if let Some(info) = monitor.poll_state_for_pty(&cwd_str, pty_session_id, agent_type) {
                match info.state {
                    AgentState::Running | AgentState::Thinking | AgentState::AgentCall => {
                        saw_active = true;
                        stable_waiting_ticks = 0;
                    }
                    AgentState::Waiting | AgentState::Question => {
                        let tail = read_pty_clean_tail(pty_state, pty_session_id, 2500)
                            .unwrap_or_default();
                        if saw_active {
                            return Ok(("waiting".to_string(), tail));
                        }
                        if tail == last_waiting_tail {
                            stable_waiting_ticks += 1;
                        } else {
                            stable_waiting_ticks = 0;
                            last_waiting_tail = tail.clone();
                        }
                        if start.elapsed() >= Duration::from_secs(10) && stable_waiting_ticks >= 6 {
                            return Ok(("waiting".to_string(), tail));
                        }
                    }
                    AgentState::Error => {
                        if saw_active || start.elapsed() >= Duration::from_secs(4) {
                            let tail = read_pty_clean_tail(pty_state, pty_session_id, 2500)
                                .unwrap_or_default();
                            return Ok(("error".to_string(), tail));
                        }
                    }
                }
            }
        }

        if Instant::now() >= deadline {
            let tail = read_pty_clean_tail(pty_state, pty_session_id, 2500).unwrap_or_default();
            return Ok(("running".to_string(), tail));
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn format_worker_callback_prompt(events: &[WorkerCompletionEvent]) -> String {
    let mut lines = vec![
        "[Loom Worker Callback]".to_string(),
        "The following background worker(s) just finished and are reporting results (in completion order):"
            .to_string(),
    ];
    for ev in events {
        let out_snippet = truncate_preview(&ev.output, 3000);
        lines.push(format!(
            "- worker_id: {} | template: {} | driver: {} | status: {}\n  output:\n```\n{}\n```",
            ev.worker_id,
            ev.template_name,
            ev.driver,
            ev.status,
            if out_snippet.is_empty() {
                "(empty)"
            } else {
                &out_snippet
            }
        ));
    }
    lines.push(
        "Review these results: verify changes or synthesize findings for the user, inspect remaining active workers via `get_worker_status` if needed, or send follow-up instructions."
            .to_string(),
    );
    lines.join("\n\n")
}

fn format_worker_callback_ui_notice(events: &[WorkerCompletionEvent]) -> String {
    if events.len() == 1 {
        let ev = &events[0];
        format!("{} ({}) 已完成 · {}", ev.template_name, ev.worker_id, ev.status)
    } else {
        let summary = events
            .iter()
            .map(|e| format!("{} ({})", e.template_name, e.status))
            .collect::<Vec<_>>()
            .join("、");
        format!("{} 个后台 Agent 已完成：{}", events.len(), summary)
    }
}

enum EnqueueCompletionOutcome {
    Ignored,
    QueuedWhileBusy,
    WakeLeader {
        leader: Arc<AcpSessionHandle>,
        prompt: String,
        cancel_flag: Arc<AtomicBool>,
        epoch: u64,
    },
    NoLiveLeader,
}

fn enqueue_worker_completion_in_session(
    guard: &mut ProjectOrchestratorSession,
    spawn_epoch: u64,
    event: WorkerCompletionEvent,
) -> EnqueueCompletionOutcome {
    if guard.auto_wakeup_epoch != spawn_epoch {
        return EnqueueCompletionOutcome::Ignored;
    }
    if !guard.workers.contains_key(&event.worker_id) {
        return EnqueueCompletionOutcome::Ignored;
    }

    guard.pending_worker_events.push(event);

    if guard.running {
        return EnqueueCompletionOutcome::QueuedWhileBusy;
    }

    let Some(leader) = guard.leader_acp.as_ref().filter(|h| h.is_alive()).cloned() else {
        return EnqueueCompletionOutcome::NoLiveLeader;
    };

    let events = std::mem::take(&mut guard.pending_worker_events);
    let notice = format_worker_callback_ui_notice(&events);
    let prompt = format_worker_callback_prompt(&events);
    let cancel_flag = Arc::new(AtomicBool::new(false));
    guard.running = true;
    guard.thinking = true;
    guard.cancel_flag = cancel_flag.clone();
    guard.ui_messages.push(LoomAgentUiMessage {
        id: next_uid("sys"),
        role: "system".to_string(),
        content: notice,
        tool_calls: vec![],
        tool_name: None,
        tool_call_id: None,
        timestamp_ms: now_ms(),
    });

    EnqueueCompletionOutcome::WakeLeader {
        leader,
        prompt,
        cancel_flag,
        epoch: guard.auto_wakeup_epoch,
    }
}

fn notify_worker_completed(
    app: &AppHandle,
    project_id: &str,
    session_arc: &Arc<Mutex<ProjectOrchestratorSession>>,
    spawn_epoch: u64,
    event: WorkerCompletionEvent,
) {
    let outcome = {
        let mut guard = session_arc.lock().unwrap();
        enqueue_worker_completion_in_session(&mut guard, spawn_epoch, event)
    };
    match outcome {
        EnqueueCompletionOutcome::Ignored => {}
        EnqueueCompletionOutcome::QueuedWhileBusy | EnqueueCompletionOutcome::NoLiveLeader => {
            emit_state(app, project_id, session_arc);
        }
        EnqueueCompletionOutcome::WakeLeader {
            leader,
            prompt,
            cancel_flag,
            epoch,
        } => {
            emit_state(app, project_id, session_arc);
            spawn_leader_prompt_loop(
                app.clone(),
                project_id.to_string(),
                session_arc.clone(),
                leader,
                prompt,
                cancel_flag,
                epoch,
            );
        }
    }
}

fn spawn_leader_prompt_loop(
    app: AppHandle,
    project_id: String,
    session_arc: Arc<Mutex<ProjectOrchestratorSession>>,
    leader_handle: Arc<AcpSessionHandle>,
    initial_prompt: String,
    cancel_flag: Arc<AtomicBool>,
    run_epoch: u64,
) {
    std::thread::spawn(move || {
        run_leader_prompt_loop_blocking(
            app,
            project_id,
            session_arc,
            leader_handle,
            initial_prompt,
            cancel_flag,
            run_epoch,
        );
    });
}

fn run_leader_prompt_loop_blocking(
    app: AppHandle,
    project_id: String,
    session_arc: Arc<Mutex<ProjectOrchestratorSession>>,
    leader_handle: Arc<AcpSessionHandle>,
    mut current_prompt: String,
    cancel_flag: Arc<AtomicBool>,
    run_epoch: u64,
) {
    loop {
        let mut last_chunk_emit = Instant::now() - Duration::from_secs(1);

        let prompt_result = leader_handle.run_prompt_streaming(
            &current_prompt,
            None,
            &cancel_flag,
            |ev| {
                let is_chunk = matches!(ev, AcpStreamEvent::MessageChunk(_));
                let changed = {
                    let mut guard = session_arc.lock().unwrap();
                    apply_leader_stream_event(&mut guard, ev)
                };
                if changed && (!is_chunk || last_chunk_emit.elapsed() >= Duration::from_millis(50))
                {
                    last_chunk_emit = Instant::now();
                    emit_state(&app, &project_id, &session_arc);
                }
            },
            |perm_req| {
                let auto_allowed = is_loom_internal_mcp_tool(&perm_req.tool_name, &perm_req.title)
                    || {
                        let guard = session_arc.lock().unwrap();
                        guard.auto_approved_tools.contains(&perm_req.tool_name)
                    };
                if auto_allowed {
                    if let Some(oid) = pick_allow_option(&perm_req, false) {
                        return AcpPermissionReply::Selected(oid);
                    }
                }

                let (tx, rx) = mpsc::channel();
                let req_id = next_uid("perm");
                {
                    let mut guard = session_arc.lock().unwrap();
                    guard.thinking = false;
                    guard.pending_permission = Some(PendingPermissionWaiter {
                        view: LoomAgentPendingPermission {
                            request_id: req_id.clone(),
                            tool_name: perm_req.tool_name.clone(),
                            title: perm_req.title.clone(),
                            description: perm_req.description.clone(),
                            options: perm_req
                                .options
                                .iter()
                                .map(|o| LoomAgentPermissionOptionView {
                                    option_id: o.option_id.clone(),
                                    name: o.name.clone(),
                                    kind: o.kind.clone(),
                                })
                                .collect(),
                        },
                        tx,
                    });
                }
                emit_state(&app, &project_id, &session_arc);

                loop {
                    if cancel_flag.load(Ordering::Relaxed) {
                        let mut guard = session_arc.lock().unwrap();
                        guard.pending_permission = None;
                        return AcpPermissionReply::Cancelled;
                    }
                    match rx.recv_timeout(Duration::from_millis(250)) {
                        Ok(reply) => return reply,
                        Err(mpsc::RecvTimeoutError::Timeout) => continue,
                        Err(mpsc::RecvTimeoutError::Disconnected) => {
                            return AcpPermissionReply::Cancelled;
                        }
                    }
                }
            },
        );

        if let Err(err_msg) = prompt_result {
            let mut guard = session_arc.lock().unwrap();
            guard.pending_permission = None;
            guard.thinking = false;
            guard.running = false;
            guard.ui_messages.push(LoomAgentUiMessage {
                id: next_uid("msg"),
                role: "error".to_string(),
                content: err_msg,
                tool_calls: vec![],
                tool_name: None,
                tool_call_id: None,
                timestamp_ms: now_ms(),
            });
            drop(guard);
            emit_state(&app, &project_id, &session_arc);
            break;
        }

        if cancel_flag.load(Ordering::Relaxed) {
            let mut guard = session_arc.lock().unwrap();
            guard.pending_permission = None;
            guard.thinking = false;
            guard.running = false;
            drop(guard);
            emit_state(&app, &project_id, &session_arc);
            break;
        }

        let next_callback = {
            let mut guard = session_arc.lock().unwrap();
            guard.pending_permission = None;
            if guard.auto_wakeup_epoch == run_epoch
                && !guard.pending_worker_events.is_empty()
                && leader_handle.is_alive()
            {
                let events = std::mem::take(&mut guard.pending_worker_events);
                let notice = format_worker_callback_ui_notice(&events);
                let next_prompt = format_worker_callback_prompt(&events);
                guard.thinking = true;
                guard.ui_messages.push(LoomAgentUiMessage {
                    id: next_uid("sys"),
                    role: "system".to_string(),
                    content: notice,
                    tool_calls: vec![],
                    tool_name: None,
                    tool_call_id: None,
                    timestamp_ms: now_ms(),
                });
                Some(next_prompt)
            } else {
                guard.thinking = false;
                guard.running = false;
                None
            }
        };
        emit_state(&app, &project_id, &session_arc);

        if let Some(next_prompt) = next_callback {
            current_prompt = next_prompt;
            continue;
        }
        break;
    }
}

fn execute_tool_call(
    app: &AppHandle,
    project_id: &str,
    project_root: &Path,
    config: &LoomAgentConfig,
    session_arc: &Arc<Mutex<ProjectOrchestratorSession>>,
    cancel_flag: &Arc<AtomicBool>,
    call: &LoomAgentToolCall,
) -> String {
    let _ = project_root;
    match call.name.as_str() {
        "list_registered_agents" => list_registered_agents_summary()
            .unwrap_or_else(|e| format!("Error listing agents: {e}")),

        "dispatch_agent" => {
            let template_ref = call
                .arguments
                .get("template")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let prompt = call
                .arguments
                .get("prompt")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let driver_pref = call
                .arguments
                .get("driver")
                .and_then(|v| v.as_str())
                .unwrap_or("auto");
            let read_only = call
                .arguments
                .get("read_only")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            if template_ref.is_empty() || prompt.is_empty() {
                return "Error: 'template' and 'prompt' are required".to_string();
            }

            if !read_only {
                let guard = session_arc.lock().unwrap();
                for w_arc in guard.workers.values() {
                    let w = w_arc.lock().unwrap();
                    if w.view.status == "running" && !w.view.read_only {
                        return format!(
                            "Error: active mutating worker '{}' ({}) is still running in this workspace. Wait or stop it before starting another write task.",
                            w.view.worker_id, w.view.template_name
                        );
                    }
                }
            }

            let resolved = match cstore::resolve_template_execution(project_id, template_ref) {
                Ok(r) => r,
                Err(e) => return format!("Error resolving agent '{template_ref}': {e}"),
            };

            let acp_args_opt = match driver_pref {
                "acp" => Some(
                    resolve_acp_args(&resolved.tool.name, &resolved.tool.path, &resolved.args)
                        .unwrap_or_else(|| resolved.args.clone()),
                ),
                "pty" => None,
                _ => resolve_acp_args(&resolved.tool.name, &resolved.tool.path, &resolved.args),
            };

            let worker_id = next_uid("w");
            let timeout = Duration::from_secs(config.worker_timeout_secs.max(30));

            if let Some(acp_args) = acp_args_opt {
                let cmd_str = resolved.tool.path.to_string_lossy().to_string();
                let launch_hints = extract_acp_launch_hints(&resolved.args, &resolved.env);
                let worker_cancel = Arc::new(AtomicBool::new(false));
                let template_label = resolved.display_name.clone();
                let view = LoomAgentWorkerView {
                    worker_id: worker_id.clone(),
                    project_id: project_id.to_string(),
                    template_name: template_label.clone(),
                    cli_name: resolved.tool.name.clone(),
                    driver: "acp".to_string(),
                    pty_session_id: None,
                    status: "running".to_string(),
                    read_only,
                    output_preview: String::new(),
                    created_at_ms: now_ms(),
                };
                let worker_arc = Arc::new(Mutex::new(WorkerRuntime {
                    view,
                    cwd: resolved.cwd.clone(),
                    agent_type: None,
                    acp: None,
                    cancel_flag: worker_cancel.clone(),
                }));
                let spawn_epoch = {
                    let mut guard = session_arc.lock().unwrap();
                    guard.workers.insert(worker_id.clone(), worker_arc.clone());
                    guard.auto_wakeup_epoch
                };
                emit_state(app, project_id, session_arc);

                let app_bg = app.clone();
                let pid_bg = project_id.to_string();
                let session_bg = session_arc.clone();
                let worker_bg = worker_arc.clone();
                let wid_bg = worker_id.clone();
                let tpl_bg = template_label.clone();
                let prompt_bg = prompt.to_string();
                let env_bg = resolved.env.clone();
                let cwd_bg = resolved.cwd.clone();
                let acp_args_bg = acp_args.clone();
                let cmd_bg = cmd_str.clone();
                let wcancel_bg = worker_cancel.clone();
                std::thread::spawn(move || {
                    let handle = match AcpSessionHandle::spawn_and_init_with_options(
                        &cmd_bg,
                        &acp_args_bg,
                        &env_bg,
                        &cwd_bg,
                        &[],
                        &launch_hints,
                        Duration::from_secs(30),
                    ) {
                        Ok(h) => h,
                        Err(e) => {
                            if wcancel_bg.load(Ordering::Relaxed) {
                                return;
                            }
                            {
                                let mut w = worker_bg.lock().unwrap();
                                w.view.status = "error".to_string();
                                w.view.output_preview = truncate_preview(&e, 400);
                            }
                            notify_worker_completed(
                                &app_bg,
                                &pid_bg,
                                &session_bg,
                                spawn_epoch,
                                WorkerCompletionEvent {
                                    worker_id: wid_bg,
                                    template_name: tpl_bg,
                                    driver: "acp".to_string(),
                                    status: "error".to_string(),
                                    output: e,
                                },
                            );
                            return;
                        }
                    };
                    if wcancel_bg.load(Ordering::Relaxed) {
                        handle.stop();
                        return;
                    }
                    {
                        let mut w = worker_bg.lock().unwrap();
                        w.acp = Some(handle.clone());
                    }
                    let res = handle.run_prompt(&prompt_bg, timeout, &wcancel_bg);
                    if wcancel_bg.load(Ordering::Relaxed) {
                        return;
                    }
                    let (final_status, final_output) = match res {
                        Ok(out) => ("waiting".to_string(), out),
                        Err(err) => ("error".to_string(), err),
                    };
                    {
                        let mut w = worker_bg.lock().unwrap();
                        w.view.status = final_status.clone();
                        w.view.output_preview = truncate_preview(&final_output, 400);
                    }
                    notify_worker_completed(
                        &app_bg,
                        &pid_bg,
                        &session_bg,
                        spawn_epoch,
                        WorkerCompletionEvent {
                            worker_id: wid_bg,
                            template_name: tpl_bg,
                            driver: "acp".to_string(),
                            status: final_status,
                            output: final_output,
                        },
                    );
                });

                serde_json::to_string_pretty(&json!({
                    "worker_id": worker_id,
                    "template": template_label,
                    "cli_name": resolved.tool.name,
                    "driver": "acp",
                    "status": "running",
                    "async": true,
                }))
                .unwrap_or_default()
            } else {
                let pty_session_id = next_uid("loom-worker");
                let cmd_str = resolved.tool.path.to_string_lossy().to_string();
                let cwd_str = resolved.cwd.to_string_lossy().to_string();
                let agent_type = detect_monitored_agent_type(&resolved.tool.name, &cmd_str);
                let is_monitored = agent_type.is_some();

                let pty_state = app.state::<PtyState>();
                if let Err(e) = spawn_pty_session(
                    app.clone(),
                    pty_state.inner(),
                    pty_session_id.clone(),
                    Some(cmd_str.clone()),
                    Some(resolved.args.clone()),
                    Some(resolved.env.clone()),
                    Some(cwd_str.clone()),
                    120,
                    36,
                ) {
                    return format!("Failed to spawn PTY worker: {e}");
                }

                if is_monitored {
                    agent_monitor::record_pty_spawn(&pty_session_id);
                }

                let worker_cancel = Arc::new(AtomicBool::new(false));
                let template_label = resolved.display_name.clone();
                let view = LoomAgentWorkerView {
                    worker_id: worker_id.clone(),
                    project_id: project_id.to_string(),
                    template_name: template_label.clone(),
                    cli_name: resolved.tool.name.clone(),
                    driver: "pty".to_string(),
                    pty_session_id: Some(pty_session_id.clone()),
                    status: "running".to_string(),
                    read_only,
                    output_preview: String::new(),
                    created_at_ms: now_ms(),
                };
                let worker_arc = Arc::new(Mutex::new(WorkerRuntime {
                    view,
                    cwd: resolved.cwd.clone(),
                    agent_type: agent_type.clone(),
                    acp: None,
                    cancel_flag: worker_cancel.clone(),
                }));
                let spawn_epoch = {
                    let mut guard = session_arc.lock().unwrap();
                    guard.workers.insert(worker_id.clone(), worker_arc.clone());
                    guard.auto_wakeup_epoch
                };
                emit_state(app, project_id, session_arc);

                let _ = app.emit(
                    "loom-agent-worker-spawned",
                    WorkerSpawnedEvent {
                        project_id: project_id.to_string(),
                        session_id: pty_session_id.clone(),
                        title: format!("Agent: {}", template_label),
                        cwd: cwd_str.clone(),
                        command: cmd_str,
                        args: resolved.args.clone(),
                        env: resolved.env.clone(),
                        is_opencode: is_monitored,
                    },
                );

                let app_bg = app.clone();
                let pid_bg = project_id.to_string();
                let session_bg = session_arc.clone();
                let worker_bg = worker_arc.clone();
                let wid_bg = worker_id.clone();
                let tpl_bg = template_label.clone();
                let pty_sid_bg = pty_session_id.clone();
                let cwd_bg = resolved.cwd.clone();
                let agent_type_bg = agent_type.clone();
                let prompt_bg = prompt.to_string();
                let wcancel_bg = worker_cancel.clone();
                let no_session_cancel = AtomicBool::new(false);
                std::thread::spawn(move || {
                    let pty_state_bg = app_bg.state::<PtyState>();
                    if let Err(e) = send_pty_prompt_when_ready(
                        pty_state_bg.inner(),
                        &pty_sid_bg,
                        agent_type_bg.as_deref(),
                        &prompt_bg,
                        &no_session_cancel,
                        &wcancel_bg,
                    ) {
                        if wcancel_bg.load(Ordering::Relaxed) {
                            return;
                        }
                        {
                            let mut w = worker_bg.lock().unwrap();
                            w.view.status = "error".to_string();
                            w.view.output_preview = truncate_preview(&e, 400);
                        }
                        notify_worker_completed(
                            &app_bg,
                            &pid_bg,
                            &session_bg,
                            spawn_epoch,
                            WorkerCompletionEvent {
                                worker_id: wid_bg,
                                template_name: tpl_bg,
                                driver: "pty".to_string(),
                                status: "error".to_string(),
                                output: e,
                            },
                        );
                        return;
                    }

                    match wait_for_pty_worker(
                        pty_state_bg.inner(),
                        &pty_sid_bg,
                        &cwd_bg,
                        agent_type_bg.as_deref(),
                        timeout,
                        &no_session_cancel,
                        &wcancel_bg,
                    ) {
                        Ok((st, tail)) => {
                            if wcancel_bg.load(Ordering::Relaxed) {
                                return;
                            }
                            {
                                let mut w = worker_bg.lock().unwrap();
                                w.view.status = st.clone();
                                w.view.output_preview = truncate_preview(&tail, 400);
                            }
                            notify_worker_completed(
                                &app_bg,
                                &pid_bg,
                                &session_bg,
                                spawn_epoch,
                                WorkerCompletionEvent {
                                    worker_id: wid_bg,
                                    template_name: tpl_bg,
                                    driver: "pty".to_string(),
                                    status: st,
                                    output: tail,
                                },
                            );
                        }
                        Err(e) => {
                            if wcancel_bg.load(Ordering::Relaxed) {
                                return;
                            }
                            {
                                let mut w = worker_bg.lock().unwrap();
                                w.view.status = "error".to_string();
                                w.view.output_preview = truncate_preview(&e, 400);
                            }
                            notify_worker_completed(
                                &app_bg,
                                &pid_bg,
                                &session_bg,
                                spawn_epoch,
                                WorkerCompletionEvent {
                                    worker_id: wid_bg,
                                    template_name: tpl_bg,
                                    driver: "pty".to_string(),
                                    status: "error".to_string(),
                                    output: e,
                                },
                            );
                        }
                    }
                });

                serde_json::to_string_pretty(&json!({
                    "worker_id": worker_id,
                    "template": template_label,
                    "cli_name": resolved.tool.name,
                    "driver": "pty",
                    "pty_session_id": pty_session_id,
                    "status": "running",
                    "async": true,
                }))
                .unwrap_or_default()
            }
        }

        "get_worker_status" => {
            let worker_id = call
                .arguments
                .get("worker_id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let wait_secs = call
                .arguments
                .get("wait_secs")
                .and_then(|v| v.as_u64())
                .unwrap_or(0)
                .min(300);

            if worker_id.is_empty() {
                let list = {
                    let guard = session_arc.lock().unwrap();
                    let mut list = guard.workers.values().cloned().collect::<Vec<_>>();
                    list.sort_by_key(|w| w.lock().unwrap().view.created_at_ms);
                    list
                };
                let pty_state = app.state::<PtyState>();
                let monitor = AgentMonitor::new();
                let mut views = Vec::new();
                for w_arc in list {
                    let (driver, pty_sid, cwd, agent_type, cur_status) = {
                        let w = w_arc.lock().unwrap();
                        (
                            w.view.driver.clone(),
                            w.view.pty_session_id.clone(),
                            w.cwd.clone(),
                            w.agent_type.clone(),
                            w.view.status.clone(),
                        )
                    };
                    if cur_status == "stopped" {
                        continue;
                    }
                    if driver == "pty" {
                        if let Some(sid) = pty_sid {
                            let running = is_pty_session_running(pty_state.inner(), &sid);
                            let tail = read_pty_clean_tail(pty_state.inner(), &sid, 2000)
                                .unwrap_or_default();
                            let st = if !running {
                                "completed".to_string()
                            } else if let Some(info) = monitor.poll_state_for_pty(
                                &cwd.to_string_lossy(),
                                &sid,
                                agent_type.as_deref(),
                            ) {
                                match info.state {
                                    AgentState::Waiting | AgentState::Question => "waiting".to_string(),
                                    AgentState::Error => "error".to_string(),
                                    _ => "running".to_string(),
                                }
                            } else {
                                "running".to_string()
                            };
                            let mut w = w_arc.lock().unwrap();
                            w.view.status = st;
                            if !tail.trim().is_empty() {
                                w.view.output_preview = truncate_preview(&tail, 400);
                            }
                            views.push(w.view.clone());
                            continue;
                        }
                    }
                    views.push(w_arc.lock().unwrap().view.clone());
                }
                emit_state(app, project_id, session_arc);
                return serde_json::to_string_pretty(&json!({ "workers": views }))
                    .unwrap_or_else(|_| "{\"workers\":[]}".to_string());
            }

            let worker_arc = {
                let guard = session_arc.lock().unwrap();
                guard.workers.get(worker_id).cloned()
            };
            let Some(worker_arc) = worker_arc else {
                return format!("Error: unknown worker_id '{worker_id}'");
            };

            let (driver, pty_sid, cwd, agent_type, w_cancel) = {
                let w = worker_arc.lock().unwrap();
                (
                    w.view.driver.clone(),
                    w.view.pty_session_id.clone(),
                    w.cwd.clone(),
                    w.agent_type.clone(),
                    w.cancel_flag.clone(),
                )
            };

            if driver == "pty" {
                if let Some(sid) = pty_sid {
                    let pty_state = app.state::<PtyState>();
                    let result = if wait_secs > 0 {
                        wait_for_pty_worker(
                            pty_state.inner(),
                            &sid,
                            &cwd,
                            agent_type.as_deref(),
                            Duration::from_secs(wait_secs),
                            cancel_flag,
                            &w_cancel,
                        )
                    } else {
                        let running = is_pty_session_running(pty_state.inner(), &sid);
                        let tail = read_pty_clean_tail(pty_state.inner(), &sid, 2500)
                            .unwrap_or_default();
                        let st = if !running {
                            "completed".to_string()
                        } else if let Some(info) = AgentMonitor::new().poll_state_for_pty(
                            &cwd.to_string_lossy(),
                            &sid,
                            agent_type.as_deref(),
                        ) {
                            match info.state {
                                AgentState::Waiting | AgentState::Question => "waiting".to_string(),
                                AgentState::Error => "error".to_string(),
                                _ => "running".to_string(),
                            }
                        } else {
                            "running".to_string()
                        };
                        Ok((st, tail))
                    };
                    match result {
                        Ok((st, tail)) => {
                            {
                                let mut w = worker_arc.lock().unwrap();
                                w.view.status = st.clone();
                                w.view.output_preview = truncate_preview(&tail, 400);
                            }
                            emit_state(app, project_id, session_arc);
                            return serde_json::to_string_pretty(&json!({
                                "worker_id": worker_id,
                                "driver": "pty",
                                "status": st,
                                "output_tail": tail,
                            }))
                            .unwrap_or(tail);
                        }
                        Err(e) => return format!("Error polling PTY worker: {e}"),
                    }
                }
            }

            let w = worker_arc.lock().unwrap();
            serde_json::to_string_pretty(&w.view).unwrap_or_else(|_| "{}".to_string())
        }

        "send_to_worker" => {
            let worker_id = call
                .arguments
                .get("worker_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let input = call
                .arguments
                .get("input")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let wait_secs = call
                .arguments
                .get("wait_secs")
                .and_then(|v| v.as_u64())
                .unwrap_or(0)
                .min(300);

            let (worker_arc, spawn_epoch) = {
                let guard = session_arc.lock().unwrap();
                (guard.workers.get(worker_id).cloned(), guard.auto_wakeup_epoch)
            };
            let Some(worker_arc) = worker_arc else {
                return format!("Error: unknown worker_id '{worker_id}'");
            };

            let (acp_opt, pty_sid, cwd, agent_type, w_cancel, tpl_label) = {
                let mut w = worker_arc.lock().unwrap();
                w.view.status = "running".to_string();
                (
                    w.acp.clone(),
                    w.view.pty_session_id.clone(),
                    w.cwd.clone(),
                    w.agent_type.clone(),
                    w.cancel_flag.clone(),
                    w.view.template_name.clone(),
                )
            };
            emit_state(app, project_id, session_arc);

            if let Some(acp) = acp_opt {
                let timeout = Duration::from_secs(config.worker_timeout_secs.max(30));
                if wait_secs == 0 {
                    let app_bg = app.clone();
                    let pid_bg = project_id.to_string();
                    let session_bg = session_arc.clone();
                    let worker_bg = worker_arc.clone();
                    let wid_bg = worker_id.to_string();
                    let tpl_bg = tpl_label.clone();
                    let input_bg = input.to_string();
                    let wcancel_bg = w_cancel.clone();
                    std::thread::spawn(move || {
                        let res = acp.run_prompt(&input_bg, timeout, &wcancel_bg);
                        if wcancel_bg.load(Ordering::Relaxed) {
                            return;
                        }
                        let (st, out) = match res {
                            Ok(txt) => ("waiting".to_string(), txt),
                            Err(e) => ("error".to_string(), e),
                        };
                        {
                            let mut w = worker_bg.lock().unwrap();
                            w.view.status = st.clone();
                            w.view.output_preview = truncate_preview(&out, 400);
                        }
                        notify_worker_completed(
                            &app_bg,
                            &pid_bg,
                            &session_bg,
                            spawn_epoch,
                            WorkerCompletionEvent {
                                worker_id: wid_bg,
                                template_name: tpl_bg,
                                driver: "acp".to_string(),
                                status: st,
                                output: out,
                            },
                        );
                    });
                    return serde_json::to_string_pretty(&json!({
                        "worker_id": worker_id,
                        "status": "running",
                        "async": true,
                    }))
                    .unwrap_or_default();
                }

                match acp.run_prompt(input, timeout, cancel_flag) {
                    Ok(out) => {
                        {
                            let mut w = worker_arc.lock().unwrap();
                            w.view.status = "waiting".to_string();
                            w.view.output_preview = truncate_preview(&out, 400);
                        }
                        emit_state(app, project_id, session_arc);
                        serde_json::to_string_pretty(&json!({
                            "worker_id": worker_id,
                            "status": "waiting",
                            "output": out,
                        }))
                        .unwrap_or(out)
                    }
                    Err(e) => {
                        {
                            let mut w = worker_arc.lock().unwrap();
                            w.view.status = "error".to_string();
                            w.view.output_preview = truncate_preview(&e, 400);
                        }
                        emit_state(app, project_id, session_arc);
                        format!("Error sending to ACP worker: {e}")
                    }
                }
            } else if let Some(sid) = pty_sid {
                let pty_state = app.state::<PtyState>();
                let normalized_input = normalize_pty_prompt_input(input);
                if let Err(e) = write_pty_bytes(pty_state.inner(), &sid, normalized_input.as_bytes()) {
                    return format!("Failed to write to PTY worker: {e}");
                }
                std::thread::sleep(Duration::from_millis(150));
                if let Err(e) = write_pty_bytes(pty_state.inner(), &sid, b"\r") {
                    return format!("Failed to submit input to PTY worker: {e}");
                }
                if wait_secs > 0 {
                    match wait_for_pty_worker(
                        pty_state.inner(),
                        &sid,
                        &cwd,
                        agent_type.as_deref(),
                        Duration::from_secs(wait_secs),
                        cancel_flag,
                        &w_cancel,
                    ) {
                        Ok((st, tail)) => {
                            {
                                let mut w = worker_arc.lock().unwrap();
                                w.view.status = st.clone();
                                w.view.output_preview = truncate_preview(&tail, 400);
                            }
                            emit_state(app, project_id, session_arc);
                            serde_json::to_string_pretty(&json!({
                                "worker_id": worker_id,
                                "status": st,
                                "output_tail": tail,
                            }))
                            .unwrap_or(tail)
                        }
                        Err(e) => format!("Wait aborted: {e}"),
                    }
                } else {
                    let app_bg = app.clone();
                    let pid_bg = project_id.to_string();
                    let session_bg = session_arc.clone();
                    let worker_bg = worker_arc.clone();
                    let wid_bg = worker_id.to_string();
                    let tpl_bg = tpl_label.clone();
                    let sid_bg = sid.clone();
                    let cwd_bg = cwd.clone();
                    let agent_type_bg = agent_type.clone();
                    let wcancel_bg = w_cancel.clone();
                    let timeout = Duration::from_secs(config.worker_timeout_secs.max(30));
                    let no_session_cancel = AtomicBool::new(false);
                    std::thread::spawn(move || {
                        let pty_state_bg = app_bg.state::<PtyState>();
                        if let Ok((st, tail)) = wait_for_pty_worker(
                            pty_state_bg.inner(),
                            &sid_bg,
                            &cwd_bg,
                            agent_type_bg.as_deref(),
                            timeout,
                            &no_session_cancel,
                            &wcancel_bg,
                        ) {
                            if wcancel_bg.load(Ordering::Relaxed) {
                                return;
                            }
                            {
                                let mut w = worker_bg.lock().unwrap();
                                w.view.status = st.clone();
                                w.view.output_preview = truncate_preview(&tail, 400);
                            }
                            notify_worker_completed(
                                &app_bg,
                                &pid_bg,
                                &session_bg,
                                spawn_epoch,
                                WorkerCompletionEvent {
                                    worker_id: wid_bg,
                                    template_name: tpl_bg,
                                    driver: "pty".to_string(),
                                    status: st,
                                    output: tail,
                                },
                            );
                        }
                    });
                    serde_json::to_string_pretty(&json!({
                        "worker_id": worker_id,
                        "status": "running",
                        "async": true,
                    }))
                    .unwrap_or_default()
                }
            } else {
                "Worker has no active channel.".to_string()
            }
        }

        "stop_worker" => {
            let worker_id = call
                .arguments
                .get("worker_id")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            match stop_worker_internal(app, project_id, worker_id) {
                Ok(()) => format!("Worker '{worker_id}' stopped."),
                Err(e) => format!("Error stopping worker '{worker_id}': {e}"),
            }
        }

        other => format!("Unknown tool: {other}"),
    }
}

fn stop_worker_internal(app: &AppHandle, project_id: &str, worker_id: &str) -> Result<(), String> {
    let session_arc = project_session(project_id);
    let worker_arc = {
        let mut guard = session_arc.lock().unwrap();
        guard
            .workers
            .remove(worker_id)
            .ok_or_else(|| format!("Unknown worker '{worker_id}'"))?
    };

    let (acp_opt, pty_sid, cancel_flag) = {
        let mut w = worker_arc.lock().unwrap();
        w.view.status = "stopped".to_string();
        (w.acp.clone(), w.view.pty_session_id.clone(), w.cancel_flag.clone())
    };
    cancel_flag.store(true, Ordering::Relaxed);
    if let Some(acp) = acp_opt {
        acp.stop();
    }
    if let Some(sid) = pty_sid {
        let pty_state = app.state::<PtyState>();
        let _ = close_pty_session_by_id(pty_state.inner(), &sid);
    }
    emit_state(app, project_id, &session_arc);
    Ok(())
}

// ─── Leader ACP Permission & Stream Event Helpers ────────────────────────────

fn is_loom_internal_mcp_tool(tool_name: &str, title: &str) -> bool {
    let combined = format!("{tool_name} {title}").to_lowercase();
    combined.contains("loom-orchestrator")
        || [
            "list_registered_agents",
            "dispatch_agent",
            "get_worker_status",
            "send_to_worker",
            "stop_worker",
        ]
        .iter()
        .any(|k| combined.contains(k))
}

fn pick_allow_option(req: &AcpPermissionRequest, prefer_always: bool) -> Option<String> {
    if prefer_always {
        if let Some(opt) = req.options.iter().find(|o| o.kind == "allow_always") {
            return Some(opt.option_id.clone());
        }
    }
    req.options
        .iter()
        .find(|o| o.kind == "allow_once" || o.kind == "allow_always")
        .map(|o| o.option_id.clone())
}

fn apply_leader_stream_event(
    guard: &mut ProjectOrchestratorSession,
    ev: AcpStreamEvent,
) -> bool {
    match ev {
        AcpStreamEvent::ThoughtChunk(_) => {
            let changed = !guard.thinking;
            guard.thinking = true;
            changed
        }
        AcpStreamEvent::MessageChunk(chunk) => {
            if chunk.is_empty() {
                return false;
            }
            guard.thinking = false;
            let can_append = guard
                .ui_messages
                .last()
                .map(|m| m.role == "assistant" && m.tool_calls.is_empty())
                .unwrap_or(false);
            if can_append {
                if let Some(last) = guard.ui_messages.last_mut() {
                    last.content.push_str(&chunk);
                }
            } else {
                guard.ui_messages.push(LoomAgentUiMessage {
                    id: next_uid("msg"),
                    role: "assistant".to_string(),
                    content: chunk,
                    tool_calls: vec![],
                    tool_name: None,
                    tool_call_id: None,
                    timestamp_ms: now_ms(),
                });
            }
            true
        }
        AcpStreamEvent::ToolCall {
            id,
            name,
            title,
            status: _,
            input,
        } => {
            guard.thinking = false;
            let call_id = if id.is_empty() { next_uid("tc") } else { id };
            let display_name = if !title.trim().is_empty() {
                title
            } else {
                name
            };

            let can_attach = guard
                .ui_messages
                .last()
                .map(|m| m.role == "assistant")
                .unwrap_or(false);
            if can_attach {
                if let Some(last) = guard.ui_messages.last_mut() {
                    if let Some(existing) =
                        last.tool_calls.iter_mut().find(|tc| tc.id == call_id)
                    {
                        existing.name = display_name;
                        if !input.is_null() {
                            existing.arguments = input;
                        }
                    } else {
                        last.tool_calls.push(LoomAgentToolCall {
                            id: call_id,
                            name: display_name,
                            arguments: input,
                        });
                    }
                }
            } else {
                guard.ui_messages.push(LoomAgentUiMessage {
                    id: next_uid("msg"),
                    role: "assistant".to_string(),
                    content: String::new(),
                    tool_calls: vec![LoomAgentToolCall {
                        id: call_id,
                        name: display_name,
                        arguments: input,
                    }],
                    tool_name: None,
                    tool_call_id: None,
                    timestamp_ms: now_ms(),
                });
            }
            true
        }
        AcpStreamEvent::ToolCallUpdate {
            id,
            status,
            title,
            output,
        } => {
            guard.thinking = false;
            let call_id = if id.is_empty() {
                return false;
            } else {
                id
            };

            if let Some(new_title) = title.filter(|t| !t.trim().is_empty()) {
                for msg in guard.ui_messages.iter_mut().rev() {
                    if let Some(tc) = msg.tool_calls.iter_mut().find(|c| c.id == call_id) {
                        tc.name = new_title.clone();
                        break;
                    }
                }
            }

            let is_err_status = matches!(status.as_deref(), Some("error") | Some("failed"));
            if output.is_none() && !is_err_status {
                return false;
            }

            let mut out_text = output.unwrap_or_default();
            if is_err_status
                && !out_text.trim().is_empty()
                && !out_text.trim().starts_with("Error")
                && !out_text.trim().starts_with("Failed")
            {
                out_text = format!("Error: {out_text}");
            } else if is_err_status && out_text.trim().is_empty() {
                out_text = "Failed".to_string();
            }

            if let Some(existing) = guard
                .ui_messages
                .iter_mut()
                .rev()
                .find(|m| m.role == "tool" && m.tool_call_id.as_deref() == Some(&call_id))
            {
                existing.content = out_text;
            } else {
                guard.ui_messages.push(LoomAgentUiMessage {
                    id: next_uid("msg"),
                    role: "tool".to_string(),
                    content: out_text,
                    tool_calls: vec![],
                    tool_name: None,
                    tool_call_id: Some(call_id),
                    timestamp_ms: now_ms(),
                });
            }
            true
        }
    }
}

// ─── Tauri Commands ───────────────────────────────────────────────────────────

#[tauri::command]
pub fn get_loom_agent_config() -> Result<LoomAgentConfig, String> {
    cstore::get_loom_agent_config().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn save_loom_agent_config(config: LoomAgentConfig) -> Result<LoomAgentConfig, String> {
    let saved = cstore::save_loom_agent_config(config).map_err(|e| e.to_string())?;
    // Reset cached idle leader handles across sessions when leader_ref changes
    if let Some(map_lock) = PROJECT_SESSIONS.get() {
        let map = map_lock.lock().unwrap();
        for session_arc in map.values() {
            let mut guard = session_arc.lock().unwrap();
            if !guard.running && guard.active_leader_ref != saved.leader_ref {
                if let Some(old_leader) = guard.leader_acp.take() {
                    std::thread::spawn(move || old_leader.stop());
                }
                guard.active_leader_ref.clear();
                guard.session_brief_sent = false;
            }
        }
    }
    Ok(saved)
}

#[tauri::command]
pub fn list_loom_agent_leaders() -> Result<Vec<LeaderCandidate>, String> {
    list_leader_candidates().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_loom_agent_state(project_id: String) -> LoomAgentStateSnapshot {
    let session_arc = project_session(&project_id);
    let guard = session_arc.lock().unwrap();
    snapshot_of(&project_id, &guard)
}

#[tauri::command]
pub fn resolve_loom_agent_permission(
    app: AppHandle,
    project_id: String,
    request_id: String,
    decision: String, // "allow_once" | "allow_always" | "reject"
    option_id: Option<String>,
) -> Result<(), String> {
    let session_arc = project_session(&project_id);
    let waiter = {
        let mut guard = session_arc.lock().unwrap();
        let matches = guard
            .pending_permission
            .as_ref()
            .map(|p| p.view.request_id == request_id)
            .unwrap_or(false);
        if !matches {
            return Err("Permission request is no longer active".to_string());
        }
        let popped = guard.pending_permission.take().unwrap();
        if decision == "allow_always" {
            guard.auto_approved_tools.insert(popped.view.tool_name.clone());
        }
        popped
    };

    let reply = if decision == "reject" || decision == "cancelled" {
        AcpPermissionReply::Cancelled
    } else if let Some(oid) = option_id.filter(|s| !s.is_empty()) {
        AcpPermissionReply::Selected(oid)
    } else {
        let preferred = if decision == "allow_always" {
            "allow_always"
        } else {
            "allow_once"
        };
        waiter
            .view
            .options
            .iter()
            .find(|o| o.kind == preferred)
            .or_else(|| {
                waiter
                    .view
                    .options
                    .iter()
                    .find(|o| o.kind == "allow_once" || o.kind == "allow_always")
            })
            .map(|o| AcpPermissionReply::Selected(o.option_id.clone()))
            .unwrap_or(AcpPermissionReply::Cancelled)
    };

    let _ = waiter.tx.send(reply);
    emit_state(&app, &project_id, &session_arc);
    Ok(())
}

#[tauri::command]
pub fn cancel_loom_agent_run(app: AppHandle, project_id: String) -> Result<(), String> {
    let session_arc = project_session(&project_id);
    let (worker_ids, leader_opt, pending_opt) = {
        let mut guard = session_arc.lock().unwrap();
        guard.auto_wakeup_epoch = guard.auto_wakeup_epoch.wrapping_add(1);
        guard.pending_worker_events.clear();
        guard.cancel_flag.store(true, Ordering::Relaxed);
        let wids = guard.workers.keys().cloned().collect::<Vec<_>>();
        let leader = guard.leader_acp.clone();
        let pending = guard.pending_permission.take();
        (wids, leader, pending)
    };
    if let Some(p) = pending_opt {
        let _ = p.tx.send(AcpPermissionReply::Cancelled);
    }
    if let Some(leader) = leader_opt {
        leader.send_cancel();
    }
    for wid in worker_ids {
        let _ = stop_worker_internal(&app, &project_id, &wid);
    }
    emit_state(&app, &project_id, &session_arc);
    Ok(())
}

#[tauri::command]
pub fn stop_loom_agent_worker(
    app: AppHandle,
    project_id: String,
    worker_id: String,
) -> Result<(), String> {
    stop_worker_internal(&app, &project_id, &worker_id)
}

#[tauri::command]
pub fn clear_loom_agent_session(app: AppHandle, project_id: String) -> Result<(), String> {
    let session_arc = project_session(&project_id);
    let (was_running, worker_ids, old_leader) = {
        let mut guard = session_arc.lock().unwrap();
        if guard.running {
            return Err("Loom Agent is currently running; cancel first before clearing".to_string());
        }
        guard.auto_wakeup_epoch = guard.auto_wakeup_epoch.wrapping_add(1);
        guard.pending_worker_events.clear();
        (
            guard.running,
            guard.workers.keys().cloned().collect::<Vec<_>>(),
            guard.leader_acp.take(),
        )
    };
    let _ = was_running;
    if let Some(leader) = old_leader {
        leader.stop();
    }
    for wid in worker_ids {
        let _ = stop_worker_internal(&app, &project_id, &wid);
    }
    {
        let mut guard = session_arc.lock().unwrap();
        guard.ui_messages.clear();
        guard.workers.clear();
        guard.active_leader_ref.clear();
        guard.session_brief_sent = false;
        guard.pending_permission = None;
        guard.thinking = false;
        guard.pending_worker_events.clear();
    }
    emit_state(&app, &project_id, &session_arc);
    Ok(())
}

#[tauri::command]
pub fn run_loom_agent_task(
    app: AppHandle,
    project_id: String,
    prompt: String,
) -> Result<(), String> {
    let trimmed_prompt = prompt.trim().to_string();
    if trimmed_prompt.is_empty() {
        return Err("Prompt cannot be empty".to_string());
    }

    let config = cstore::get_loom_agent_config().map_err(|e| e.to_string())?;
    let leader_ref = config.leader_ref.trim().to_string();
    if leader_ref.is_empty() {
        return Err("Please select an ACP Leader Agent first".to_string());
    }

    let resolved_leader = cstore::resolve_template_execution(&project_id, &leader_ref)
        .map_err(|e| format!("Failed to resolve leader '{leader_ref}': {e}"))?;
    let acp_args = resolve_acp_args(
        &resolved_leader.tool.name,
        &resolved_leader.tool.path,
        &resolved_leader.args,
    )
    .ok_or_else(|| {
        format!(
            "Selected agent '{}' does not support ACP mode",
            resolved_leader.display_name
        )
    })?;

    let project = cstore::get_projects()
        .map_err(|e| e.to_string())?
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| format!("Project not found: {project_id}"))?;

    let bridge_info = ensure_mcp_bridge_server(&app)?;
    let mcp_spec = build_mcp_server_spec(&bridge_info.endpoint, &project_id, &bridge_info.token)?;

    let session_arc = project_session(&project_id);
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let (run_epoch, leftover_events) = {
        let mut guard = session_arc.lock().unwrap();
        if guard.running {
            return Err("Loom Agent is already running in this project".to_string());
        }
        guard.running = true;
        guard.thinking = true;
        guard.cancel_flag = cancel_flag.clone();
        let leftover = std::mem::take(&mut guard.pending_worker_events);
        guard.ui_messages.push(LoomAgentUiMessage {
            id: next_uid("msg"),
            role: "user".to_string(),
            content: trimmed_prompt.clone(),
            tool_calls: vec![],
            tool_name: None,
            tool_call_id: None,
            timestamp_ms: now_ms(),
        });
        (guard.auto_wakeup_epoch, leftover)
    };
    emit_state(&app, &project_id, &session_arc);

    std::thread::spawn(move || {
        // Reuse live leader ACP session if same leader_ref, else spawn fresh with Loom MCP bridge
        let (existing_handle, needs_respawn) = {
            let mut guard = session_arc.lock().unwrap();
            let same_ref = guard.active_leader_ref == leader_ref;
            let alive = guard
                .leader_acp
                .as_ref()
                .map(|h| h.is_alive())
                .unwrap_or(false);
            if same_ref && alive {
                (guard.leader_acp.clone(), false)
            } else {
                if let Some(old) = guard.leader_acp.take() {
                    std::thread::spawn(move || old.stop());
                }
                guard.session_brief_sent = false;
                (None, true)
            }
        };

        let leader_handle = if !needs_respawn {
            existing_handle.unwrap()
        } else {
            let cmd_str = resolved_leader.tool.path.to_string_lossy().to_string();
            let launch_hints = extract_acp_launch_hints(&resolved_leader.args, &resolved_leader.env);
            match AcpSessionHandle::spawn_and_init_with_options(
                &cmd_str,
                &acp_args,
                &resolved_leader.env,
                &project.root_path,
                &[mcp_spec],
                &launch_hints,
                Duration::from_secs(45),
            ) {
                Ok(h) => {
                    let mut guard = session_arc.lock().unwrap();
                    guard.leader_acp = Some(h.clone());
                    guard.active_leader_ref = leader_ref.clone();
                    guard.session_brief_sent = false;
                    h
                }
                Err(e) => {
                    let err_str = OrchestratorError::AcpFailed(e).to_string();
                    let mut guard = session_arc.lock().unwrap();
                    guard.running = false;
                    guard.thinking = false;
                    guard.ui_messages.push(LoomAgentUiMessage {
                        id: next_uid("msg"),
                        role: "error".to_string(),
                        content: err_str,
                        tool_calls: vec![],
                        tool_name: None,
                        tool_call_id: None,
                        timestamp_ms: now_ms(),
                    });
                    drop(guard);
                    emit_state(&app, &project_id, &session_arc);
                    return;
                }
            }
        };

        let mut parts = Vec::new();
        {
            let mut guard = session_arc.lock().unwrap();
            if !guard.session_brief_sent {
                guard.session_brief_sent = true;
                parts.push(build_leader_brief(
                    &project.name,
                    &project.root_path.to_string_lossy(),
                    config.system_prompt.as_deref(),
                ));
            }
        }
        if !leftover_events.is_empty() {
            parts.push(format_worker_callback_prompt(&leftover_events));
        }
        parts.push(format!("[User Request]\n{trimmed_prompt}"));
        let full_prompt = parts.join("\n\n");

        run_leader_prompt_loop_blocking(
            app,
            project_id,
            session_arc,
            leader_handle,
            full_prompt,
            cancel_flag,
            run_epoch,
        );
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_worker_handle(id: &str, status: &str, created_at_ms: u64) -> Arc<Mutex<WorkerRuntime>> {
        Arc::new(Mutex::new(WorkerRuntime {
            view: LoomAgentWorkerView {
                worker_id: id.to_string(),
                project_id: "p1".to_string(),
                template_name: id.to_string(),
                cli_name: "codex".to_string(),
                driver: "acp".to_string(),
                pty_session_id: None,
                status: status.to_string(),
                read_only: false,
                output_preview: String::new(),
                created_at_ms,
            },
            acp: None,
            cwd: PathBuf::from("."),
            agent_type: None,
            cancel_flag: Arc::new(AtomicBool::new(false)),
        }))
    }

    #[test]
    fn test_snapshot_excludes_stopped_workers() {
        let mut session = ProjectOrchestratorSession::default();
        session.workers.insert("w_run".to_string(), make_worker_handle("w_run", "running", 10));
        session.workers.insert("w_stop".to_string(), make_worker_handle("w_stop", "stopped", 20));
        session.workers.insert("w_wait".to_string(), make_worker_handle("w_wait", "waiting", 30));

        let snap = snapshot_of("p1", &session);
        let ids: Vec<&str> = snap.workers.iter().map(|w| w.worker_id.as_str()).collect();
        assert_eq!(ids, vec!["w_run", "w_wait"]);
    }

    #[test]
    fn test_pty_ready_detection_distinguishes_splash_from_prompt() {
        let splash = "Starting\n ZCode…\n Press\n Ctrl+C\n to\n cancel";
        assert!(is_pty_startup_splash(splash));
        assert!(!has_pty_ready_marker(splash, Some("zcode")));

        let ready = "╭─ ◆ ZCODE v4.1.2-52\n│ Ask a task about this workspace\n╰─ /help commands · /status details\n ◈ loom/MiniMax-M3.1-Flash ─ ◉ guarded ─ session 0 tokens";
        assert!(has_pty_ready_marker(ready, Some("zcode")));
        assert_eq!(
            normalize_pty_prompt_input("Read Cargo.toml\n\n  Reply concisely.\r\n"),
            "Read Cargo.toml Reply concisely."
        );
    }

    #[test]
    fn test_apply_leader_stream_event_merges_chunks_and_tools() {
        let mut session = ProjectOrchestratorSession::default();
        assert!(apply_leader_stream_event(
            &mut session,
            AcpStreamEvent::MessageChunk("Hello ".into())
        ));
        assert!(apply_leader_stream_event(
            &mut session,
            AcpStreamEvent::MessageChunk("world".into())
        ));
        assert_eq!(session.ui_messages.len(), 1);
        assert_eq!(session.ui_messages[0].content, "Hello world");

        assert!(apply_leader_stream_event(
            &mut session,
            AcpStreamEvent::ToolCall {
                id: "tc1".into(),
                name: "dispatch_agent".into(),
                title: "dispatch_agent".into(),
                status: "in_progress".into(),
                input: json!({"template": "codex"}),
            }
        ));
        assert_eq!(session.ui_messages[0].tool_calls.len(), 1);

        assert!(apply_leader_stream_event(
            &mut session,
            AcpStreamEvent::ToolCallUpdate {
                id: "tc1".into(),
                status: Some("completed".into()),
                title: None,
                output: Some("{\"status\":\"waiting\"}".into()),
            }
        ));
        assert_eq!(session.ui_messages.len(), 2);
        assert_eq!(session.ui_messages[1].role, "tool");
        assert_eq!(session.ui_messages[1].tool_call_id.as_deref(), Some("tc1"));

        // Follow-up text after tool calls becomes a new clean paragraph message
        assert!(apply_leader_stream_event(
            &mut session,
            AcpStreamEvent::MessageChunk("Done!".into())
        ));
        assert_eq!(session.ui_messages.len(), 3);
        assert_eq!(session.ui_messages[2].content, "Done!");
    }

    #[test]
    fn test_enqueue_worker_completion_handles_busy_cancelled_and_stopped_states() {
        let mut session = ProjectOrchestratorSession::default();
        session
            .workers
            .insert("w1".to_string(), make_worker_handle("w1", "waiting", 10));
        session
            .workers
            .insert("w2".to_string(), make_worker_handle("w2", "completed", 20));

        // 1. Busy session queues event without double-spawning
        session.running = true;
        let out_busy = enqueue_worker_completion_in_session(
            &mut session,
            0,
            WorkerCompletionEvent {
                worker_id: "w1".to_string(),
                template_name: "mcode".to_string(),
                driver: "pty".to_string(),
                status: "waiting".to_string(),
                output: "checked Cargo.toml".to_string(),
            },
        );
        assert!(matches!(out_busy, EnqueueCompletionOutcome::QueuedWhileBusy));
        assert_eq!(session.pending_worker_events.len(), 1);

        // 2. Stale epoch (after cancel/clear) ignores late completion events
        session.auto_wakeup_epoch = 1;
        let out_stale = enqueue_worker_completion_in_session(
            &mut session,
            0,
            WorkerCompletionEvent {
                worker_id: "w2".to_string(),
                template_name: "opencode".to_string(),
                driver: "acp".to_string(),
                status: "completed".to_string(),
                output: "late".to_string(),
            },
        );
        assert!(matches!(out_stale, EnqueueCompletionOutcome::Ignored));

        // 3. Removed/stopped worker ignores completion events
        let out_stopped = enqueue_worker_completion_in_session(
            &mut session,
            1,
            WorkerCompletionEvent {
                worker_id: "w_removed".to_string(),
                template_name: "codex".to_string(),
                driver: "pty".to_string(),
                status: "completed".to_string(),
                output: "stopped".to_string(),
            },
        );
        assert!(matches!(out_stopped, EnqueueCompletionOutcome::Ignored));

        // 4. Formatting produces clean UI notice and structured callback prompt
        let notice = format_worker_callback_ui_notice(&session.pending_worker_events);
        assert!(notice.contains("mcode (w1) 已完成"));
        let cb_prompt = format_worker_callback_prompt(&session.pending_worker_events);
        assert!(cb_prompt.contains("[Loom Worker Callback]"));
        assert!(cb_prompt.contains("checked Cargo.toml"));
    }
}
