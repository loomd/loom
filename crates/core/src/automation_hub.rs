//! 轻量级本地 Automations 中转站与执行内核（spec 086-template-automations-scheduler）。
//!
//! 复用「智能扩展」的 `~/.loom` 目录范式：
//! - `~/.loom/automations.json` 为规则单一事实源（`.tmp` 原子写，不污染 `loom.json`）
//! - `~/.loom/automations/<id>/runs.json` 保存最近 N 次运行索引
//! - `~/.loom/automations/<id>/runs/<run-id>/{output.log, result.md}` 保存运行日志与交付产物
//!
//! 测试隔离遵循现有 Hub 优先级：`LOOM_AUTOMATION_HUB_DIR` > `LOOM_MCP_HUB_DIR` > `~/.loom`。

use crate::cli_install;
use crate::storage::manager::{expand_env_vars, load_config};
use crate::storage::models::{CliTool, GlobalEnvVar, LoomStorage, Project, Template};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const AUTOMATIONS_FILE_NAME: &str = "automations.json";
pub const AUTOMATIONS_DIR_NAME: &str = "automations";
pub const RUNS_FILE_NAME: &str = "runs.json";
pub const RUNS_DIR_NAME: &str = "runs";
pub const OUTPUT_LOG_FILE_NAME: &str = "output.log";
pub const RESULT_MD_FILE_NAME: &str = "result.md";

const DEFAULT_TIMEOUT_SECS: u64 = 600;
const MIN_TIMEOUT_SECS: u64 = 10;
const MAX_TIMEOUT_SECS: u64 = 86_400;
const DEFAULT_RETAIN_RUNS: usize = 20;
const MAX_RETAIN_RUNS: usize = 200;
const SUMMARY_MAX_CHARS: usize = 420;
const MAX_ARTIFACT_BYTES: u64 = 512 * 1024;
const MAX_LOG_BYTES: usize = 2 * 1024 * 1024;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn default_version() -> u32 {
    1
}

fn default_true() -> bool {
    true
}

fn default_mode() -> AutomationMode {
    AutomationMode::AgentPrompt
}

fn default_timezone() -> String {
    "Local".to_string()
}

fn default_timeout_secs() -> u64 {
    DEFAULT_TIMEOUT_SECS
}

fn default_conflict_policy() -> ConflictPolicy {
    ConflictPolicy::Skip
}

fn default_retain_runs() -> usize {
    DEFAULT_RETAIN_RUNS
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AutomationMode {
    AgentPrompt,
    Command,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ConflictPolicy {
    Skip,
    Replace,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AutomationRunStatus {
    Running,
    Success,
    Failed,
    Timeout,
    Blocked,
    Cancelled,
}

impl AutomationRunStatus {
    pub fn is_attention(self) -> bool {
        matches!(self, Self::Failed | Self::Timeout | Self::Blocked)
    }
}

/// 一条基于项目与模板绑定的自动化规则。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AutomationRule {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    /// AI 创建的规则默认 `false`（暂停），待用户核对/试跑后再启用。
    #[serde(default)]
    pub enabled: bool,
    pub project_id: String,
    pub template_id: String,
    #[serde(default = "default_mode")]
    pub mode: AutomationMode,
    /// `agent_prompt` 模式下为提示词；`command` 模式下为直接执行的 Shell 命令。
    pub payload: String,
    /// 5 段 Cron 表达式（支持可选 `CRON_TZ=<tz> ` 前缀，或 `@hourly` / `@daily` / `@weekly`）。
    pub cron: String,
    #[serde(default = "default_timezone")]
    pub timezone: String,
    #[serde(default = "default_timeout_secs")]
    pub timeout_secs: u64,
    #[serde(default = "default_conflict_policy")]
    pub conflict_policy: ConflictPolicy,
    #[serde(default = "default_true")]
    pub notify_on_success: bool,
    #[serde(default = "default_retain_runs")]
    pub retain_runs: usize,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

/// 新建/更新自动化规则的入参（省略的字段自动回填默认值）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationRuleInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
    pub project_id: String,
    pub template_id: String,
    #[serde(default)]
    pub mode: Option<AutomationMode>,
    pub payload: String,
    pub cron: String,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    #[serde(default)]
    pub conflict_policy: Option<ConflictPolicy>,
    #[serde(default)]
    pub notify_on_success: Option<bool>,
    #[serde(default)]
    pub retain_runs: Option<usize>,
}

/// `~/.loom/automations.json` 持久化结构。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutomationHubFile {
    #[serde(default = "default_version")]
    pub version: u32,
    /// 设置页总开关：默认开启；关闭后隐藏入口并暂停所有后台定时触发。
    #[serde(default = "default_true")]
    pub feature_enabled: bool,
    #[serde(default)]
    pub global_paused: bool,
    #[serde(default)]
    pub automations: Vec<AutomationRule>,
}

impl Default for AutomationHubFile {
    fn default() -> Self {
        Self {
            version: default_version(),
            feature_enabled: true,
            global_paused: false,
            automations: Vec::new(),
        }
    }
}

/// 单次运行记录。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AutomationRun {
    pub id: String,
    pub automation_id: String,
    pub trigger: String,
    pub status: AutomationRunStatus,
    pub started_at: String,
    #[serde(default)]
    pub finished_at: Option<String>,
    #[serde(default)]
    pub duration_ms: Option<u64>,
    #[serde(default)]
    pub exit_code: Option<i32>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub has_artifact: bool,
    #[serde(default)]
    pub run_dir: String,
    #[serde(default)]
    pub error: Option<String>,
}

/// 面向前端展示的自动化视图。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AutomationRuleView {
    #[serde(flatten)]
    pub rule: AutomationRule,
    pub project_name: Option<String>,
    pub project_root: Option<String>,
    pub template_name: Option<String>,
    pub cli_name: Option<String>,
    pub cli_path: Option<String>,
    pub agent_kind: Option<String>,
    pub resolved_preview: Option<String>,
    pub next_run_at: Option<String>,
    pub last_run: Option<AutomationRun>,
    pub run_count: usize,
    pub is_running: bool,
    pub config_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AutomationHubOverview {
    pub hub_file: String,
    pub feature_enabled: bool,
    pub global_paused: bool,
    pub rules: Vec<AutomationRuleView>,
}

/// 单次运行产物的读取结果（`result.md` 与 `output.log`）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AutomationArtifactView {
    pub run_id: String,
    pub automation_id: String,
    pub run_dir: String,
    pub result_md: Option<String>,
    pub output_log: String,
    pub result_truncated: bool,
    pub log_truncated: bool,
}

/// 构建后的可执行计划（CLI 与 Tauri 调度器共用同一真源）。
#[derive(Debug, Clone)]
pub struct InvocationPlan {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: HashMap<String, String>,
    pub clear_env: bool,
    pub agent_kind: Option<String>,
    pub preview: String,
}

// ---------------------------------------------------------------------------
// 路径、校验与原子读写
// ---------------------------------------------------------------------------

/// 自动化中转站根目录：`LOOM_AUTOMATION_HUB_DIR` > `LOOM_MCP_HUB_DIR` > `~/.loom`。
pub fn resolve_hub_dir() -> Result<PathBuf, String> {
    if let Some(val) = std::env::var_os("LOOM_AUTOMATION_HUB_DIR") {
        if !val.is_empty() {
            return Ok(PathBuf::from(val));
        }
    }
    if let Some(val) = std::env::var_os("LOOM_MCP_HUB_DIR") {
        if !val.is_empty() {
            return Ok(PathBuf::from(val));
        }
    }
    cli_install::loom_home_dir().ok_or_else(|| "无法定位 ~/.loom 目录".to_string())
}

pub fn automations_file_path() -> Result<PathBuf, String> {
    Ok(resolve_hub_dir()?.join(AUTOMATIONS_FILE_NAME))
}

pub fn automation_dir(automation_id: &str) -> Result<PathBuf, String> {
    validate_safe_id(automation_id)?;
    Ok(resolve_hub_dir()?.join(AUTOMATIONS_DIR_NAME).join(automation_id))
}

pub fn runs_file_path(automation_id: &str) -> Result<PathBuf, String> {
    Ok(automation_dir(automation_id)?.join(RUNS_FILE_NAME))
}

pub fn runs_root_dir(automation_id: &str) -> Result<PathBuf, String> {
    Ok(automation_dir(automation_id)?.join(RUNS_DIR_NAME))
}

pub fn validate_safe_id(id: &str) -> Result<(), String> {
    let trimmed = id.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return Err("自动化 ID 长度须在 1 到 80 字符之间".to_string());
    }
    if trimmed == "."
        || trimmed == ".."
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!(
            "自动化 ID 仅允许字母、数字、连字符和下划线: {}",
            id
        ));
    }
    Ok(())
}

