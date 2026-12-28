//! Loom 插件运行时管理器（spec 113-loom-plugin-host-capabilities）。
//!
//! - 负责需要权限门禁与生命周期托管的宿主能力：HTTP 请求、流式 SSE、落盘下载、
//!   取消控制、一次性 `exec` 与长驻 `spawn` 进程（Windows 下挂载 Job Object）。
//! - 全程基于 `reqwest::blocking` + `std::thread::spawn`，不引入复杂 async runtime。

use loom_core::ui_plugins::{
    base64_decode, base64_encode, build_cookie_header_for, ingest_set_cookie_headers_for,
    require_ui_plugin_permission_for, resolve_ui_plugin_write_target_for, ui_plugin_runtime_key,
    MAX_HTTP_RESPONSE_BYTES,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const MAX_REDIRECTS: usize = 10;
const MAX_EXEC_OUTPUT_BYTES: usize = 8 * 1024 * 1024;
const STREAM_BUF_SIZE: usize = 8 * 1024;
const DOWNLOAD_BUF_SIZE: usize = 64 * 1024;
const PROGRESS_EMIT_INTERVAL_MS: u128 = 120;

struct ActiveRequest {
    plugin_id: String,
    cancelled: Arc<AtomicBool>,
}

struct ManagedProcess {
    plugin_id: String,
    cmd: String,
    args: Vec<String>,
    pid: u32,
    started_at_ms: u64,
    child: Arc<Mutex<Child>>,
}

struct RuntimeState {
    requests: HashMap<String, ActiveRequest>,
    processes: HashMap<String, ManagedProcess>,
}

fn runtime_state() -> &'static Mutex<RuntimeState> {
    static STATE: OnceLock<Mutex<RuntimeState>> = OnceLock::new();
    STATE.get_or_init(|| {
        Mutex::new(RuntimeState {
            requests: HashMap::new(),
            processes: HashMap::new(),
        })
    })
}

fn cookie_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

#[cfg(target_os = "windows")]
fn plugin_job_object() -> Option<&'static crate::pty::JobObject> {
    static JOB: OnceLock<Option<crate::pty::JobObject>> = OnceLock::new();
    JOB.get_or_init(|| crate::pty::JobObject::new().ok()).as_ref()
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn next_id(prefix: &str) -> String {
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}_{}_{:x}", prefix, seq, nanos)
}

fn register_request(plugin_id: &str, request_id: &str) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut st) = runtime_state().lock() {
        st.requests.insert(
            request_id.to_string(),
            ActiveRequest {
                plugin_id: plugin_id.to_string(),
                cancelled: Arc::clone(&flag),
            },
        );
    }
    flag
}

