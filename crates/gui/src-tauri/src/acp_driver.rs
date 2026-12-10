use loom_core::agent_config::resolve_scoop_shim;
pub use loom_core::orchestrator::resolve_acp_args;
use loom_core::storage::expand_env_vars;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use crate::pty::assign_std_child_to_job;

#[derive(Debug, Clone)]
pub struct AcpMcpServerSpec {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AcpLaunchHints {
    pub desired_model: Option<String>,
    pub prefer_gemini_api_key: bool,
}

fn read_settings_hints_from_file(path: &Path) -> (Option<String>, bool) {
    let Ok(content) = std::fs::read_to_string(path) else {
        return (None, false);
    };
    let Ok(val) = serde_json::from_str::<Value>(&content) else {
        return (None, false);
    };
    let model = val
        .get("model")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let is_gemini_provider = val
        .get("modelProvider")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().eq_ignore_ascii_case("gemini"))
        .unwrap_or(false);
    (model, is_gemini_provider)
}

/// Inspect original template args (including `--settings` / `--model`) and env vars
/// so ACP handshake can select the intended Gemini API auth method and model option via ACP RPC.
pub fn extract_acp_launch_hints(raw_args: &[String], env: &HashMap<String, String>) -> AcpLaunchHints {
    let mut cli_model: Option<String> = None;
    let mut settings_path: Option<String> = None;

    let mut i = 0;
    while i < raw_args.len() {
        let trimmed = raw_args[i].trim();
        if let Some(val) = trimmed
            .strip_prefix("--model=")
            .or_else(|| trimmed.strip_prefix("-m="))
        {
            let v = val.trim();
            if !v.is_empty() {
                cli_model = Some(v.to_string());
            }
        } else if matches!(trimmed, "--model" | "-m") {
            if let Some(next) = raw_args.get(i + 1).map(|s| s.trim()).filter(|s| !s.starts_with('-')) {
                if !next.is_empty() {
                    cli_model = Some(next.to_string());
                }
                i += 2;
                continue;
            }
        } else if let Some(val) = trimmed.strip_prefix("--settings=") {
            let v = val.trim();
            if !v.is_empty() {
                settings_path = Some(v.to_string());
            }
        } else if trimmed == "--settings" {
            if let Some(next) = raw_args.get(i + 1).map(|s| s.trim()).filter(|s| !s.starts_with('-')) {
                if !next.is_empty() {
                    settings_path = Some(next.to_string());
                }
                i += 2;
                continue;
            }
        }
        i += 1;
    }

    let (settings_model, settings_gemini_provider) = settings_path
        .map(|p| expand_env_vars(&p, env))
        .map(|p| read_settings_hints_from_file(Path::new(&p)))
        .unwrap_or((None, false));

    let env_model = env
        .get("GEMINI_MODEL")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let has_gemini_key = env
        .get("GEMINI_API_KEY")
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let has_gemini_base = env
        .get("GOOGLE_GEMINI_BASE_URL")
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    AcpLaunchHints {
        desired_model: cli_model.or(settings_model).or(env_model),
        prefer_gemini_api_key: has_gemini_key && (settings_gemini_provider || has_gemini_base),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum AcpStreamEvent {
    MessageChunk(String),
    ThoughtChunk(String),
    ToolCall {
        id: String,
        name: String,
        title: String,
        status: String,
        input: Value,
    },
    ToolCallUpdate {
        id: String,
        status: Option<String>,
        title: Option<String>,
        output: Option<String>,
    },
}

#[derive(Debug, Clone)]
pub struct AcpPermissionOption {
    pub option_id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone)]
pub struct AcpPermissionRequest {
    pub tool_name: String,
    pub title: String,
    pub description: String,
    pub options: Vec<AcpPermissionOption>,
}

#[derive(Debug, Clone)]
pub enum AcpPermissionReply {
    Selected(String),
    Cancelled,
}

#[derive(Debug)]
enum AcpEvent {
    Line(Value),
    Eof,
}

pub struct AcpSessionHandle {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    rx: Mutex<mpsc::Receiver<AcpEvent>>,
    stderr_lines: Arc<Mutex<Vec<String>>>,
    next_id: AtomicI64,
    session_id: Mutex<Option<String>>,
    stopped: AtomicBool,
}

impl AcpSessionHandle {
    pub fn spawn_and_init_with_options(
        command: &str,
        acp_args: &[String],
        env: &HashMap<String, String>,
        cwd: &Path,
        mcp_servers: &[AcpMcpServerSpec],
        hints: &AcpLaunchHints,
        timeout: Duration,
    ) -> Result<Arc<Self>, String> {
        let resolved_cmd = resolve_scoop_shim(command);
        let mut merged_envs: HashMap<String, String> = std::env::vars().collect();
        for (k, v) in env {
            merged_envs.insert(k.clone(), v.clone());
        }
        let expanded_args: Vec<String> = acp_args
            .iter()
            .map(|a| expand_env_vars(a, &merged_envs))
            .collect();

        #[cfg(target_os = "windows")]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let lower = resolved_cmd.to_lowercase();
            let mut c = if lower.ends_with(".cmd") || lower.ends_with(".bat") {
                let mut wrapper = Command::new("cmd");
                wrapper.arg("/C").arg(&resolved_cmd);
                wrapper
            } else {
                Command::new(&resolved_cmd)
            };
            c.creation_flags(CREATE_NO_WINDOW);
            c
        };

        #[cfg(not(target_os = "windows"))]
        let mut cmd = Command::new(&resolved_cmd);

        cmd.args(&expanded_args)
            .current_dir(cwd)
            .envs(&merged_envs)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn ACP process '{resolved_cmd}': {e}"))?;
        assign_std_child_to_job(&child);

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "ACP child missing stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "ACP child missing stdout".to_string())?;
        let stderr_lines = Arc::new(Mutex::new(Vec::<String>::new()));
        if let Some(stderr) = child.stderr.take() {
            let stderr_buf = stderr_lines.clone();
            std::thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line_res in reader.lines() {
                    let Ok(line) = line_res else { break };
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let mut guard = stderr_buf.lock().unwrap();
                    guard.push(trimmed.to_string());
                    if guard.len() > 40 {
                        let excess = guard.len() - 40;
                        guard.drain(0..excess);
                    }
                }
            });
        }

        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line_res in reader.lines() {
                match line_res {
                    Ok(line) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
                            if tx.send(AcpEvent::Line(val)).is_err() {
                                break;
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = tx.send(AcpEvent::Eof);
        });

        let handle = Arc::new(Self {
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(Some(stdin)),
            rx: Mutex::new(rx),
            stderr_lines,
            next_id: AtomicI64::new(1),
            session_id: Mutex::new(None),
            stopped: AtomicBool::new(false),
        });

        if let Err(err) = handle.handshake(cwd, mcp_servers, hints, timeout) {
            handle.stop();
            return Err(err);
        }

        Ok(handle)
    }

    pub fn is_alive(&self) -> bool {
        if self.stopped.load(Ordering::Relaxed) {
            return false;
        }
        let mut guard = self.child.lock().unwrap();
        match guard.as_mut() {
            Some(c) => matches!(c.try_wait(), Ok(None)),
            None => false,
        }
    }

    fn send_json(&self, val: &Value) -> Result<(), String> {
        let mut guard = self.stdin.lock().unwrap();
        let stdin = guard
            .as_mut()
            .ok_or_else(|| "ACP stdin is closed".to_string())?;
        let mut line = serde_json::to_string(val).map_err(|e| e.to_string())?;
        line.push('\n');
        stdin
            .write_all(line.as_bytes())
            .and_then(|_| stdin.flush())
            .map_err(|e| format!("Failed to write ACP stdin: {e}"))
    }

    fn handshake(
        &self,
        cwd: &Path,
        mcp_servers: &[AcpMcpServerSpec],
        hints: &AcpLaunchHints,
        timeout: Duration,
    ) -> Result<(), String> {
        let init_id = self.next_id.fetch_add(1, Ordering::SeqCst);
        self.send_json(&json!({
            "jsonrpc": "2.0",
            "id": init_id,
            "method": "initialize",
            "params": {
                "protocolVersion": 1,
                "clientCapabilities": {},
                "clientInfo": {
                    "name": "loom-orchestrator",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }
        }))?;

        let deadline = Instant::now() + timeout.min(Duration::from_secs(30));
        let mut noop_ev = |_: AcpStreamEvent| {};
        let mut reject_perm = |_: AcpPermissionRequest| AcpPermissionReply::Cancelled;
        let init_resp = self.wait_for_response(
            init_id,
            None,
            deadline,
            &AtomicBool::new(false),
            &mut noop_ev,
            &mut reject_perm,
        )?;

        let supports_gemini_api_key_auth = init_resp
            .get("authMethods")
            .and_then(|v| v.as_array())
            .map(|arr| {
                arr.iter().any(|m| {
                    m.get("id")
                        .and_then(|id| id.as_str())
                        .is_some_and(|s| s == "gemini-api-key")
                })
            })
            .unwrap_or(false);

        if hints.prefer_gemini_api_key && supports_gemini_api_key_auth {
            let auth_id = self.next_id.fetch_add(1, Ordering::SeqCst);
            let _ = self.send_json(&json!({
                "jsonrpc": "2.0",
                "id": auth_id,
                "method": "authenticate",
                "params": {
                    "methodId": "gemini-api-key"
                }
            }));
            if let Err(err) = self.wait_for_response(
                auth_id,
                None,
                deadline,
                &AtomicBool::new(false),
                &mut noop_ev,
                &mut reject_perm,
            ) {
                eprintln!("[ACP] authenticate(gemini-api-key) warning: {err}");
            }
        }

        let mcp_json: Vec<Value> = mcp_servers
            .iter()
            .map(|srv| {
                let env_arr: Vec<Value> = srv
                    .env
                    .iter()
                    .map(|(k, v)| json!({ "name": k, "value": v }))
                    .collect();
                json!({
                    "name": srv.name,
                    "command": srv.command,
                    "args": srv.args,
                    "env": env_arr,
                })
            })
            .collect();

        let send_session_new = || -> Result<Value, String> {
            let session_req_id = self.next_id.fetch_add(1, Ordering::SeqCst);
            self.send_json(&json!({
                "jsonrpc": "2.0",
                "id": session_req_id,
                "method": "session/new",
                "params": {
                    "cwd": cwd.to_string_lossy().to_string(),
                    "mcpServers": mcp_json,
                }
            }))?;

            let mut ev_cb = |_: AcpStreamEvent| {};
            let mut perm_cb = |_: AcpPermissionRequest| AcpPermissionReply::Cancelled;
            self.wait_for_response(
                session_req_id,
                None,
                deadline,
                &AtomicBool::new(false),
                &mut ev_cb,
                &mut perm_cb,
            )
        };

        let resp = match send_session_new() {
            Ok(v) => v,
            Err(err)
                if supports_gemini_api_key_auth
                    && !hints.prefer_gemini_api_key
                    && err.to_lowercase().contains("auth") =>
            {
                let auth_id = self.next_id.fetch_add(1, Ordering::SeqCst);
                self.send_json(&json!({
                    "jsonrpc": "2.0",
                    "id": auth_id,
                    "method": "authenticate",
                    "params": { "methodId": "gemini-api-key" }
                }))?;
                self.wait_for_response(
                    auth_id,
                    None,
                    deadline,
                    &AtomicBool::new(false),
                    &mut noop_ev,
                    &mut reject_perm,
                )?;
                send_session_new()?
            }
            Err(err) => return Err(err),
        };

        let sid = resp
            .get("sessionId")
            .and_then(|v| v.as_str())
            .ok_or_else(|| format!("ACP session/new missing sessionId: {resp}"))?
            .to_string();
        *self.session_id.lock().unwrap() = Some(sid.clone());

        if let Some(target_model) = hints.desired_model.as_deref() {
            self.apply_desired_model(&sid, &resp, target_model, deadline);
        }

        Ok(())
    }

    fn apply_desired_model(
        &self,
        sid: &str,
        session_new_resp: &Value,
        target_model: &str,
        deadline: Instant,
    ) {
        let mut noop_ev = |_: AcpStreamEvent| {};
        let mut reject_perm = |_: AcpPermissionRequest| AcpPermissionReply::Cancelled;

        if let Some((config_id, value)) =
            resolve_model_config_option(session_new_resp, target_model)
        {
            let req_id = self.next_id.fetch_add(1, Ordering::SeqCst);
            if self
                .send_json(&json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": "session/set_config_option",
                    "params": {
                        "sessionId": sid,
                        "configId": config_id,
                        "value": value,
                    }
                }))
                .is_ok()
            {
                if let Err(err) = self.wait_for_response(
                    req_id,
                    None,
                    deadline,
                    &AtomicBool::new(false),
                    &mut noop_ev,
                    &mut reject_perm,
                ) {
                    eprintln!("[ACP] session/set_config_option({config_id}={value}) warning: {err}");
                }
            }
            return;
        }

        if let Some(model_id) = resolve_legacy_model_id(session_new_resp, target_model) {
            let req_id = self.next_id.fetch_add(1, Ordering::SeqCst);
            if self
                .send_json(&json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": "session/set_model",
                    "params": {
                        "sessionId": sid,
                        "modelId": model_id,
                    }
                }))
                .is_ok()
            {
                if let Err(err) = self.wait_for_response(
                    req_id,
                    None,
                    deadline,
                    &AtomicBool::new(false),
                    &mut noop_ev,
                    &mut reject_perm,
                ) {
                    eprintln!("[ACP] session/set_model({model_id}) warning: {err}");
                }
            }
        }
    }

    pub fn run_prompt(
        &self,
        prompt: &str,
        timeout: Duration,
        cancel_flag: &AtomicBool,
    ) -> Result<String, String> {
        let mut output = String::new();
        self.run_prompt_streaming(
            prompt,
            Some(timeout),
            cancel_flag,
            |ev| {
                if let AcpStreamEvent::MessageChunk(chunk) = ev {
                    output.push_str(&chunk);
                }
            },
            |_req| AcpPermissionReply::Cancelled,
        )?;
        Ok(output.trim().to_string())
    }

    pub fn run_prompt_streaming<FEv, FPerm>(
        &self,
        prompt: &str,
        timeout: Option<Duration>,
        cancel_flag: &AtomicBool,
        mut on_event: FEv,
        mut on_permission: FPerm,
    ) -> Result<Value, String>
    where
        FEv: FnMut(AcpStreamEvent),
        FPerm: FnMut(AcpPermissionRequest) -> AcpPermissionReply,
    {
        if self.stopped.load(Ordering::Relaxed) {
            return Err("ACP session is stopped".to_string());
        }
        let sid = self
            .session_id
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "ACP session not initialized".to_string())?;

        let req_id = self.next_id.fetch_add(1, Ordering::SeqCst);
        self.send_json(&json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "session/prompt",
            "params": {
                "sessionId": sid,
                "prompt": [{
                    "type": "text",
                    "text": prompt,
                }]
            }
        }))?;

        let deadline = timeout
            .map(|d| Instant::now() + d)
            .unwrap_or_else(|| Instant::now() + Duration::from_secs(86_400));
        self.wait_for_response(
            req_id,
            Some(&sid),
            deadline,
            cancel_flag,
            &mut on_event,
            &mut on_permission,
        )
    }

    pub fn send_cancel(&self) {
        if self.stopped.load(Ordering::Relaxed) {
            return;
        }
        let sid = self.session_id.lock().unwrap().clone();
        if let Some(sid) = sid {
            let _ = self.send_json(&json!({
                "jsonrpc": "2.0",
                "method": "session/cancel",
                "params": { "sessionId": sid }
            }));
        }
    }

    fn wait_for_response<FEv, FPerm>(
        &self,
        expected_id: i64,
        active_sid: Option<&str>,
        deadline: Instant,
        cancel_flag: &AtomicBool,
        on_event: &mut FEv,
        on_permission: &mut FPerm,
    ) -> Result<Value, String>
    where
        FEv: FnMut(AcpStreamEvent),
        FPerm: FnMut(AcpPermissionRequest) -> AcpPermissionReply,
    {
        let rx = self.rx.lock().unwrap();
        let mut cancel_sent_at: Option<Instant> = None;

        loop {
            if self.stopped.load(Ordering::Relaxed) {
                return Err("ACP execution stopped".to_string());
            }
            if cancel_flag.load(Ordering::Relaxed) {
                if let Some(sent_at) = cancel_sent_at {
                    if sent_at.elapsed() >= Duration::from_millis(1200) {
                        return Err("ACP execution cancelled".to_string());
                    }
                } else {
                    if let Some(sid) = active_sid {
                        let _ = self.send_json(&json!({
                            "jsonrpc": "2.0",
                            "method": "session/cancel",
                            "params": { "sessionId": sid }
                        }));
                    }
                    cancel_sent_at = Some(Instant::now());
                }
            }

            let now = Instant::now();
            if now >= deadline {
                return Err("ACP request timed out".to_string());
            }
            let wait_slice = (deadline - now).min(Duration::from_millis(200));
            match rx.recv_timeout(wait_slice) {
                Ok(AcpEvent::Eof) => {
                    // Give stderr reader a tiny slice to flush final diagnostic lines
                    std::thread::sleep(Duration::from_millis(40));
                    let stderr_tail = {
                        let guard = self.stderr_lines.lock().unwrap();
                        if guard.is_empty() {
                            String::new()
                        } else {
                            let start = guard.len().saturating_sub(6);
                            guard[start..].join(" | ")
                        }
                    };
                    if stderr_tail.is_empty() {
                        return Err("ACP process exited before completing response".to_string());
                    }
                    return Err(format!(
                        "ACP process exited before completing response (stderr: {stderr_tail})"
                    ));
                }
                Ok(AcpEvent::Line(msg)) => {
                    if let Some(method) = msg.get("method").and_then(|v| v.as_str()) {
                        self.handle_incoming_rpc(method, &msg, on_event, on_permission);
                        continue;
                    }
                    if msg.get("id").and_then(|v| v.as_i64()) == Some(expected_id) {
                        if cancel_sent_at.is_some() || cancel_flag.load(Ordering::Relaxed) {
                            return Err("ACP execution cancelled".to_string());
                        }
                        if let Some(err) = msg.get("error") {
                            let err_msg = err
                                .get("message")
                                .and_then(|m| m.as_str())
                                .unwrap_or("Unknown ACP error");
                            return Err(format!("ACP error: {err_msg}"));
                        }
                        return Ok(msg.get("result").cloned().unwrap_or(Value::Null));
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("ACP reader channel disconnected".to_string());
                }
            }
        }
    }

    fn handle_incoming_rpc<FEv, FPerm>(
        &self,
        method: &str,
        msg: &Value,
        on_event: &mut FEv,
        on_permission: &mut FPerm,
    ) where
        FEv: FnMut(AcpStreamEvent),
        FPerm: FnMut(AcpPermissionRequest) -> AcpPermissionReply,
    {
        if method == "session/update" {
            if let Some(ev) = parse_acp_session_update(msg.get("params")) {
                on_event(ev);
            }
            return;
        }
        if method == "session/request_permission" {
            if let Some(req_id) = msg.get("id").cloned() {
                let params = msg.get("params").unwrap_or(&Value::Null);
                let tool_name = params
                    .pointer("/toolCall/name")
                    .or_else(|| params.pointer("/toolCall/title"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("tool")
                    .to_string();
                let title = params
                    .pointer("/toolCall/title")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&tool_name)
                    .to_string();
                let description = params
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let options: Vec<AcpPermissionOption> = params
                    .get("options")
                    .and_then(|o| o.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|item| {
                                let option_id = item.get("optionId")?.as_str()?.to_string();
                                let kind = item
                                    .get("kind")
                                    .and_then(|k| k.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let name = item
                                    .get("name")
                                    .and_then(|n| n.as_str())
                                    .unwrap_or(&kind)
                                    .to_string();
                                Some(AcpPermissionOption {
                                    option_id,
                                    name,
                                    kind,
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                let reply = on_permission(AcpPermissionRequest {
                    tool_name,
                    title,
                    description,
                    options,
                });

                let outcome = match reply {
                    AcpPermissionReply::Selected(option_id) => json!({
                        "outcome": "selected",
                        "optionId": option_id,
                    }),
                    AcpPermissionReply::Cancelled => json!({
                        "outcome": "cancelled",
                    }),
                };

                let _ = self.send_json(&json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "result": {
                        "outcome": outcome
                    }
                }));
            }
        }
    }

    pub fn stop(&self) {
        self.stopped.store(true, Ordering::Relaxed);
        *self.stdin.lock().unwrap() = None;
        if let Some(mut child) = self.child.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for AcpSessionHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

fn extract_tool_output_text(update: &Value) -> Option<String> {
    if let Some(raw) = update.get("rawOutput") {
        if let Some(s) = raw.as_str() {
            return Some(s.to_string());
        }
        if !raw.is_null() {
            if let Ok(pretty) = serde_json::to_string_pretty(raw) {
                return Some(pretty);
            }
        }
    }

    if let Some(content) = update.get("content").and_then(|c| c.as_array()) {
        let mut parts = Vec::new();
        for item in content {
            if let Some(t) = item.get("text").and_then(|v| v.as_str()) {
                parts.push(t.to_string());
            } else if let Some(t) = item.pointer("/content/text").and_then(|v| v.as_str()) {
                parts.push(t.to_string());
            }
        }
        if !parts.is_empty() {
            return Some(parts.join("\n"));
        }
    }

    None
}

pub fn parse_acp_session_update(params: Option<&Value>) -> Option<AcpStreamEvent> {
    let update = params?.get("update")?;
    let update_kind = update.get("sessionUpdate").and_then(|v| v.as_str())?;

    match update_kind {
        "agent_message_chunk" => update
            .pointer("/content/text")
            .and_then(|t| t.as_str())
            .map(|s| AcpStreamEvent::MessageChunk(s.to_string())),
        "agent_thought_chunk" => update
            .pointer("/content/text")
            .and_then(|t| t.as_str())
            .map(|s| AcpStreamEvent::ThoughtChunk(s.to_string())),
        "tool_call" => {
            let id = update
                .get("toolCallId")
                .or_else(|| update.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let title = update
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let name = update
                .get("name")
                .or_else(|| update.get("kind"))
                .or_else(|| update.get("title"))
                .and_then(|v| v.as_str())
                .unwrap_or("tool")
                .to_string();
            let status = update
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("in_progress")
                .to_string();
            let input = update
                .get("rawInput")
                .or_else(|| update.get("input"))
                .cloned()
                .unwrap_or_else(|| json!({}));
            Some(AcpStreamEvent::ToolCall {
                id,
                name,
                title,
                status,
                input,
            })
        }
        "tool_call_update" => {
            let id = update
                .get("toolCallId")
                .or_else(|| update.get("id"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let status = update
                .get("status")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let title = update
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let output = extract_tool_output_text(update);
            Some(AcpStreamEvent::ToolCallUpdate {
                id,
                status,
                title,
                output,
            })
        }
        _ => None,
    }
}

fn collect_config_select_options(options_val: Option<&Value>) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    let Some(arr) = options_val.and_then(|v| v.as_array()) else {
        return pairs;
    };
    for item in arr {
        if let Some(sub) = item.get("options").and_then(|v| v.as_array()) {
            for child in sub {
                if let Some(val) = child.get("value").and_then(|v| v.as_str()) {
                    let name = child.get("name").and_then(|v| v.as_str()).unwrap_or(val);
                    pairs.push((val.to_string(), name.to_string()));
                }
            }
        } else if let Some(val) = item.get("value").and_then(|v| v.as_str()) {
            let name = item.get("name").and_then(|v| v.as_str()).unwrap_or(val);
            pairs.push((val.to_string(), name.to_string()));
        }
    }
    pairs
}

fn match_option_pair(pairs: &[(String, String)], target: &str) -> Option<String> {
    let needle = target.trim();
    if needle.is_empty() {
        return None;
    }
    let needle_lower = needle.to_lowercase();
    for (val, _) in pairs {
        if val == needle {
            return Some(val.clone());
        }
    }
    for (val, name) in pairs {
        if val.to_lowercase() == needle_lower || name.to_lowercase() == needle_lower {
            return Some(val.clone());
        }
    }
    for (val, name) in pairs {
        if val.to_lowercase().contains(&needle_lower) || name.to_lowercase().contains(&needle_lower) {
            return Some(val.clone());
        }
    }
    None
}

fn resolve_model_config_option(session_new_resp: &Value, target_model: &str) -> Option<(String, String)> {
    let configs = session_new_resp.get("configOptions")?.as_array()?;
    let opt = configs.iter().find(|c| {
        let cat = c.get("category").and_then(|v| v.as_str()).unwrap_or("");
        let id = c.get("id").and_then(|v| v.as_str()).unwrap_or("");
        cat.eq_ignore_ascii_case("model") || id.eq_ignore_ascii_case("model")
    })?;
    let config_id = opt.get("id")?.as_str()?.to_string();
    let pairs = collect_config_select_options(opt.get("options"));
    let chosen = match_option_pair(&pairs, target_model).unwrap_or_else(|| target_model.to_string());
    Some((config_id, chosen))
}

fn resolve_legacy_model_id(session_new_resp: &Value, target_model: &str) -> Option<String> {
    let models_obj = session_new_resp.get("models")?;
    let mut pairs = Vec::new();
    if let Some(arr) = models_obj.get("availableModels").and_then(|v| v.as_array()) {
        for m in arr {
            if let Some(id) = m.get("modelId").and_then(|v| v.as_str()) {
                let name = m.get("name").and_then(|v| v.as_str()).unwrap_or(id);
                pairs.push((id.to_string(), name.to_string()));
            }
        }
    }
    Some(match_option_pair(&pairs, target_model).unwrap_or_else(|| target_model.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_acp_args() {
        let oc = Path::new("C:\\bin\\opencode.cmd");
        assert_eq!(
            resolve_acp_args("opencode", oc, &[]),
            Some(vec!["acp".to_string()])
        );
        assert_eq!(
            resolve_acp_args("opencode", oc, &["run".to_string()]),
            None
        );
        assert_eq!(
            resolve_acp_args("custom", Path::new("tool.exe"), &["--acp".to_string()]),
            Some(vec!["--acp".to_string()])
        );
        assert_eq!(
            resolve_acp_args("codex", Path::new("codex.exe"), &["--yolo".to_string()]),
            None
        );
    }

    #[test]
    fn test_parse_acp_session_update_events() {
        let msg_payload = json!({
            "sessionId": "s1",
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "hello acp" }
            }
        });
        assert_eq!(
            parse_acp_session_update(Some(&msg_payload)),
            Some(AcpStreamEvent::MessageChunk("hello acp".to_string()))
        );

        let thought_payload = json!({
            "sessionId": "s1",
            "update": {
                "sessionUpdate": "agent_thought_chunk",
                "content": { "type": "text", "text": "thinking..." }
            }
        });
        assert_eq!(
            parse_acp_session_update(Some(&thought_payload)),
            Some(AcpStreamEvent::ThoughtChunk("thinking...".to_string()))
        );

        let tc_payload = json!({
            "sessionId": "s1",
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call_1",
                "title": "Read file",
                "kind": "read",
                "status": "in_progress",
                "rawInput": { "path": "Cargo.toml" }
            }
        });
        assert_eq!(
            parse_acp_session_update(Some(&tc_payload)),
            Some(AcpStreamEvent::ToolCall {
                id: "call_1".to_string(),
                name: "read".to_string(),
                title: "Read file".to_string(),
                status: "in_progress".to_string(),
                input: json!({ "path": "Cargo.toml" }),
            })
        );

        let tcu_payload = json!({
            "sessionId": "s1",
            "update": {
                "sessionUpdate": "tool_call_update",
                "toolCallId": "call_1",
                "status": "completed",
                "content": [{ "type": "content", "content": { "type": "text", "text": "done" } }]
            }
        });
        assert_eq!(
            parse_acp_session_update(Some(&tcu_payload)),
            Some(AcpStreamEvent::ToolCallUpdate {
                id: "call_1".to_string(),
                status: Some("completed".to_string()),
                title: None,
                output: Some("done".to_string()),
            })
        );
    }

    #[test]
    fn test_extract_launch_hints_and_model_matching() {
        let dir = std::env::temp_dir().join(format!("loom_acp_hint_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let settings_path = dir.join("settings.gemini.json");
        std::fs::write(
            &settings_path,
            r#"{"modelProvider":"gemini","model":"gemini-4-hydrogen-high"}"#,
        )
        .unwrap();

        let mut env = HashMap::new();
        env.insert("GEMINI_API_KEY".to_string(), "sk-test".to_string());
        env.insert(
            "GOOGLE_GEMINI_BASE_URL".to_string(),
            "https://ag.ccxcc.cn".to_string(),
        );

        let hints = extract_acp_launch_hints(
            &[
                "--settings".to_string(),
                settings_path.to_string_lossy().to_string(),
                "--dangerously-skip-permissions".to_string(),
            ],
            &env,
        );
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(hints.desired_model.as_deref(), Some("gemini-4-hydrogen-high"));
        assert!(hints.prefer_gemini_api_key);

        let session_resp = json!({
            "sessionId": "s1",
            "configOptions": [{
                "id": "model",
                "category": "model",
                "type": "select",
                "currentValue": "default",
                "options": [
                    { "value": "gemini-api://models/gemini-4-hydrogen-high", "name": "gemini-4-hydrogen-high" },
                    { "value": "gemini-3.8-flash", "name": "Gemini 3.8 Flash" }
                ]
            }]
        });
        assert_eq!(
            resolve_model_config_option(&session_resp, "gemini-4-hydrogen-high"),
            Some((
                "model".to_string(),
                "gemini-api://models/gemini-4-hydrogen-high".to_string()
            ))
        );
    }
}