pub fn slugify_id(name: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
            prev_dash = false;
        } else if (c == '-' || c == '_' || c.is_whitespace()) && !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() || trimmed.len() > 48 {
        format!("auto-{}", &Uuid::new_v4().simple().to_string()[..8])
    } else {
        trimmed
    }
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败 {:?}: {}", parent, e))?;
    }
    let json = serde_json::to_string_pretty(value)
        .map_err(|e| format!("序列化 JSON 失败: {}", e))?;
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("data.json");
    let tmp = path.with_file_name(format!("{}.{}.tmp", file_name, Uuid::new_v4().simple()));
    fs::write(&tmp, json.as_bytes()).map_err(|e| format!("写入临时文件失败 {:?}: {}", tmp, e))?;
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("原子替换文件失败 {:?}: {}", path, e)
    })
}

pub fn load_hub_file() -> Result<AutomationHubFile, String> {
    let path = automations_file_path()?;
    if !path.exists() {
        return Ok(AutomationHubFile::default());
    }
    let content = fs::read_to_string(&path)
        .map_err(|e| format!("读取 automations.json 失败 {:?}: {}", path, e))?;
    if content.trim().is_empty() {
        return Ok(AutomationHubFile::default());
    }
    serde_json::from_str(&content)
        .map_err(|e| format!("解析 automations.json 失败 {:?}: {}", path, e))
}

pub fn save_hub_file(file: &AutomationHubFile) -> Result<(), String> {
    let path = automations_file_path()?;
    atomic_write_json(&path, file)
}

pub fn load_runs(automation_id: &str) -> Result<Vec<AutomationRun>, String> {
    let path = runs_file_path(automation_id)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    let content =
        fs::read_to_string(&path).map_err(|e| format!("读取运行历史失败 {:?}: {}", path, e))?;
    if content.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str(&content).map_err(|e| format!("解析运行历史失败 {:?}: {}", path, e))
}

pub fn save_runs(automation_id: &str, runs: &[AutomationRun]) -> Result<(), String> {
    let path = runs_file_path(automation_id)?;
    atomic_write_json(&path, &runs)
}

/// 追加或更新一条运行记录，并按 `retain_runs` 裁剪旧记录与旧产物目录。
pub fn upsert_run_and_prune(
    automation_id: &str,
    run: AutomationRun,
    retain_runs: usize,
) -> Result<(), String> {
    let limit = retain_runs.clamp(1, MAX_RETAIN_RUNS);
    let mut runs = load_runs(automation_id).unwrap_or_default();
    if let Some(pos) = runs.iter().position(|r| r.id == run.id) {
        runs[pos] = run;
    } else {
        runs.insert(0, run);
    }
    let runs_root = runs_root_dir(automation_id)?;
    if runs.len() > limit {
        let removed = runs.split_off(limit);
        for old in removed {
            let candidate = PathBuf::from(&old.run_dir);
            if candidate.starts_with(&runs_root) && candidate.exists() {
                let _ = fs::remove_dir_all(&candidate);
            } else if validate_safe_id(&old.id).is_ok() {
                let by_id = runs_root.join(&old.id);
                if by_id.exists() {
                    let _ = fs::remove_dir_all(&by_id);
                }
            }
        }
    }
    save_runs(automation_id, &runs)
}

/// 启动时清理上次异常退出遗留的 `running` 状态记录。
pub fn recover_stale_running_records() {
    let Ok(hub) = load_hub_file() else {
        return;
    };
    let now = format_unix_rfc3339(now_unix_secs());
    for rule in hub.automations {
        let Ok(mut runs) = load_runs(&rule.id) else {
            continue;
        };
        let mut changed = false;
        for r in &mut runs {
            if r.status == AutomationRunStatus::Running {
                r.status = AutomationRunStatus::Cancelled;
                r.finished_at = Some(now.clone());
                if r.error.is_none() {
                    r.error = Some("Loom 退出或重启，运行已中断".to_string());
                }
                if r.summary.is_empty() {
                    r.summary = "Loom 退出或重启，运行已中断".to_string();
                }
                changed = true;
            }
        }
        if changed {
            let _ = save_runs(&rule.id, &runs);
        }
    }
}

// ---------------------------------------------------------------------------
// 时间、时区与纯 Rust 5 段 Cron 解析
// ---------------------------------------------------------------------------

pub fn now_unix_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Howard Hinnant 算法：将 civil 日期时间换算为 Unix 秒（无外部时间库依赖）。
pub fn civil_to_unix(year: i64, month: u32, day: u32, hour: u32, min: u32, sec: u32) -> i64 {
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = month as i64;
    let d = day as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    days * 86_400 + (hour as i64) * 3600 + (min as i64) * 60 + (sec as i64)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CivilDateTime {
    pub year: i64,
    pub month: u32,
    pub day: u32,
    pub hour: u32,
    pub minute: u32,
    pub second: u32,
    /// `0` = Sunday .. `6` = Saturday
    pub weekday: u32,
}

pub fn unix_to_civil(unix_secs: i64) -> CivilDateTime {
    let days = unix_secs.div_euclid(86_400);
    let secs_of_day = unix_secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    // 1970-01-01 was Thursday (4)
    let weekday = (days + 4).rem_euclid(7) as u32;
    CivilDateTime {
        year,
        month: m as u32,
        day: d as u32,
        hour: (secs_of_day / 3600) as u32,
        minute: ((secs_of_day % 3600) / 60) as u32,
        second: (secs_of_day % 60) as u32,
        weekday,
    }
}

pub fn format_unix_rfc3339(unix_secs: i64) -> String {
    let c = unix_to_civil(unix_secs);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}Z",
        c.year, c.month, c.day, c.hour, c.minute, c.second
    )
}

#[cfg(windows)]
fn local_utc_offset_secs() -> i64 {
    #[repr(C)]
    #[allow(non_snake_case)]
    struct SystemTimeWin {
        wYear: u16,
        wMonth: u16,
        wDayOfWeek: u16,
        wDay: u16,
        wHour: u16,
        wMinute: u16,
        wSecond: u16,
        wMilliseconds: u16,
    }
    extern "system" {
        fn GetSystemTime(lp_system_time: *mut SystemTimeWin);
        fn GetLocalTime(lp_local_time: *mut SystemTimeWin);
    }
    let mut utc = std::mem::MaybeUninit::<SystemTimeWin>::zeroed();
    let mut local = std::mem::MaybeUninit::<SystemTimeWin>::zeroed();
    let (u, l) = unsafe {
        GetSystemTime(utc.as_mut_ptr());
        GetLocalTime(local.as_mut_ptr());
        (utc.assume_init(), local.assume_init())
    };
    let utc_secs = civil_to_unix(
        u.wYear as i64,
        u.wMonth as u32,
        u.wDay as u32,
        u.wHour as u32,
        u.wMinute as u32,
        u.wSecond as u32,
    );
    let local_secs = civil_to_unix(
        l.wYear as i64,
        l.wMonth as u32,
        l.wDay as u32,
        l.wHour as u32,
        l.wMinute as u32,
        l.wSecond as u32,
    );
    let diff = local_secs - utc_secs;
    ((diff + if diff >= 0 { 30 } else { -30 }) / 60) * 60
}

#[cfg(not(windows))]
fn local_utc_offset_secs() -> i64 {
    0
}

/// 解析时区为相对 UTC 的秒偏移（支持 `Local`、`UTC`、`+08:00` 及常见 IANA 名称）。
pub fn parse_timezone_offset_secs(tz: &str) -> Result<i64, String> {
    let trimmed = tz.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
        return Ok(local_utc_offset_secs());
    }
    let upper = trimmed.to_ascii_uppercase();
    if matches!(upper.as_str(), "UTC" | "Z" | "GMT" | "ETC/UTC") {
        return Ok(0);
    }
    if let Some(rest) = trimmed.strip_prefix('+').or_else(|| trimmed.strip_prefix('-')) {
        let sign = if trimmed.starts_with('-') { -1i64 } else { 1i64 };
        let (h_str, m_str) = match rest.split_once(':') {
            Some((h, m)) => (h, m),
            None => (rest, "0"),
        };
        let h: i64 = h_str
            .parse()
            .map_err(|_| format!("无效时区偏移: {}", tz))?;
        let m: i64 = m_str
            .parse()
            .map_err(|_| format!("无效时区偏移: {}", tz))?;
        if !(0..=14).contains(&h) || !(0..=59).contains(&m) {
            return Err(format!("时区偏移超出范围: {}", tz));
        }
        return Ok(sign * (h * 3600 + m * 60));
    }
    let offset_hours = match trimmed {
        "Asia/Shanghai" | "Asia/Chongqing" | "Asia/Taipei" | "Asia/Hong_Kong"
        | "Asia/Singapore" | "Asia/Manila" | "Asia/Kuala_Lumpur" => 8,
        "Asia/Tokyo" | "Asia/Seoul" => 9,
        "Asia/Bangkok" | "Asia/Jakarta" => 7,
        "Asia/Dubai" => 4,
        "Europe/London" => 0,
        "Europe/Berlin" | "Europe/Paris" | "Europe/Madrid" => 1,
        "America/New_York" | "America/Toronto" => -5,
        "America/Chicago" => -6,
        "America/Denver" => -7,
        "America/Los_Angeles" | "America/Vancouver" => -8,
        _ => {
            return Err(format!(
                "暂不支持该时区标识: {}（可使用 Local、UTC、Asia/Shanghai 或 +08:00）",
                tz
            ));
        }
    };
    Ok(offset_hours * 3600)
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CronField {
    allowed: Vec<bool>,
    is_wildcard: bool,
}