fn unregister_request(request_id: &str) {
    if let Ok(mut st) = runtime_state().lock() {
        st.requests.remove(request_id);
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginHttpOptions {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: Option<HashMap<String, String>>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
    #[serde(default)]
    pub response_type: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub follow_redirects: Option<bool>,
    #[serde(default)]
    pub use_cookie_jar: Option<bool>,
    #[serde(default)]
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginHttpResponse {
    pub request_id: String,
    pub status: u16,
    pub status_text: String,
    pub url: String,
    pub headers: HashMap<String, String>,
    pub set_cookies: Vec<String>,
    pub body: String,
    pub is_base64: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginHttpStreamStart {
    pub request_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginHttpChunkEvent {
    pub plugin_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub request_id: String,
    pub event: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<HashMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_base64: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginDownloadOptions {
    pub url: String,
    pub save_path: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: Option<HashMap<String, String>>,
    #[serde(default)]
    pub body: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub follow_redirects: Option<bool>,
    #[serde(default)]
    pub use_cookie_jar: Option<bool>,
    #[serde(default)]
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginDownloadResult {
    pub request_id: String,
    pub path: String,
    pub bytes: u64,
    pub status: u16,
    pub url: String,
    pub content_type: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginDownloadProgressEvent {
    pub plugin_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub request_id: String,
    pub received: u64,
    pub total: Option<u64>,
    pub done: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginExecOptions {
    pub cmd: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginExecResult {
    pub request_id: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginSpawnOptions {
    pub cmd: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub proc_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginProcessInfo {
    pub proc_id: String,
    pub pid: u32,
    pub cmd: String,
    pub args: Vec<String>,
    pub started_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginProcOutputEvent {
    pub plugin_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub proc_id: String,
    pub stream: String,
    pub data: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginProcExitEvent {
    pub plugin_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub proc_id: String,
    pub exit_code: Option<i32>,
}

fn build_client(timeout_ms: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_millis(timeout_ms))
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {}", e))
}

fn parse_method(raw: Option<&str>) -> Result<reqwest::Method, String> {
    let m = raw.unwrap_or("GET").trim().to_ascii_uppercase();
    reqwest::Method::from_bytes(m.as_bytes()).map_err(|e| format!("无效 HTTP 方法 '{}': {}", m, e))
}

fn decode_request_body(body: Option<&str>, body_base64: Option<&str>) -> Result<Option<Vec<u8>>, String> {
    if let Some(b64) = body_base64 {
        return Ok(Some(base64_decode(b64)?));
    }
    Ok(body.map(|s| s.as_bytes().to_vec()))
}

fn extract_headers_and_cookies(
    headers: &reqwest::header::HeaderMap,
) -> (HashMap<String, String>, Vec<String>) {
    let mut map = HashMap::new();
    let mut set_cookies = Vec::new();
    for (name, value) in headers.iter() {
        let key = name.as_str().to_ascii_lowercase();
        let val = String::from_utf8_lossy(value.as_bytes()).to_string();
        if key == "set-cookie" {
            set_cookies.push(val.clone());
        }
        map.entry(key)
            .and_modify(|existing: &mut String| {
                existing.push_str(", ");
                existing.push_str(&val);
            })
            .or_insert(val);
    }
    (map, set_cookies)
}

fn is_binary_content_type(ct: &str) -> bool {
    let lower = ct.to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    if lower.starts_with("text/")
        || lower.contains("json")
        || lower.contains("xml")
        || lower.contains("javascript")
        || lower.contains("x-www-form-urlencoded")
        || lower.contains("svg")
        || lower.contains("ndjson")
    {
        return false;
    }
    true
}

/// 手动执行 HTTP 跳转（最多 10 跳），确保每一跳都能独立匹配/保存 Cookie Jar，且跨域不泄漏 Cookie。
#[allow(clippy::too_many_arguments)]
fn send_with_cookies_and_redirects(
    plugin_id: &str,
    project_id: Option<&str>,
    initial_url: &str,
    initial_method: reqwest::Method,
    initial_headers: Option<&HashMap<String, String>>,
    initial_body: Option<Vec<u8>>,
    timeout_ms: u64,
    follow_redirects: bool,
    use_cookie_jar: bool,
    cancelled: &AtomicBool,
) -> Result<(reqwest::blocking::Response, String, Vec<String>), String> {
    let client = build_client(timeout_ms)?;
    let mut current_url = reqwest::Url::parse(initial_url)
        .map_err(|e| format!("无效 URL '{}': {}", initial_url, e))?;
    if current_url.scheme() != "http" && current_url.scheme() != "https" {
        return Err(format!("仅支持 http/https 协议: {}", initial_url));
    }
    let mut current_method = initial_method;
    let mut current_body = initial_body;
    let mut all_set_cookies = Vec::new();
    let user_has_cookie = initial_headers
        .map(|h| h.keys().any(|k| k.eq_ignore_ascii_case("cookie")))
        .unwrap_or(false);

    for hop in 0..=MAX_REDIRECTS {
        if cancelled.load(Ordering::Relaxed) {
            return Err("请求已取消".to_string());
        }
        let mut req = client.request(current_method.clone(), current_url.clone());

        if let Some(hdrs) = initial_headers {
            for (k, v) in hdrs {
                // 跨域重定向时丢弃敏感鉴权头
                if hop > 0
                    && (k.eq_ignore_ascii_case("authorization")
                        || k.eq_ignore_ascii_case("cookie")
                        || k.eq_ignore_ascii_case("host")
                        || k.eq_ignore_ascii_case("content-length"))
                {
                    continue;
                }
                if k.eq_ignore_ascii_case("content-length") {
                    continue;
                }
                req = req.header(k.as_str(), v.as_str());
            }
        }

        if use_cookie_jar && (hop > 0 || !user_has_cookie) {
            let _guard = cookie_lock().lock().ok();
            if let Ok(Some(cookie_hdr)) = build_cookie_header_for(plugin_id, project_id, current_url.as_str()) {
                req = req.header(reqwest::header::COOKIE, cookie_hdr);
            }
        }

        if let Some(ref b) = current_body {
            if current_method != reqwest::Method::GET && current_method != reqwest::Method::HEAD {
                req = req.body(b.clone());
            }
        }

        let resp = req
            .send()
            .map_err(|e| format!("网络请求失败 ({}): {}", current_url, e))?;

        let set_cookies: Vec<String> = resp
            .headers()
            .get_all(reqwest::header::SET_COOKIE)
            .iter()
            .map(|v| String::from_utf8_lossy(v.as_bytes()).to_string())
            .collect();

        if use_cookie_jar && !set_cookies.is_empty() {
            let _guard = cookie_lock().lock().ok();
            let _ = ingest_set_cookie_headers_for(plugin_id, project_id, current_url.as_str(), &set_cookies);
        }
        all_set_cookies.extend(set_cookies);

        let status = resp.status();
        if follow_redirects && status.is_redirection() && hop < MAX_REDIRECTS {
            if let Some(loc) = resp.headers().get(reqwest::header::LOCATION) {
                let loc_str = String::from_utf8_lossy(loc.as_bytes()).to_string();
                let next_url = current_url
                    .join(loc_str.trim())
                    .map_err(|e| format!("重定向地址无效 '{}': {}", loc_str, e))?;
                if next_url.scheme() != "http" && next_url.scheme() != "https" {
                    return Err(format!("禁止重定向到非 HTTP 协议: {}", next_url));
                }
                if status == reqwest::StatusCode::SEE_OTHER
                    || ((status == reqwest::StatusCode::MOVED_PERMANENTLY
                        || status == reqwest::StatusCode::FOUND)
                        && current_method == reqwest::Method::POST)
                {
                    current_method = reqwest::Method::GET;
                    current_body = None;
                }
                current_url = next_url;
                continue;
            }
        }

        let final_url = resp.url().to_string();
        return Ok((resp, final_url, all_set_cookies));
    }

    Err("重定向次数超过限制".to_string())
}

pub fn http_request(
    plugin_id: &str,
    project_id: Option<&str>,
    opts: UiPluginHttpOptions,
) -> Result<UiPluginHttpResponse, String> {
    require_ui_plugin_permission_for(plugin_id, project_id, "net")?;
    let owner_key = ui_plugin_runtime_key(plugin_id, project_id);
    let request_id = opts
        .request_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| next_id("req"));
    let method = parse_method(opts.method.as_deref())?;
    let body_bytes = decode_request_body(opts.body.as_deref(), opts.body_base64.as_deref())?;
    let timeout_ms = opts.timeout_ms.unwrap_or(60_000).clamp(1_000, 600_000);
    let follow_redirects = opts.follow_redirects.unwrap_or(true);
    let use_cookie_jar = opts.use_cookie_jar.unwrap_or(false);
    let response_type = opts
        .response_type
        .as_deref()
        .unwrap_or("auto")
        .to_ascii_lowercase();

    let cancelled = register_request(&owner_key, &request_id);
    let result = (|| {
        let (mut resp, final_url, set_cookies) = send_with_cookies_and_redirects(
            plugin_id,
            project_id,
            &opts.url,
            method,
            opts.headers.as_ref(),
            body_bytes,
            timeout_ms,
            follow_redirects,
            use_cookie_jar,
            &cancelled,
        )?;
        let status = resp.status().as_u16();
        let status_text = resp
            .status()
            .canonical_reason()
            .unwrap_or("")
            .to_string();
        let (headers, _) = extract_headers_and_cookies(resp.headers());
        let ct = headers
            .get("content-type")
            .map(String::as_str)
            .unwrap_or("");

        let mut buf = Vec::new();
        let mut chunk = [0u8; STREAM_BUF_SIZE];
        loop {
            if cancelled.load(Ordering::Relaxed) {
                return Err("请求已取消".to_string());
            }
            let n = resp
                .read(&mut chunk)
                .map_err(|e| format!("读取响应体失败: {}", e))?;
            if n == 0 {
                break;
            }
            if buf.len() + n > MAX_HTTP_RESPONSE_BYTES {
                return Err(format!(
                    "响应体超过 {} MB 上限，请改用 downloadToFile 流式落盘下载",
                    MAX_HTTP_RESPONSE_BYTES / 1024 / 1024
                ));
            }
            buf.extend_from_slice(&chunk[..n]);
        }

        let as_base64 = match response_type.as_str() {
            "base64" => true,
            "text" => false,
            _ => is_binary_content_type(ct) || std::str::from_utf8(&buf).is_err(),
        };

        let body = if as_base64 {
            base64_encode(&buf)
        } else {
            String::from_utf8_lossy(&buf).to_string()
        };

        Ok(UiPluginHttpResponse {
            request_id: request_id.clone(),
            status,
            status_text,
            url: final_url,
            headers,
            set_cookies,
            body,
            is_base64: as_base64,
        })
    })();
    unregister_request(&request_id);
    result
}

pub fn http_stream(
    app: AppHandle,
    plugin_id: &str,
    project_id: Option<&str>,
    opts: UiPluginHttpOptions,
) -> Result<UiPluginHttpStreamStart, String> {
    require_ui_plugin_permission_for(plugin_id, project_id, "net")?;
    let owner_key = ui_plugin_runtime_key(plugin_id, project_id);
    let request_id = opts
        .request_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| next_id("stream"));
    let method = parse_method(opts.method.as_deref())?;
    let body_bytes = decode_request_body(opts.body.as_deref(), opts.body_base64.as_deref())?;
    let timeout_ms = opts.timeout_ms.unwrap_or(300_000).clamp(1_000, 3_600_000);
    let follow_redirects = opts.follow_redirects.unwrap_or(true);
    let use_cookie_jar = opts.use_cookie_jar.unwrap_or(false);
    let response_type = opts
        .response_type
        .as_deref()
        .unwrap_or("text")
        .to_ascii_lowercase();
    let plugin_id_owned = plugin_id.to_string();
    let project_id_owned = project_id.map(str::to_string);
    let req_id_owned = request_id.clone();
    let url = opts.url.clone();
    let headers = opts.headers.clone();

    let cancelled = register_request(&owner_key, &req_id_owned);

    thread::spawn(move || {
        let emit_event = |ev: UiPluginHttpChunkEvent| {
            let _ = app.emit("ui-plugin-http-chunk", ev);
        };

        match send_with_cookies_and_redirects(
            &plugin_id_owned,
            project_id_owned.as_deref(),
            &url,
            method,
            headers.as_ref(),
            body_bytes,
            timeout_ms,
            follow_redirects,
            use_cookie_jar,
            &cancelled,
        ) {
            Ok((mut resp, final_url, _)) => {
                let status = resp.status().as_u16();
                let status_text = resp
                    .status()
                    .canonical_reason()
                    .unwrap_or("")
                    .to_string();
                let (resp_headers, _) = extract_headers_and_cookies(resp.headers());
                emit_event(UiPluginHttpChunkEvent {
                    plugin_id: plugin_id_owned.clone(),
                    project_id: project_id_owned.clone(),
                    request_id: req_id_owned.clone(),
                    event: "meta".to_string(),
                    status: Some(status),
                    status_text: Some(status_text),
                    url: Some(final_url),
                    headers: Some(resp_headers),
                    data: None,
                    is_base64: None,
                    cancelled: None,
                    error: None,
                });

                let mut buf = [0u8; STREAM_BUF_SIZE];
                let mut was_cancelled = false;
                let mut stream_err: Option<String> = None;

                loop {
                    if cancelled.load(Ordering::Relaxed) {
                        was_cancelled = true;
                        break;
                    }
                    match resp.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let (data, is_base64) = if response_type == "base64" {
                                (base64_encode(&buf[..n]), true)
                            } else {
                                match std::str::from_utf8(&buf[..n]) {
                                    Ok(s) => (s.to_string(), false),
                                    Err(_) if response_type == "auto" => {
                                        (base64_encode(&buf[..n]), true)
                                    }
                                    Err(_) => (String::from_utf8_lossy(&buf[..n]).to_string(), false),
                                }
                            };
                            emit_event(UiPluginHttpChunkEvent {
                                plugin_id: plugin_id_owned.clone(),
                                project_id: project_id_owned.clone(),
                                request_id: req_id_owned.clone(),
                                event: "chunk".to_string(),
                                status: None,
                                status_text: None,
                                url: None,
                                headers: None,
                                data: Some(data),
                                is_base64: Some(is_base64),
                                cancelled: None,
                                error: None,
                            });
                        }
                        Err(e) => {
                            if cancelled.load(Ordering::Relaxed) {
                                was_cancelled = true;
                            } else {
                                stream_err = Some(format!("流式读取失败: {}", e));
                            }
                            break;
                        }
                    }
                }

                if let Some(err) = stream_err {
                    emit_event(UiPluginHttpChunkEvent {
                        plugin_id: plugin_id_owned.clone(),
                        project_id: project_id_owned.clone(),
                        request_id: req_id_owned.clone(),
                        event: "error".to_string(),
                        status: None,
                        status_text: None,
                        url: None,
                        headers: None,
                        data: None,
                        is_base64: None,
                        cancelled: None,
                        error: Some(err),
                    });
                } else {
                    emit_event(UiPluginHttpChunkEvent {
                        plugin_id: plugin_id_owned.clone(),
                        project_id: project_id_owned.clone(),
                        request_id: req_id_owned.clone(),
                        event: "done".to_string(),
                        status: None,
                        status_text: None,
                        url: None,
                        headers: None,
                        data: None,
                        is_base64: None,
                        cancelled: Some(was_cancelled),
                        error: None,
                    });
                }
            }
            Err(err) => {
                if cancelled.load(Ordering::Relaxed) {
                    emit_event(UiPluginHttpChunkEvent {
                        plugin_id: plugin_id_owned.clone(),
                        project_id: project_id_owned.clone(),
                        request_id: req_id_owned.clone(),
                        event: "done".to_string(),
                        status: None,
                        status_text: None,
                        url: None,
                        headers: None,
                        data: None,
                        is_base64: None,
                        cancelled: Some(true),
                        error: None,
                    });
                } else {
                    emit_event(UiPluginHttpChunkEvent {
                        plugin_id: plugin_id_owned.clone(),
                        project_id: project_id_owned.clone(),
                        request_id: req_id_owned.clone(),
                        event: "error".to_string(),
                        status: None,
                        status_text: None,
                        url: None,
                        headers: None,
                        data: None,
                        is_base64: None,
                        cancelled: None,
                        error: Some(err),
                    });
                }
            }
        }

        unregister_request(&req_id_owned);
    });

    Ok(UiPluginHttpStreamStart { request_id })
}

pub fn download_to_file(
    app: AppHandle,
    plugin_id: &str,
    project_id: Option<&str>,
    opts: UiPluginDownloadOptions,
) -> Result<UiPluginDownloadResult, String> {
    require_ui_plugin_permission_for(plugin_id, project_id, "net")?;
    let owner_key = ui_plugin_runtime_key(plugin_id, project_id);
    let project_id_owned = project_id.map(str::to_string);
    let target_path = resolve_ui_plugin_write_target_for(plugin_id, project_id, &opts.save_path)?;
    if let Some(parent) = target_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建下载目录 {:?}: {}", parent, e))?;
    }

    let request_id = opts
        .request_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| next_id("dl"));
    let method = parse_method(opts.method.as_deref())?;
    let body_bytes = decode_request_body(opts.body.as_deref(), opts.body_base64.as_deref())?;
    let timeout_ms = opts.timeout_ms.unwrap_or(300_000).clamp(1_000, 3_600_000);
    let follow_redirects = opts.follow_redirects.unwrap_or(true);
    let use_cookie_jar = opts.use_cookie_jar.unwrap_or(false);

    let file_name = target_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("download");
    let tmp_path = target_path.with_file_name(format!(
        ".loom_tmp_{}_{}",
        next_id("dl"),
        file_name
    ));

    let cancelled = register_request(&owner_key, &request_id);
    let result = (|| {
        let (mut resp, final_url, _) = send_with_cookies_and_redirects(
            plugin_id,
            project_id,
            &opts.url,
            method,
            opts.headers.as_ref(),
            body_bytes,
            timeout_ms,
            follow_redirects,
            use_cookie_jar,
            &cancelled,
        )?;
        let status = resp.status().as_u16();
        let total = resp.content_length();
        let content_type = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .map(|v| String::from_utf8_lossy(v.as_bytes()).to_string());

        let mut file = File::create(&tmp_path)
            .map_err(|e| format!("创建临时下载文件失败 {:?}: {}", tmp_path, e))?;
        let mut buf = [0u8; DOWNLOAD_BUF_SIZE];
        let mut received: u64 = 0;
        let mut last_emit = Instant::now();

        loop {
            if cancelled.load(Ordering::Relaxed) {
                let _ = fs::remove_file(&tmp_path);
                let _ = app.emit(
                    "ui-plugin-download-progress",
                    UiPluginDownloadProgressEvent {
                        plugin_id: plugin_id.to_string(),
                        project_id: project_id_owned.clone(),
                        request_id: request_id.clone(),
                        received,
                        total,
                        done: true,
                        cancelled: true,
                    },
                );
                return Err("下载已取消".to_string());
            }
            let n = match resp.read(&mut buf) {
                Ok(n) => n,
                Err(e) => {
                    let _ = fs::remove_file(&tmp_path);
                    return Err(format!("读取下载流失败: {}", e));
                }
            };
            if n == 0 {
                break;
            }
            if let Err(e) = file.write_all(&buf[..n]) {
                let _ = fs::remove_file(&tmp_path);
                return Err(format!("写入下载文件失败: {}", e));
            }
            received += n as u64;
            if last_emit.elapsed().as_millis() >= PROGRESS_EMIT_INTERVAL_MS {
                last_emit = Instant::now();
                let _ = app.emit(
                    "ui-plugin-download-progress",
                    UiPluginDownloadProgressEvent {
                        plugin_id: plugin_id.to_string(),
                        project_id: project_id_owned.clone(),
                        request_id: request_id.clone(),
                        received,
                        total,
                        done: false,
                        cancelled: false,
                    },
                );
            }
        }
        drop(file);

        if let Err(e) = fs::rename(&tmp_path, &target_path) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!("保存下载文件失败 {:?}: {}", target_path, e));
        }

        let _ = app.emit(
            "ui-plugin-download-progress",
            UiPluginDownloadProgressEvent {
                plugin_id: plugin_id.to_string(),
                project_id: project_id_owned.clone(),
                request_id: request_id.clone(),
                received,
                total,
                done: true,
                cancelled: false,
            },
        );

        let display_path = target_path
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .unwrap_or(&target_path.to_string_lossy())
            .to_string();

        Ok(UiPluginDownloadResult {
            request_id: request_id.clone(),
            path: display_path,
            bytes: received,
            status,
            url: final_url,
            content_type,
        })
    })();
    unregister_request(&request_id);
    result
}

pub fn abort_request(plugin_id: &str, project_id: Option<&str>, request_id: &str) -> Result<bool, String> {
    let owner_key = ui_plugin_runtime_key(plugin_id, project_id);
    if let Ok(st) = runtime_state().lock() {
        if let Some(entry) = st.requests.get(request_id) {
            if entry.plugin_id == owner_key {
                entry.cancelled.store(true, Ordering::Relaxed);
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn read_capped<R: Read + Send + 'static>(mut reader: R, cap: usize) -> thread::JoinHandle<String> {
    thread::spawn(move || {
        let mut out = Vec::new();
        let mut buf = [0u8; 4096];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            if out.len() < cap {
                let take = (cap - out.len()).min(n);
                out.extend_from_slice(&buf[..take]);
            }
        }
        String::from_utf8_lossy(&out).to_string()
    })
}

fn build_command(
    cmd: &str,
    args: &[String],
    cwd: Option<&str>,
    env: Option<&HashMap<String, String>>,
) -> Result<Command, String> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return Err("命令不能为空".to_string());
    }
    let mut command = Command::new(trimmed);
    command.args(args);
    if let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        command.current_dir(PathBuf::from(dir));
    }
    if let Some(vars) = env {
        for (k, v) in vars {
            command.env(k, v);
        }
    }
    #[cfg(target_os = "windows")]
    {
        command.creation_flags(CREATE_NO_WINDOW);
    }
    Ok(command)
}

pub fn exec_command(
    plugin_id: &str,
    project_id: Option<&str>,
    opts: UiPluginExecOptions,
) -> Result<UiPluginExecResult, String> {
    require_ui_plugin_permission_for(plugin_id, project_id, "exec")?;
    let owner_key = ui_plugin_runtime_key(plugin_id, project_id);
    let request_id = opts
        .request_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| next_id("exec"));
    let timeout_ms = opts.timeout_ms.unwrap_or(60_000).clamp(500, 600_000);
    let mut command = build_command(&opts.cmd, &opts.args, opts.cwd.as_deref(), opts.env.as_ref())?;
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command
        .spawn()
        .map_err(|e| format!("启动命令 '{}' 失败: {}", opts.cmd, e))?;

    let stdout_handle = child
        .stdout
        .take()
        .map(|r| read_capped(r, MAX_EXEC_OUTPUT_BYTES));
    let stderr_handle = child
        .stderr
        .take()
        .map(|r| read_capped(r, MAX_EXEC_OUTPUT_BYTES));

    let cancelled = register_request(&owner_key, &request_id);
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut timed_out = false;
    let mut was_cancelled = false;
    let mut exit_code: Option<i32> = None;

    loop {
        if let Ok(Some(status)) = child.try_wait() {
            exit_code = status.code();
            break;
        }
        if cancelled.load(Ordering::Relaxed) {
            was_cancelled = true;
            let _ = child.kill();
            let _ = child.wait();
            break;
        }
        if Instant::now() >= deadline {
            timed_out = true;
            let _ = child.kill();
            let _ = child.wait();
            break;
        }
        thread::sleep(Duration::from_millis(40));
    }

    unregister_request(&request_id);
    let stdout = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    Ok(UiPluginExecResult {
        request_id,
        stdout,
        stderr,
        exit_code,
        timed_out,
        cancelled: was_cancelled,
    })
}

pub fn spawn_process(
    app: AppHandle,
    plugin_id: &str,
    project_id: Option<&str>,
    opts: UiPluginSpawnOptions,
) -> Result<UiPluginProcessInfo, String> {
    require_ui_plugin_permission_for(plugin_id, project_id, "spawn")?;
    let owner_key = ui_plugin_runtime_key(plugin_id, project_id);
    let proc_id = opts
        .proc_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| next_id("proc"));

    let mut command = build_command(&opts.cmd, &opts.args, opts.cwd.as_deref(), opts.env.as_ref())?;
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command
        .spawn()
        .map_err(|e| format!("启动后台进程 '{}' 失败: {}", opts.cmd, e))?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::io::AsRawHandle;
        if let Some(job) = plugin_job_object() {
            let _ = job.assign_process(child.as_raw_handle() as _);
        }
    }

    let pid = child.id();
    let started_at_ms = now_ms();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let child_arc = Arc::new(Mutex::new(child));

    let info = UiPluginProcessInfo {
        proc_id: proc_id.clone(),
        pid,
        cmd: opts.cmd.clone(),
        args: opts.args.clone(),
        started_at_ms,
    };

    if let Ok(mut st) = runtime_state().lock() {
        st.processes.insert(
            proc_id.clone(),
            ManagedProcess {
                plugin_id: owner_key,
                cmd: opts.cmd,
                args: opts.args,
                pid,
                started_at_ms,
                child: Arc::clone(&child_arc),
            },
        );
    }

    let plugin_id_owned = plugin_id.to_string();
    let project_id_owned = project_id.map(str::to_string);
    if let Some(mut r) = stdout {
        let app_c = app.clone();
        let pid_c = plugin_id_owned.clone();
        let proj_c = project_id_owned.clone();
        let pr_id = proc_id.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = r.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let _ = app_c.emit(
                    "ui-plugin-proc-output",
                    UiPluginProcOutputEvent {
                        plugin_id: pid_c.clone(),
                        project_id: proj_c.clone(),
                        proc_id: pr_id.clone(),
                        stream: "stdout".to_string(),
                        data: String::from_utf8_lossy(&buf[..n]).to_string(),
                    },
                );
            }
        });
    }

    if let Some(mut r) = stderr {
        let app_c = app.clone();
        let pid_c = plugin_id_owned.clone();
        let proj_c = project_id_owned.clone();
        let pr_id = proc_id.clone();
        thread::spawn(move || {
            let mut buf = [0u8; 4096];
            while let Ok(n) = r.read(&mut buf) {
                if n == 0 {
                    break;
                }
                let _ = app_c.emit(
                    "ui-plugin-proc-output",
                    UiPluginProcOutputEvent {
                        plugin_id: pid_c.clone(),
                        project_id: proj_c.clone(),
                        proc_id: pr_id.clone(),
                        stream: "stderr".to_string(),
                        data: String::from_utf8_lossy(&buf[..n]).to_string(),
                    },
                );
            }
        });
    }

    let wait_proc_id = proc_id;
    let wait_plugin_id = plugin_id_owned;
    let wait_project_id = project_id_owned;
    thread::spawn(move || {
        let mut exit_code: Option<i32> = None;
        loop {
            let done = match child_arc.lock() {
                Ok(mut c) => match c.try_wait() {
                    Ok(Some(status)) => {
                        exit_code = status.code();
                        true
                    }
                    Ok(None) => false,
                    Err(_) => true,
                },
                Err(_) => true,
            };
            if done {
                break;
            }
            thread::sleep(Duration::from_millis(80));
        }
        if let Ok(mut st) = runtime_state().lock() {
            st.processes.remove(&wait_proc_id);
        }
        let _ = app.emit(
            "ui-plugin-proc-exit",
            UiPluginProcExitEvent {
                plugin_id: wait_plugin_id,
                project_id: wait_project_id,
                proc_id: wait_proc_id,
                exit_code,
            },
        );
    });

    Ok(info)
}