impl CronField {
    fn parse(expr: &str, min: u32, max: u32, map_seven_to_zero: bool) -> Result<Self, String> {
        let len = (max - min + 1) as usize;
        let mut allowed = vec![false; len];
        let trimmed = expr.trim();
        if trimmed.is_empty() {
            return Err("Cron 字段不能为空".to_string());
        }
        let is_wildcard = trimmed == "*";
        for part in trimmed.split(',') {
            let part = part.trim();
            if part.is_empty() {
                return Err(format!("无效 Cron 字段片段: {}", expr));
            }
            let (range_str, step) = match part.split_once('/') {
                Some((r, s)) => {
                    let step: u32 = s
                        .parse()
                        .map_err(|_| format!("无效步长值: {}", part))?;
                    if step == 0 {
                        return Err(format!("步长不能为 0: {}", part));
                    }
                    (r, step)
                }
                None => (part, 1),
            };
            let (mut start, mut end) = if range_str == "*" {
                (min, max)
            } else if let Some((a, b)) = range_str.split_once('-') {
                let sa = a.parse::<u32>().map_err(|_| format!("无效 Cron 值: {}", part))?;
                let sb = b.parse::<u32>().map_err(|_| format!("无效 Cron 值: {}", part))?;
                (sa, sb)
            } else {
                let v = range_str
                    .parse::<u32>()
                    .map_err(|_| format!("无效 Cron 值: {}", part))?;
                if step > 1 && part.contains('/') {
                    (v, max)
                } else {
                    (v, v)
                }
            };
            if map_seven_to_zero {
                if start == 7 {
                    start = 0;
                }
                if end == 7 {
                    end = 0;
                }
            }
            if start < min || end > max || (start > end && !(map_seven_to_zero && end == 0)) {
                return Err(format!("Cron 字段 {} 超出范围 {}-{}", part, min, max));
            }
            if map_seven_to_zero && start > end && end == 0 {
                let mut v = start;
                while v <= max {
                    allowed[(v - min) as usize] = true;
                    v += step;
                }
                allowed[0] = true;
            } else {
                let mut v = start;
                while v <= end {
                    allowed[(v - min) as usize] = true;
                    v += step;
                }
            }
        }
        Ok(Self {
            allowed,
            is_wildcard,
        })
    }

    fn matches(&self, val: u32, min: u32) -> bool {
        if val < min {
            return false;
        }
        self.allowed
            .get((val - min) as usize)
            .copied()
            .unwrap_or(false)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedCron {
    minute: CronField,
    hour: CronField,
    dom: CronField,
    month: CronField,
    dow: CronField,
    tz_override: Option<String>,
}

impl ParsedCron {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let mut s = raw.trim();
        let mut tz_override = None;
        if let Some(rest) = s.strip_prefix("CRON_TZ=") {
            if let Some((tz, expr)) = rest.split_once(char::is_whitespace) {
                tz_override = Some(tz.trim().to_string());
                s = expr.trim();
            } else {
                return Err("CRON_TZ= 前缀后缺少 Cron 表达式".to_string());
            }
        }
        let expanded = match s.to_ascii_lowercase().as_str() {
            "@hourly" => "0 * * * *",
            "@daily" | "@midnight" => "0 0 * * *",
            "@weekly" => "0 0 * * 0",
            "@monthly" => "0 0 1 * *",
            _ => s,
        };
        let parts: Vec<&str> = expanded.split_whitespace().collect();
        if parts.len() != 5 {
            return Err(format!(
                "Cron 表达式必须为 5 段（分 时 日 月 周），当前收到: {}",
                raw
            ));
        }
        Ok(Self {
            minute: CronField::parse(parts[0], 0, 59, false)?,
            hour: CronField::parse(parts[1], 0, 23, false)?,
            dom: CronField::parse(parts[2], 1, 31, false)?,
            month: CronField::parse(parts[3], 1, 12, false)?,
            dow: CronField::parse(parts[4], 0, 7, true)?,
            tz_override,
        })
    }

    pub fn effective_offset_secs(&self, fallback_tz: &str) -> Result<i64, String> {
        let tz = self.tz_override.as_deref().unwrap_or(fallback_tz);
        parse_timezone_offset_secs(tz)
    }

    pub fn matches_civil(&self, c: CivilDateTime) -> bool {
        if !self.month.matches(c.month, 1)
            || !self.hour.matches(c.hour, 0)
            || !self.minute.matches(c.minute, 0)
        {
            return false;
        }
        let dom_ok = self.dom.matches(c.day, 1);
        let dow_ok = self.dow.matches(c.weekday, 0);
        if self.dom.is_wildcard && self.dow.is_wildcard {
            true
        } else if self.dom.is_wildcard {
            dow_ok
        } else if self.dow.is_wildcard {
            dom_ok
        } else {
            dom_ok || dow_ok
        }
    }
}

pub fn validate_cron_and_tz(cron: &str, tz: &str) -> Result<(), String> {
    let parsed = ParsedCron::parse(cron)?;
    let _ = parsed.effective_offset_secs(tz)?;
    Ok(())
}

/// 判断给定 Unix 秒所在的整分钟是否命中规则的 Cron。
pub fn is_cron_due(cron: &str, tz: &str, unix_secs: i64) -> Result<bool, String> {
    let parsed = ParsedCron::parse(cron)?;
    let offset = parsed.effective_offset_secs(tz)?;
    let c = unix_to_civil(unix_secs + offset);
    Ok(parsed.matches_civil(c))
}

/// 计算 `from_unix_secs` 之后的下一次触发时间（返回 Unix 秒）。
pub fn next_run_after(cron: &str, tz: &str, from_unix_secs: i64) -> Result<Option<i64>, String> {
    let parsed = ParsedCron::parse(cron)?;
    let offset = parsed.effective_offset_secs(tz)?;
    // 从下一整分钟开始搜索，最多向前搜索 4 年（覆盖闰年）。
    let mut candidate_local = (from_unix_secs + offset).div_euclid(60) * 60 + 60;
    let limit = candidate_local + 4 * 366 * 86_400;
    while candidate_local <= limit {
        let c = unix_to_civil(candidate_local);
        if !parsed.month.matches(c.month, 1) {
            let next_month_year = if c.month == 12 { c.year + 1 } else { c.year };
            let next_month = if c.month == 12 { 1 } else { c.month + 1 };
            candidate_local = civil_to_unix(next_month_year, next_month, 1, 0, 0, 0);
            continue;
        }
        let dom_ok = parsed.dom.matches(c.day, 1);
        let dow_ok = parsed.dow.matches(c.weekday, 0);
        let day_ok = if parsed.dom.is_wildcard && parsed.dow.is_wildcard {
            true
        } else if parsed.dom.is_wildcard {
            dow_ok
        } else if parsed.dow.is_wildcard {
            dom_ok
        } else {
            dom_ok || dow_ok
        };
        if !day_ok {
            candidate_local = civil_to_unix(c.year, c.month, c.day, 0, 0, 0) + 86_400;
            continue;
        }
        if !parsed.hour.matches(c.hour, 0) {
            candidate_local = civil_to_unix(c.year, c.month, c.day, c.hour, 0, 0) + 3600;
            continue;
        }
        if parsed.minute.matches(c.minute, 0) {
            return Ok(Some(candidate_local - offset));
        }
        candidate_local += 60;
    }
    Ok(None)
}

// ---------------------------------------------------------------------------
// 规则 CRUD 与视图组装
// ---------------------------------------------------------------------------

pub fn normalize_rule_input(
    input: AutomationRuleInput,
    existing: Option<&AutomationRule>,
    config: &LoomStorage,
) -> Result<AutomationRule, String> {
    let name = input.name.trim();
    if name.is_empty() {
        return Err("自动化名称不能为空".to_string());
    }
    let payload = input.payload.trim();
    if payload.is_empty() {
        return Err("任务指令/命令不能为空".to_string());
    }
    let tz = input
        .timezone
        .as_deref()
        .or_else(|| existing.map(|r| r.timezone.as_str()))
        .unwrap_or("Local")
        .trim()
        .to_string();
    let tz = if tz.is_empty() {
        "Local".to_string()
    } else {
        tz
    };
    validate_cron_and_tz(&input.cron, &tz)?;

    // 强校验显式注册的项目与模板，严禁绑定未知工具。
    let _project = find_project(config, &input.project_id)?;
    let template = find_template(config, &input.template_id)?;
    let tool = config
        .cli_tools
        .iter()
        .find(|t| t.id == template.cli_id)
        .ok_or_else(|| format!("模板关联的 CLI 工具不存在: {}", template.cli_id))?;

    let mode = input
        .mode
        .or_else(|| existing.map(|r| r.mode))
        .unwrap_or(AutomationMode::AgentPrompt);
    if mode == AutomationMode::AgentPrompt && detect_headless_agent_kind(tool).is_none() {
        return Err(format!(
            "工具 '{}' 尚未适配无头 Prompt 模式，请改用内置白名单 Agent 模板（agy/opencode/zcode/mcode/traecli）或切换为 command 模式",
            tool.name
        ));
    }

    let id = match (&input.id, existing) {
        (Some(raw), _) if !raw.trim().is_empty() => {
            let trimmed = raw.trim().to_string();
            validate_safe_id(&trimmed)?;
            trimmed
        }
        (_, Some(prev)) => prev.id.clone(),
        _ => slugify_id(name),
    };

    let now = format_unix_rfc3339(now_unix_secs());
    let timeout_secs = input
        .timeout_secs
        .or_else(|| existing.map(|r| r.timeout_secs))
        .unwrap_or(DEFAULT_TIMEOUT_SECS)
        .clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
    let retain_runs = input
        .retain_runs
        .or_else(|| existing.map(|r| r.retain_runs))
        .unwrap_or(DEFAULT_RETAIN_RUNS)
        .clamp(1, MAX_RETAIN_RUNS);

    Ok(AutomationRule {
        id,
        name: name.to_string(),
        description: input
            .description
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty()),
        // 新建规则若未显式指定 enabled，默认暂停，待用户复核确认后开启。
        enabled: input
            .enabled
            .or_else(|| existing.map(|r| r.enabled))
            .unwrap_or(false),
        project_id: _project.id.clone(),
        template_id: template.id.clone(),
        mode,
        payload: payload.to_string(),
        cron: input.cron.trim().to_string(),
        timezone: tz,
        timeout_secs,
        conflict_policy: input
            .conflict_policy
            .or_else(|| existing.map(|r| r.conflict_policy))
            .unwrap_or(ConflictPolicy::Skip),
        notify_on_success: input
            .notify_on_success
            .or_else(|| existing.map(|r| r.notify_on_success))
            .unwrap_or(true),
        retain_runs,
        created_at: existing
            .map(|r| r.created_at.clone())
            .unwrap_or_else(|| now.clone()),
        updated_at: now,
    })
}

fn find_project<'a>(config: &'a LoomStorage, id_or_name: &str) -> Result<&'a Project, String> {
    config
        .projects
        .iter()
        .find(|p| p.id == id_or_name || p.name.eq_ignore_ascii_case(id_or_name))
        .ok_or_else(|| format!("未找到项目: {}", id_or_name))
}

fn find_template<'a>(config: &'a LoomStorage, id_or_name: &str) -> Result<&'a Template, String> {
    config
        .templates
        .iter()
        .find(|t| t.id == id_or_name || t.name.eq_ignore_ascii_case(id_or_name))
        .ok_or_else(|| format!("未找到模板: {}", id_or_name))
}

pub fn create_rule(input: AutomationRuleInput) -> Result<AutomationRule, String> {
    let config = load_config().map_err(|e| e.to_string())?;
    let mut hub = load_hub_file()?;
    let mut rule = normalize_rule_input(input, None, &config)?;
    // 若未指定 ID 且发生 slug 碰撞，自动追加短随机后缀。
    if hub.automations.iter().any(|r| r.id == rule.id) {
        rule.id = format!("{}-{}", rule.id, &Uuid::new_v4().simple().to_string()[..6]);
        validate_safe_id(&rule.id)?;
    }
    hub.automations.push(rule.clone());
    save_hub_file(&hub)?;
    Ok(rule)
}

pub fn upsert_rule(input: AutomationRuleInput) -> Result<AutomationRule, String> {
    let config = load_config().map_err(|e| e.to_string())?;
    let mut hub = load_hub_file()?;
    let existing = input
        .id
        .as_deref()
        .and_then(|id| hub.automations.iter().find(|r| r.id == id))
        .cloned();
    let rule = normalize_rule_input(input, existing.as_ref(), &config)?;
    if let Some(pos) = hub.automations.iter().position(|r| r.id == rule.id) {
        hub.automations[pos] = rule.clone();
    } else {
        hub.automations.push(rule.clone());
    }
    save_hub_file(&hub)?;
    Ok(rule)
}

pub fn get_rule(id_or_name: &str) -> Result<AutomationRule, String> {
    let hub = load_hub_file()?;
    hub.automations
        .into_iter()
        .find(|r| r.id == id_or_name || r.name.eq_ignore_ascii_case(id_or_name))
        .ok_or_else(|| format!("未找到自动化规则: {}", id_or_name))
}

pub fn delete_rule(id_or_name: &str, purge_runs: bool) -> Result<bool, String> {
    let mut hub = load_hub_file()?;
    let Some(pos) = hub
        .automations
        .iter()
        .position(|r| r.id == id_or_name || r.name.eq_ignore_ascii_case(id_or_name))
    else {
        return Ok(false);
    };
    let removed = hub.automations.remove(pos);
    save_hub_file(&hub)?;
    if purge_runs {
        if let Ok(dir) = automation_dir(&removed.id) {
            if dir.exists() {
                let _ = fs::remove_dir_all(&dir);
            }
        }
    }
    Ok(true)
}

pub fn set_rule_enabled(id_or_name: &str, enabled: bool) -> Result<AutomationRule, String> {
    let mut hub = load_hub_file()?;
    let rule = hub
        .automations
        .iter_mut()
        .find(|r| r.id == id_or_name || r.name.eq_ignore_ascii_case(id_or_name))
        .ok_or_else(|| format!("未找到自动化规则: {}", id_or_name))?;
    rule.enabled = enabled;
    rule.updated_at = format_unix_rfc3339(now_unix_secs());
    let cloned = rule.clone();
    save_hub_file(&hub)?;
    Ok(cloned)
}

/// 按给定 ID 顺序重排自动化规则；未出现在列表中的规则保持原相对顺序追加在尾部。
/// 返回实际是否发生了顺序变化（未变化时跳过写盘）。
pub fn reorder_rules(ids: Vec<String>) -> Result<bool, String> {
    let mut hub = load_hub_file()?;
    let prev_ids: Vec<String> = hub.automations.iter().map(|r| r.id.clone()).collect();
    let mut reordered = Vec::with_capacity(hub.automations.len());
    for id in &ids {
        if let Some(pos) = hub.automations.iter().position(|r| &r.id == id) {
            reordered.push(hub.automations.remove(pos));
        }
    }
    reordered.append(&mut hub.automations);
    let changed = reordered
        .iter()
        .map(|r| r.id.as_str())
        .ne(prev_ids.iter().map(String::as_str));
    if !changed {
        return Ok(false);
    }
    hub.automations = reordered;
    save_hub_file(&hub)?;
    Ok(true)
}

pub fn set_global_paused(paused: bool) -> Result<bool, String> {
    let mut hub = load_hub_file()?;
    hub.global_paused = paused;
    save_hub_file(&hub)?;
    Ok(hub.global_paused)
}

pub fn set_feature_enabled(enabled: bool) -> Result<bool, String> {
    let mut hub = load_hub_file()?;
    hub.feature_enabled = enabled;
    save_hub_file(&hub)?;
    Ok(hub.feature_enabled)
}

pub fn build_overview(running_ids: &[String]) -> Result<AutomationHubOverview, String> {
    let hub = load_hub_file()?;
    let hub_file = automations_file_path()?.to_string_lossy().to_string();
    let config = load_config().unwrap_or_default();
    let now = now_unix_secs();

    let mut rules = Vec::with_capacity(hub.automations.len());
    for rule in hub.automations {
        let project = config.projects.iter().find(|p| p.id == rule.project_id);
        let template = config.templates.iter().find(|t| t.id == rule.template_id);
        let tool = template.and_then(|t| config.cli_tools.iter().find(|c| c.id == t.cli_id));

        let mut config_error = None;
        let next_run_at = if rule.enabled && hub.feature_enabled && !hub.global_paused {
            match next_run_after(&rule.cron, &rule.timezone, now) {
                Ok(Some(ts)) => Some(format_unix_rfc3339(ts)),
                Ok(None) => None,
                Err(e) => {
                    config_error = Some(e);
                    None
                }
            }
        } else {
            None
        };

        let resolved_preview = match (project, template, tool) {
            (Some(p), Some(t), Some(c)) => {
                match build_invocation_plan(&rule, p, t, c, &config.env_vars, Path::new("<run_dir>")) {
                    Ok(plan) => Some(plan.preview),
                    Err(e) => {
                        if config_error.is_none() {
                            config_error = Some(e);
                        }
                        None
                    }
                }
            }
            (None, _, _) => {
                config_error.get_or_insert_with(|| format!("关联项目不存在: {}", rule.project_id));
                None
            }
            (_, None, _) => {
                config_error
                    .get_or_insert_with(|| format!("关联模板不存在: {}", rule.template_id));
                None
            }
            (_, _, None) => {
                config_error.get_or_insert_with(|| "模板关联的 CLI 工具不存在".to_string());
                None
            }
        };

        let runs = load_runs(&rule.id).unwrap_or_default();
        let run_count = runs.len();
        let last_run = runs.into_iter().next();
        let is_running = running_ids.iter().any(|id| id == &rule.id)
            || last_run
                .as_ref()
                .map(|r| r.status == AutomationRunStatus::Running)
                .unwrap_or(false);

        rules.push(AutomationRuleView {
            project_name: project.map(|p| p.name.clone()),
            project_root: project.map(|p| p.root_path.to_string_lossy().to_string()),
            template_name: template.map(|t| t.name.clone()),
            cli_name: tool.map(|c| c.name.clone()),
            cli_path: tool.map(|c| c.path.to_string_lossy().to_string()),
            agent_kind: tool.and_then(|c| detect_headless_agent_kind(c).map(str::to_string)),
            resolved_preview,
            next_run_at,
            last_run,
            run_count,
            is_running,
            config_error,
            rule,
        });
    }

    Ok(AutomationHubOverview {
        hub_file,
        feature_enabled: hub.feature_enabled,
        global_paused: hub.global_paused,
        rules,
    })
}