pub fn kill_process(plugin_id: &str, project_id: Option<&str>, proc_id: &str) -> Result<bool, String> {
    let owner_key = ui_plugin_runtime_key(plugin_id, project_id);
    let target = if let Ok(mut st) = runtime_state().lock() {
        match st.processes.get(proc_id) {
            Some(p) if p.plugin_id == owner_key => st.processes.remove(proc_id),
            _ => None,
        }
    } else {
        None
    };

    if let Some(p) = target {
        if let Ok(mut c) = p.child.lock() {
            let _ = c.kill();
            let _ = c.wait();
        }
        Ok(true)
    } else {
        Ok(false)
    }
}

pub fn list_processes(plugin_id: &str, project_id: Option<&str>) -> Vec<UiPluginProcessInfo> {
    let owner_key = ui_plugin_runtime_key(plugin_id, project_id);
    let Ok(st) = runtime_state().lock() else {
        return Vec::new();
    };
    st.processes
        .iter()
        .filter(|(_, p)| p.plugin_id == owner_key)
        .map(|(proc_id, p)| UiPluginProcessInfo {
            proc_id: proc_id.clone(),
            pid: p.pid,
            cmd: p.cmd.clone(),
            args: p.args.clone(),
            started_at_ms: p.started_at_ms,
        })
        .collect()
}