pub fn read_run_artifact(
    automation_id: &str,
    run_id: Option<&str>,
) -> Result<AutomationArtifactView, String> {
    let runs = load_runs(automation_id)?;
    let target = match run_id {
        Some(rid) => runs
            .into_iter()
            .find(|r| r.id == rid)
            .ok_or_else(|| format!("未找到运行记录: {}", rid))?,
        None => runs
            .into_iter()
            .next()
            .ok_or_else(|| "该自动化尚无运行记录".to_string())?,
    };
    let dir = PathBuf::from(&target.run_dir);
    let result_path = dir.join(RESULT_MD_FILE_NAME);
    let log_path = dir.join(OUTPUT_LOG_FILE_NAME);

    let (result_md, result_truncated) = if result_path.is_file() {
        let (text, trunc) = read_file_bounded(&result_path, MAX_ARTIFACT_BYTES);
        (Some(text), trunc)
    } else {
        (None, false)
    };
    let (output_log, log_truncated) = if log_path.is_file() {
        read_file_bounded(&log_path, MAX_ARTIFACT_BYTES)
    } else {
        (String::new(), false)
    };

    Ok(AutomationArtifactView {
        run_id: target.id,
        automation_id: target.automation_id,
        run_dir: target.run_dir,
        result_md,
        output_log,
        result_truncated,
        log_truncated,
    })
}

fn read_file_bounded(path: &Path, max_bytes: u64) -> (String, bool) {
    let Ok(mut file) = fs::File::open(path) else {
        return (String::new(), false);
    };
    let meta_len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut buf = Vec::with_capacity((meta_len.min(max_bytes)) as usize);
    let truncated = meta_len > max_bytes;
    let _ = std::io::Read::by_ref(&mut file)
        .take(max_bytes)
        .read_to_end(&mut buf);
    (String::from_utf8_lossy(&buf).to_string(), truncated)
}

// ---------------------------------------------------------------------------
// 内置白名单 Agent 无头适配与调用计划
// ---------------------------------------------------------------------------

/// 仅识别 Loom 内置白名单 Agent 的无头调用协议。
pub fn detect_headless_agent_kind(tool: &CliTool) -> Option<&'static str> {
    let mut candidates = vec![tool.name.as_str()];
    if let Some(alias) = tool.alias.as_deref() {
        candidates.push(alias);
    }
    if let Some(stem) = tool.path.file_stem().and_then(|s| s.to_str()) {
        candidates.push(stem);
    }
    for raw in candidates {
        let low = raw.trim().to_ascii_lowercase();
        if low == "agy" || low == "antigravity" || low == "antigravity-cli" {
            return Some("agy");
        }
        if low == "opencode" {
            return Some("opencode");
        }
        if low == "zcode" {
            return Some("zcode");
        }
        if low == "mcode" || low == "minimax-code" {
            return Some("mcode");
        }
        if low == "traecli" {
            return Some("traecli");
        }
    }
    None
}

/// 剔除可能劫持旧会话或打开交互恢复界面的参数。
fn strip_interactive_resume_args(args: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(args.len());
    let mut skip_next = false;
    for arg in args {
        if skip_next {
            skip_next = false;
            continue;
        }
        match arg.as_str() {
            "-c" | "--continue" | "-i" | "--prompt-interactive" => continue,
            "-r" | "--resume" | "--conversation" | "--session" | "-p" | "--print" | "--prompt" => {
                skip_next = true;
                continue;
            }
            _ if arg.starts_with("--resume=")
                || arg.starts_with("--conversation=")
                || arg.starts_with("--session=")
                || arg.starts_with("--print=")
                || arg.starts_with("--prompt=") =>
            {
                continue;
            }
            _ => out.push(arg.clone()),
        }
    }
    out
}

/// Windows 下避免执行策略拦断 `.ps1` shim，优先回落至同目录 `.cmd` / `.bat` / `.exe`。
pub fn resolve_windows_executable(path: &Path) -> Result<PathBuf, String> {
    #[cfg(target_os = "windows")]
    {
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "ps1" {
            for fallback in ["exe", "cmd", "bat"] {
                let candidate = path.with_extension(fallback);
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
            return Err(format!(
                "Windows 下不支持直接无头执行 .ps1 脚本，且未找到同目录 .cmd/.exe: {:?}",
                path
            ));
        }
    }
    Ok(path.to_path_buf())
}

fn build_template_env(
    tool: &CliTool,
    template: &Template,
    global_vars: &[GlobalEnvVar],
) -> (HashMap<String, String>, bool) {
    let clear_env = template.env_mode.as_deref() == Some("isolated");
    let mut merged = HashMap::new();
    // 先收集模板显式可见变量（作为 expand_env_vars 上下文）。
    if !clear_env {
        for (k, v) in std::env::vars() {
            merged.insert(k, v);
        }
    } else {
        // 隔离模式保留 OS 基础运行时键，确保子进程/Node/Windows shim 可正常启动。
        for key in [
            "PATH",
            "Path",
            "PATHEXT",
            "SystemRoot",
            "SYSTEMROOT",
            "WINDIR",
            "COMSPEC",
            "ComSpec",
            "TEMP",
            "TMP",
            "HOME",
            "USERPROFILE",
            "HOMEDRIVE",
            "HOMEPATH",
            "APPDATA",
            "LOCALAPPDATA",
            "PROGRAMFILES",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "LANG",
            "LC_ALL",
            "SSL_CERT_FILE",
            "SSL_CERT_DIR",
        ] {
            if let Ok(v) = std::env::var(key) {
                merged.insert(key.to_string(), v);
            }
        }
    }
    for (k, v) in &tool.custom_env {
        let expanded = expand_env_vars(v, &merged);
        merged.insert(k.clone(), expanded);
    }
    for gv_id in &template.env_var_ids {
        if let Some(gv) = global_vars.iter().find(|g| &g.id == gv_id) {
            merged.insert(gv.key.clone(), gv.value.clone());
        }
    }
    for (k, v) in &template.env {
        let expanded = expand_env_vars(v, &merged);
        merged.insert(k.clone(), expanded);
    }
    (merged, clear_env)
}

fn wrap_agent_prompt(prompt: &str, run_dir: &Path) -> String {
    let result_path = run_dir.join(RESULT_MD_FILE_NAME);
    format!(
        "{}\n\n[Loom Automation Deliverable]\nIf this task produces a report or summary, write the final Markdown deliverable to: {}",
        prompt.trim(),
        result_path.to_string_lossy()
    )
}

pub fn build_invocation_plan(
    rule: &AutomationRule,
    project: &Project,
    template: &Template,
    tool: &CliTool,
    global_vars: &[GlobalEnvVar],
    run_dir: &Path,
) -> Result<InvocationPlan, String> {
    let (mut env, clear_env) = build_template_env(tool, template, global_vars);
    env.insert("LOOM_AUTOMATION_ID".to_string(), rule.id.clone());
    env.insert("LOOM_AUTOMATION_NAME".to_string(), rule.name.clone());
    env.insert(
        "LOOM_RUN_DIR".to_string(),
        run_dir.to_string_lossy().to_string(),
    );
    env.insert(
        "LOOM_PROJECT_ROOT".to_string(),
        project.root_path.to_string_lossy().to_string(),
    );
    // 透传同源配置与 Hub 目录（不覆盖模板显式指定值），确保任务内反调 loom CLI 与当前实例一致。
    if !env.keys().any(|k| k.eq_ignore_ascii_case("LOOM_CONFIG_PATH")) {
        env.insert(
            "LOOM_CONFIG_PATH".to_string(),
            crate::storage::manager::get_config_path()
                .to_string_lossy()
                .to_string(),
        );
    }
    if !env.keys().any(|k| k.eq_ignore_ascii_case("LOOM_HOME_DIR"))
        && (cfg!(debug_assertions) || std::env::var_os("LOOM_HOME_DIR").is_some())
    {
        if let Ok(hub_dir) = resolve_hub_dir() {
            env.insert(
                "LOOM_HOME_DIR".to_string(),
                hub_dir.to_string_lossy().to_string(),
            );
        }
    }

    let cwd = project.root_path.clone();

    match rule.mode {
        AutomationMode::Command => {
            #[cfg(target_os = "windows")]
            let (program, args) = (
                PathBuf::from("cmd.exe"),
                vec!["/C".to_string(), rule.payload.clone()],
            );
            #[cfg(not(target_os = "windows"))]
            let (program, args) = (
                PathBuf::from("sh"),
                vec!["-c".to_string(), rule.payload.clone()],
            );
            let preview = format!("{} {} {}", program.to_string_lossy(), args[0], args[1]);
            Ok(InvocationPlan {
                program,
                args,
                cwd,
                env,
                clear_env,
                agent_kind: detect_headless_agent_kind(tool).map(str::to_string),
                preview,
            })
        }
        AutomationMode::AgentPrompt => {
            let kind = detect_headless_agent_kind(tool).ok_or_else(|| {
                format!(
                    "工具 '{}' 尚未适配无头 Prompt 模式，请切换为 command 模式或内置白名单 Agent 模板",
                    tool.name
                )
            })?;
            let resolved_exe = resolve_windows_executable(&tool.path)?;
            let mut raw_args = tool.custom_args.clone();
            raw_args.extend(template.args.iter().cloned());
            let mut args = strip_interactive_resume_args(&raw_args);
            let wrapped = wrap_agent_prompt(&rule.payload, run_dir);
            let mut preview_args = args.clone();

            match kind {
                "agy" => {
                    if !args.iter().any(|a| a == "--print-timeout") {
                        args.push("--print-timeout".to_string());
                        args.push(format!("{}s", rule.timeout_secs));
                        preview_args.push("--print-timeout".to_string());
                        preview_args.push(format!("{}s", rule.timeout_secs));
                    }
                    args.push("-p".to_string());
                    args.push(wrapped);
                    preview_args.push("-p".to_string());
                    preview_args.push("<prompt>".to_string());
                }
                "opencode" => {
                    args.push("run".to_string());
                    args.push(wrapped);
                    preview_args.push("run".to_string());
                    preview_args.push("<prompt>".to_string());
                }
                "zcode" => {
                    args.push("-p".to_string());
                    args.push(wrapped);
                    preview_args.push("-p".to_string());
                    preview_args.push("<prompt>".to_string());
                }
                "mcode" | "traecli" => {
                    args.push("exec".to_string());
                    args.push(wrapped);
                    preview_args.push("exec".to_string());
                    preview_args.push("<prompt>".to_string());
                }
                _ => return Err(format!("未支持的无头 Agent 类型: {}", kind)),
            }

            let preview = format!(
                "{} {}",
                resolved_exe.to_string_lossy(),
                preview_args.join(" ")
            );

            Ok(InvocationPlan {
                program: resolved_exe,
                args,
                cwd,
                env,
                clear_env,
                agent_kind: Some(kind.to_string()),
                preview,
            })
        }
    }
}

/// 构造 `std::process::Command`（Windows 下对 `.cmd`/`.bat` 走 `cmd.exe /C` 并隐藏控制台窗口）。
pub fn build_std_command(plan: &InvocationPlan) -> Command {
    #[cfg(target_os = "windows")]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let is_raw_cmd = plan
            .program
            .file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case("cmd.exe"))
            .unwrap_or(false)
            && plan.args.len() == 2
            && plan.args[0].eq_ignore_ascii_case("/C");
        let ext = plan
            .program
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if is_raw_cmd {
            let mut c = Command::new("cmd.exe");
            // 使用 /S /C 与 raw_arg 保留用户命令内部的引号与重定向语义，避免 Rust MSVCRT 转义破坏。
            c.raw_arg(format!("/S /C \"{}\"", plan.args[1]));
            c
        } else if ext == "cmd" || ext == "bat" {
            let mut c = Command::new("cmd.exe");
            c.arg("/C").arg(&plan.program).args(&plan.args);
            c
        } else {
            let mut c = Command::new(&plan.program);
            c.args(&plan.args);
            c
        }
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = Command::new(&plan.program);
        c.args(&plan.args);
        c
    };

    cmd.current_dir(&plan.cwd);
    if plan.clear_env {
        cmd.env_clear();
    }
    cmd.envs(&plan.env);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd
}

/// 检测 stderr 中的权限拦截/未授权特征（防止如 `agy -p` 退出码 `0` 时的假成功）。
pub fn detect_blocked_stderr(stderr: &str) -> bool {
    let low = stderr.to_ascii_lowercase();
    const PATTERNS: &[&str] = &[
        "action blocked",
        "blocked automatically",
        "auto-denied",
        "denied by policy",
        "permission denied",
        "unapproved action",
        "requires approval",
        "approval required",
        "interactive prompt required",
    ];
    PATTERNS.iter().any(|p| low.contains(p))
}

fn summarize_text(result_md: Option<&str>, stdout: &str, stderr: &str) -> String {
    let source = if let Some(md) = result_md.filter(|s| !s.trim().is_empty()) {
        md
    } else if !stdout.trim().is_empty() {
        stdout
    } else {
        stderr
    };
    let compact: Vec<&str> = source
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .take(6)
        .collect();
    let joined = compact.join(" | ");
    if joined.chars().count() > SUMMARY_MAX_CHARS {
        let cut: String = joined.chars().take(SUMMARY_MAX_CHARS).collect();
        format!("{}...", cut)
    } else {
        joined
    }
}

fn read_stream_capped<R: Read + Send + 'static>(mut reader: R) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    if buf.len() < MAX_LOG_BYTES {
                        let remain = MAX_LOG_BYTES - buf.len();
                        buf.extend_from_slice(&chunk[..n.min(remain)]);
                    }
                }
                Err(_) => break,
            }
        }
        String::from_utf8_lossy(&buf).to_string()
    })
}