/// 清理单个插件的全部活跃网络流/下载/exec 与后台 spawn 进程。
pub fn cleanup_plugin(plugin_id: &str, project_id: Option<&str>) {
    let owner_key = ui_plugin_runtime_key(plugin_id, project_id);
    let procs_to_kill: Vec<ManagedProcess> = if let Ok(mut st) = runtime_state().lock() {
        for req in st.requests.values() {
            if req.plugin_id == owner_key {
                req.cancelled.store(true, Ordering::Relaxed);
            }
        }
        let ids: Vec<String> = st
            .processes
            .iter()
            .filter(|(_, p)| p.plugin_id == owner_key)
            .map(|(k, _)| k.clone())
            .collect();
        ids.into_iter()
            .filter_map(|k| st.processes.remove(&k))
            .collect()
    } else {
        Vec::new()
    };

    for p in procs_to_kill {
        if let Ok(mut c) = p.child.lock() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

/// 退出 Loom 时清理全部插件运行时资源。
pub fn cleanup_all() {
    let procs_to_kill: Vec<ManagedProcess> = if let Ok(mut st) = runtime_state().lock() {
        for req in st.requests.values() {
            req.cancelled.store(true, Ordering::Relaxed);
        }
        st.processes.drain().map(|(_, p)| p).collect()
    } else {
        Vec::new()
    };

    for p in procs_to_kill {
        if let Ok(mut c) = p.child.lock() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}