fn kill_process_tree(child: &mut Child) {
    #[cfg(target_os = "windows")]
    {
        let pid = child.id();
        let _ = Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
}

/// 同步执行一次自动化规则，返回落盘后的 `AutomationRun`。
/// `cancel_flag` 置为 true 时立即终止子进程树（用于 Replace 策略或退出清理）。
/// `on_spawn` 可供 Tauri 后端将子进程加入 Windows Job Object。
pub fn execute_rule_sync<F>(
    rule: &AutomationRule,
    trigger: &str,
    cancel_flag: Arc<AtomicBool>,
    on_spawn: Option<F>,
) -> Result<AutomationRun, String>
where
    F: FnOnce(&Child),
{
    let config = load_config().map_err(|e| e.to_string())?;
    let project = find_project(&config, &rule.project_id)?;
    let template = find_template(&config, &rule.template_id)?;
    let tool = config
        .cli_tools
        .iter()
        .find(|t| t.id == template.cli_id)
        .ok_or_else(|| format!("模板关联的 CLI 工具不存在: {}", template.cli_id))?;

    let started_secs = now_unix_secs();
    let run_id = format!("run-{}-{}", started_secs, &Uuid::new_v4().simple().to_string()[..6]);
    let run_dir = runs_root_dir(&rule.id)?.join(&run_id);
    fs::create_dir_all(&run_dir)
        .map_err(|e| format!("创建运行目录失败 {:?}: {}", run_dir, e))?;

    let mut plan = build_invocation_plan(rule, project, template, tool, &config.env_vars, &run_dir)?;
    plan.env.insert("LOOM_RUN_ID".to_string(), run_id.clone());

    let mut run = AutomationRun {
        id: run_id.clone(),
        automation_id: rule.id.clone(),
        trigger: trigger.to_string(),
        status: AutomationRunStatus::Running,
        started_at: format_unix_rfc3339(started_secs),
        finished_at: None,
        duration_ms: None,
        exit_code: None,
        summary: String::new(),
        has_artifact: false,
        run_dir: run_dir.to_string_lossy().to_string(),
        error: None,
    };
    upsert_run_and_prune(&rule.id, run.clone(), rule.retain_runs)?;

    let start_instant = Instant::now();
    let mut cmd = build_std_command(&plan);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            run.status = AutomationRunStatus::Failed;
            run.finished_at = Some(format_unix_rfc3339(now_unix_secs()));
            run.duration_ms = Some(start_instant.elapsed().as_millis() as u64);
            run.error = Some(format!("启动进程失败: {}", e));
            run.summary = run.error.clone().unwrap_or_default();
            let _ = fs::write(
                run_dir.join(OUTPUT_LOG_FILE_NAME),
                format!("[spawn error] {}\n", e),
            );
            let _ = upsert_run_and_prune(&rule.id, run.clone(), rule.retain_runs);
            return Ok(run);
        }
    };

    if let Some(cb) = on_spawn {
        cb(&child);
    }

    let stdout_handle = child.stdout.take().map(read_stream_capped);
    let stderr_handle = child.stderr.take().map(read_stream_capped);

    let timeout = Duration::from_secs(rule.timeout_secs.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS));
    let mut timed_out = false;
    let mut cancelled = false;
    let exit_code: Option<i32>;

    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_code = status.code();
                break;
            }
            Ok(None) => {
                if cancel_flag.load(Ordering::Relaxed) {
                    cancelled = true;
                    kill_process_tree(&mut child);
                    let _ = child.wait();
                    exit_code = None;
                    break;
                }
                if start_instant.elapsed() >= timeout {
                    timed_out = true;
                    kill_process_tree(&mut child);
                    let _ = child.wait();
                    exit_code = None;
                    break;
                }
                std::thread::sleep(Duration::from_millis(120));
            }
            Err(e) => {
                exit_code = None;
                run.error = Some(format!("等待进程退出失败: {}", e));
                break;
            }
        }
    }

    let stdout = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    let log_path = run_dir.join(OUTPUT_LOG_FILE_NAME);
    if let Ok(mut f) = fs::File::create(&log_path) {
        let _ = writeln!(f, "# {}", plan.preview);
        let _ = writeln!(f, "# cwd: {}", plan.cwd.to_string_lossy());
        let _ = writeln!(f, "# trigger: {}", trigger);
        let _ = writeln!(f);
        if !stdout.is_empty() {
            let _ = f.write_all(stdout.as_bytes());
            if !stdout.ends_with('\n') {
                let _ = writeln!(f);
            }
        }
        if !stderr.is_empty() {
            let _ = writeln!(f, "\n[stderr]");
            let _ = f.write_all(stderr.as_bytes());
        }
        let _ = f.flush();
    }

    let result_path = run_dir.join(RESULT_MD_FILE_NAME);
    let result_md = if result_path.is_file() {
        fs::read_to_string(&result_path).ok().filter(|s| !s.trim().is_empty())
    } else {
        None
    };

    run.has_artifact = result_md.is_some();
    run.exit_code = exit_code;
    run.finished_at = Some(format_unix_rfc3339(now_unix_secs()));
    run.duration_ms = Some(start_instant.elapsed().as_millis() as u64);

    if cancelled {
        run.status = AutomationRunStatus::Cancelled;
        run.error = Some("运行被取消或被新实例替换".to_string());
    } else if timed_out {
        run.status = AutomationRunStatus::Timeout;
        run.error = Some(format!("执行超过超时上限 {} 秒，已强制终止", rule.timeout_secs));
    } else if detect_blocked_stderr(&stderr) {
        run.status = AutomationRunStatus::Blocked;
        run.error = Some("检测到无人值守权限拦截或需要审批，请检查日志并确认权限配置".to_string());
    } else if exit_code == Some(0) {
        run.status = AutomationRunStatus::Success;
    } else {
        run.status = AutomationRunStatus::Failed;
        run.error = Some(format!(
            "进程异常退出（exit_code={:?}）",
            exit_code
        ));
    }

    run.summary = summarize_text(result_md.as_deref(), &stdout, &stderr);
    if run.summary.is_empty() {
        if let Some(ref e) = run.error {
            run.summary = e.clone();
        }
    }

    upsert_run_and_prune(&rule.id, run.clone(), rule.retain_runs)?;
    Ok(run)
}

/// 验证规则绑定与执行环境是否有效，返回解析后的命令预览（不启动进程）。
pub fn preview_rule(rule: &AutomationRule) -> Result<String, String> {
    let config = load_config().map_err(|e| e.to_string())?;
    let project = find_project(&config, &rule.project_id)?;
    let template = find_template(&config, &rule.template_id)?;
    let tool = config
        .cli_tools
        .iter()
        .find(|t| t.id == template.cli_id)
        .ok_or_else(|| format!("模板关联的 CLI 工具不存在: {}", template.cli_id))?;
    let plan = build_invocation_plan(rule, project, template, tool, &config.env_vars, Path::new("<run_dir>"))?;
    Ok(plan.preview)
}

pub fn ensure_hub_layout() -> io::Result<()> {
    if let Ok(dir) = resolve_hub_dir() {
        fs::create_dir_all(dir.join(AUTOMATIONS_DIR_NAME))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ENV_TEST_MUTEX;
    use tempfile::TempDir;

    fn sample_tool(id: &str, name: &str, path: &str) -> CliTool {
        CliTool {
            id: id.to_string(),
            name: name.to_string(),
            path: PathBuf::from(path),
            version: "1.0.0".to_string(),
            category_id: None,
            custom_env: HashMap::new(),
            custom_args: Vec::new(),
            is_agent: true,
            alias: None,
        }
    }

    fn sample_template(id: &str, cli_id: &str, name: &str) -> Template {
        Template {
            id: id.to_string(),
            cli_id: cli_id.to_string(),
            name: name.to_string(),
            args: Vec::new(),
            env: HashMap::new(),
            env_var_ids: Vec::new(),
            pwd: None,
            last_run: None,
            env_mode: Some("inherit".to_string()),
            color: None,
        }
    }

    fn sample_project(id: &str, name: &str, root: &Path) -> Project {
        Project {
            id: id.to_string(),
            name: name.to_string(),
            root_path: root.to_path_buf(),
            env_profiles: HashMap::new(),
            quick_commands: Vec::new(),
        }
    }

    #[test]
    fn test_cron_parse_and_next_run() {
        let base = civil_to_unix(2026, 12, 22, 11, 59, 30); // Tuesday 11:59:30 UTC
        let next = next_run_after("0 12 * * 1-5", "UTC", base)
            .unwrap()
            .unwrap();
        assert_eq!(format_unix_rfc3339(next), "2026-12-22T12:00:00Z");
        assert!(is_cron_due("0 12 * * 1-5", "UTC", next).unwrap());
        assert!(!is_cron_due("0 12 * * 1-5", "UTC", next + 60).unwrap());

        // Timezone Asia/Shanghai (+08:00): 20:00 local = 12:00 UTC
        let next_cn = next_run_after("0 20 * * *", "Asia/Shanghai", base)
            .unwrap()
            .unwrap();
        assert_eq!(format_unix_rfc3339(next_cn), "2026-12-22T12:00:00Z");

        // CRON_TZ prefix overrides fallback tz
        let next_prefix = next_run_after("CRON_TZ=UTC 30 13 * * *", "Asia/Shanghai", base)
            .unwrap()
            .unwrap();
        assert_eq!(format_unix_rfc3339(next_prefix), "2026-12-22T13:30:00Z");

        // Alias @daily
        let next_daily = next_run_after("@daily", "UTC", base).unwrap().unwrap();
        assert_eq!(format_unix_rfc3339(next_daily), "2026-12-23T00:00:00Z");

        // Invalid cron rejected
        assert!(ParsedCron::parse("0 25 * * *").is_err());
        assert!(ParsedCron::parse("0 12 *").is_err());
    }

    #[test]
    fn test_headless_agent_adapters_and_resume_strip() {
        let root = PathBuf::from(if cfg!(windows) { r"C:\proj" } else { "/proj" });
        let project = sample_project("p1", "proj", &root);
        let run_dir = PathBuf::from(if cfg!(windows) { r"C:\run" } else { "/run" });

        for (name, expected_flag) in [
            ("agy", "-p"),
            ("opencode", "run"),
            ("zcode", "-p"),
            ("mcode", "exec"),
            ("traecli", "exec"),
        ] {
            let tool = sample_tool("t1", name, name);
            let mut tpl = sample_template("tpl1", "t1", "tpl");
            tpl.args = vec!["-c".to_string(), "--model".to_string(), "m1".to_string()];
            let rule = AutomationRule {
                id: "r1".to_string(),
                name: "test".to_string(),
                description: None,
                enabled: false,
                project_id: "p1".to_string(),
                template_id: "tpl1".to_string(),
                mode: AutomationMode::AgentPrompt,
                payload: "check issues".to_string(),
                cron: "0 20 * * *".to_string(),
                timezone: "UTC".to_string(),
                timeout_secs: 120,
                conflict_policy: ConflictPolicy::Skip,
                notify_on_success: true,
                retain_runs: 10,
                created_at: String::new(),
                updated_at: String::new(),
            };
            let plan = build_invocation_plan(&rule, &project, &tpl, &tool, &[], &run_dir).unwrap();
            assert!(!plan.args.iter().any(|a| a == "-c"), "{} should strip -c", name);
            assert!(
                plan.args.iter().any(|a| a == expected_flag),
                "{} missing {}",
                name,
                expected_flag
            );
            assert!(plan.args.last().unwrap().contains("result.md"));
            assert_eq!(plan.env.get("LOOM_AUTOMATION_ID").map(String::as_str), Some("r1"));
            assert!(plan.env.contains_key("LOOM_CONFIG_PATH"));
        }

        // Unknown tool rejected in AgentPrompt mode
        let unknown = sample_tool("t2", "unknown-cli", "unknown-cli");
        let tpl = sample_template("tpl2", "t2", "tpl");
        let rule = AutomationRule {
            id: "r2".to_string(),
            name: "test".to_string(),
            description: None,
            enabled: false,
            project_id: "p1".to_string(),
            template_id: "tpl2".to_string(),
            mode: AutomationMode::AgentPrompt,
            payload: "hi".to_string(),
            cron: "0 20 * * *".to_string(),
            timezone: "UTC".to_string(),
            timeout_secs: 120,
            conflict_policy: ConflictPolicy::Skip,
            notify_on_success: true,
            retain_runs: 10,
            created_at: String::new(),
            updated_at: String::new(),
        };
        assert!(build_invocation_plan(&rule, &project, &tpl, &unknown, &[], &run_dir).is_err());
    }

    #[test]
    fn test_crud_execute_and_prune_isolated() {
        let _guard = ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("loom.json");
        let hub_dir = tmp.path().join("hub");
        let proj_dir = tmp.path().join("project");
        fs::create_dir_all(&proj_dir).unwrap();

        std::env::set_var("LOOM_CONFIG_PATH", &cfg_path);
        std::env::set_var("LOOM_AUTOMATION_HUB_DIR", &hub_dir);

        let mut cfg = LoomStorage::default();
        cfg.cli_tools.push(sample_tool("cli-1", "agy", "agy"));
        let mut tpl = sample_template("tpl-1", "cli-1", "Zentao Template");
        tpl.env.insert("ZENTAO_TOKEN".to_string(), "secret-123".to_string());
        cfg.templates.push(tpl);
        cfg.projects.push(sample_project("proj-1", "Demo", &proj_dir));
        fs::write(&cfg_path, serde_json::to_string_pretty(&cfg).unwrap()).unwrap();

        // Create defaults enabled = false (safe for AI creation)
        let rule = create_rule(AutomationRuleInput {
            id: Some("zentao-nightly".to_string()),
            name: "Zentao Nightly".to_string(),
            description: Some("Check Zentao bugs".to_string()),
            enabled: None,
            project_id: "proj-1".to_string(),
            template_id: "tpl-1".to_string(),
            mode: Some(AutomationMode::Command),
            payload: if cfg!(windows) {
                "echo %ZENTAO_TOKEN% && echo # Done > \"%LOOM_RUN_DIR%\\result.md\"".to_string()
            } else {
                "echo \"$ZENTAO_TOKEN\" && echo \"# Done\" > \"$LOOM_RUN_DIR/result.md\"".to_string()
            },
            cron: "0 20 * * *".to_string(),
            timezone: Some("Asia/Shanghai".to_string()),
            timeout_secs: Some(30),
            conflict_policy: None,
            notify_on_success: Some(true),
            retain_runs: Some(2),
        })
        .unwrap();
        assert!(!rule.enabled);

        let run1 = execute_rule_sync(
            &rule,
            "manual",
            Arc::new(AtomicBool::new(false)),
            None::<fn(&Child)>,
        )
        .unwrap();
        assert_eq!(run1.status, AutomationRunStatus::Success);
        assert!(run1.has_artifact);
        let art = read_run_artifact(&rule.id, Some(&run1.id)).unwrap();
        assert!(art.output_log.contains("secret-123"));
        assert!(art.result_md.unwrap_or_default().contains("Done"));

        // Run 2 more times -> retain_runs=2 prunes oldest run dir
        let _ = execute_rule_sync(
            &rule,
            "manual",
            Arc::new(AtomicBool::new(false)),
            None::<fn(&Child)>,
        )
        .unwrap();
        let _ = execute_rule_sync(
            &rule,
            "manual",
            Arc::new(AtomicBool::new(false)),
            None::<fn(&Child)>,
        )
        .unwrap();
        let runs = load_runs(&rule.id).unwrap();
        assert_eq!(runs.len(), 2);
        assert!(!PathBuf::from(&run1.run_dir).exists());

        std::env::remove_var("LOOM_AUTOMATION_HUB_DIR");
        std::env::remove_var("LOOM_CONFIG_PATH");
    }

    #[test]
    fn test_blocked_stderr_detection() {
        assert!(detect_blocked_stderr("error: action blocked automatically by policy"));
        assert!(detect_blocked_stderr("Permission denied while invoking tool"));
        assert!(!detect_blocked_stderr("successfully checked 3 open issues"));
    }

    #[test]
    fn test_overview_and_toggle() {
        let _guard = ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("loom.json");
        let hub_dir = tmp.path().join("hub");
        let proj_dir = tmp.path().join("project");
        fs::create_dir_all(&proj_dir).unwrap();
        std::env::set_var("LOOM_CONFIG_PATH", &cfg_path);
        std::env::set_var("LOOM_AUTOMATION_HUB_DIR", &hub_dir);

        let mut cfg = LoomStorage::default();
        cfg.cli_tools.push(sample_tool("cli-1", "opencode", "opencode"));
        cfg.templates.push(sample_template("tpl-1", "cli-1", "GitHub Template"));
        cfg.projects.push(sample_project("proj-1", "Demo", &proj_dir));
        fs::write(&cfg_path, serde_json::to_string_pretty(&cfg).unwrap()).unwrap();

        let created = create_rule(AutomationRuleInput {
            id: None,
            name: "GitHub Issues".to_string(),
            description: None,
            enabled: Some(false),
            project_id: "proj-1".to_string(),
            template_id: "tpl-1".to_string(),
            mode: Some(AutomationMode::AgentPrompt),
            payload: "List my open issues".to_string(),
            cron: "0 21 * * *".to_string(),
            timezone: Some("UTC".to_string()),
            timeout_secs: Some(300),
            conflict_policy: Some(ConflictPolicy::Replace),
            notify_on_success: Some(false),
            retain_runs: Some(5),
        })
        .unwrap();
        assert_eq!(created.id, "github-issues");

        let enabled = set_rule_enabled(&created.id, true).unwrap();
        assert!(enabled.enabled);
        let ov = build_overview(&[]).unwrap();
        assert!(ov.feature_enabled);
        assert_eq!(ov.rules.len(), 1);
        assert!(ov.rules[0].next_run_at.is_some());
        assert_eq!(ov.rules[0].agent_kind.as_deref(), Some("opencode"));
        assert!(!set_feature_enabled(false).unwrap());
        let ov_off = build_overview(&[]).unwrap();
        assert!(!ov_off.feature_enabled);
        assert!(ov_off.rules[0].next_run_at.is_none());
        assert!(set_feature_enabled(true).unwrap());
        assert!(delete_rule(&created.id, true).unwrap());

        std::env::remove_var("LOOM_AUTOMATION_HUB_DIR");
        std::env::remove_var("LOOM_CONFIG_PATH");
    }

    #[test]
    fn test_reorder_rules() {
        let _guard = ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let tmp = TempDir::new().unwrap();
        let cfg_path = tmp.path().join("loom.json");
        let hub_dir = tmp.path().join("hub");
        let proj_dir = tmp.path().join("project");
        fs::create_dir_all(&proj_dir).unwrap();
        std::env::set_var("LOOM_CONFIG_PATH", &cfg_path);
        std::env::set_var("LOOM_AUTOMATION_HUB_DIR", &hub_dir);

        let mut cfg = LoomStorage::default();
        cfg.cli_tools.push(sample_tool("cli-1", "agy", "agy"));
        cfg.templates.push(sample_template("tpl-1", "cli-1", "Tpl"));
        cfg.projects.push(sample_project("proj-1", "Demo", &proj_dir));
        fs::write(&cfg_path, serde_json::to_string_pretty(&cfg).unwrap()).unwrap();

        for name in ["alpha", "beta", "gamma"] {
            create_rule(AutomationRuleInput {
                id: None,
                name: name.to_string(),
                description: None,
                enabled: Some(false),
                project_id: "proj-1".to_string(),
                template_id: "tpl-1".to_string(),
                mode: Some(AutomationMode::Command),
                payload: "echo hi".to_string(),
                cron: "0 21 * * *".to_string(),
                timezone: Some("UTC".to_string()),
                timeout_secs: Some(30),
                conflict_policy: None,
                notify_on_success: None,
                retain_runs: None,
            })
            .unwrap();
        }
        assert_eq!(
            build_overview(&[]).unwrap().rules.iter().map(|r| r.rule.name.as_str()).collect::<Vec<_>>(),
            ["alpha", "beta", "gamma"]
        );

        // Move gamma to the front; unknown ids ignored, missing ids kept at tail.
        assert!(reorder_rules(vec!["gamma".to_string(), "ghost".to_string(), "alpha".to_string()]).unwrap());
        assert_eq!(
            build_overview(&[]).unwrap().rules.iter().map(|r| r.rule.name.as_str()).collect::<Vec<_>>(),
            ["gamma", "alpha", "beta"]
        );

        // No-op reorder skips write and returns false.
        assert!(!reorder_rules(vec!["gamma".to_string(), "alpha".to_string(), "beta".to_string()]).unwrap());
        assert!(!reorder_rules(vec!["ghost".to_string()]).unwrap());

        std::env::remove_var("LOOM_AUTOMATION_HUB_DIR");
        std::env::remove_var("LOOM_CONFIG_PATH");
    }
}
