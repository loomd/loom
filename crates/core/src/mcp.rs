//! 跨 Agent 的 MCP 配置适配层（spec 088-087a）。
//!
//! 表驱动登记各已适配 Agent 的 MCP 配置来源（路径 + 键形态），统一读取条目并标注
//! 能力（可写 / 暂不支持）、传输类型（stdio / http）与来源状态；写入仅落在主来源，
//! 采用 merge 保留未编辑字段 + tmp/rename 原子写，模式对齐 `agent_config.rs`。

use crate::i18n;
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use std::sync::mpsc::{RecvTimeoutError, TryRecvError};
use std::time::{Duration, Instant};

/// 单个来源在 Agent 配置面中的角色。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceRole {
    /// 首选来源：写入目标，拥有最高优先级。
    Primary,
    /// 兼容回退来源：仅当首选来源没有任何条目时才生效，只读展示。
    Fallback,
    /// 旧版/旁路来源：只读展示，不参与写入。
    Legacy,
}

/// 一个 Agent 的一条 MCP 配置来源声明。
pub struct McpSourceSpec {
    pub path: fn() -> Result<PathBuf, String>,
    /// 条目映射表在配置 JSON 中的键路径，如 ["mcp"] 或 ["mcp", "servers"]。
    pub key_path: &'static [&'static str],
    pub role: SourceRole,
}

/// 一个 Agent 的 MCP 适配描述符。新增 Agent 只需在此表加一行。
pub struct AgentMcpAdapter {
    pub agent: &'static str,
    pub sources: Vec<McpSourceSpec>,
    /// 条目的启用/停用字段名；None 表示该 Agent 的 schema 不表达启停。
    pub toggle_field: Option<&'static str>,
}

fn opencode_path() -> Result<PathBuf, String> {
    crate::agent_config::opencode_config_path()
}

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| i18n::msg("agent.home_missing"))
}

fn zcode_cli_dir() -> Result<PathBuf, String> {
    let base = match std::env::var("ZCODE_DATA_BASE_DIR") {
        Ok(dir) if !dir.trim().is_empty() => PathBuf::from(dir.trim()),
        _ => home()?.join(".zcode"),
    };
    Ok(base.join("cli"))
}

/// ZCode 运行时真实读取的设置文件（v4.1.x 起 MCP 唯一来源）。旧版 `config.json`
/// 属 v1 遗留，迁移后不再与运行时同步（实机日志确认写入其中的条目不被加载）。
fn zcode_setting_path() -> Result<PathBuf, String> {
    Ok(zcode_cli_dir()?.join("setting.json"))
}

/// mcode 的独立 MCP 文件（与 `agent_config::mcode_config_path` 同源目录，受 MINIMAX_DATA_DIR 覆盖）。
fn mcode_mcp_path() -> Result<PathBuf, String> {
    let minimax_dir = match std::env::var("MINIMAX_DATA_DIR") {
        Ok(dir) if !dir.trim().is_empty() => PathBuf::from(dir.trim()),
        _ => home()?.join(".minimax"),
    };
    Ok(minimax_dir.join("mcp.json"))
}

/// agy（Antigravity CLI）全局 MCP 登记文件。实机确认 `~/.gemini/antigravity/`
/// 下的同名文件是指向本路径的链接，统一以 `config` 路径为准。
fn agy_mcp_path() -> Result<PathBuf, String> {
    Ok(home()?.join(".gemini").join("config").join("mcp_config.json"))
}

/// 已具备 MCP 适配的 Agent 清单（未适配的走 `unsupported` 状态）。
pub fn mcp_adapters() -> Vec<AgentMcpAdapter> {
    vec![
        AgentMcpAdapter {
            agent: "opencode",
            sources: vec![McpSourceSpec {
                path: opencode_path,
                key_path: &["mcp"],
                role: SourceRole::Primary,
            }],
            toggle_field: Some("enabled"),
        },
        AgentMcpAdapter {
            agent: "mcode",
            sources: vec![McpSourceSpec {
                path: mcode_mcp_path,
                key_path: &["mcpServers"],
                role: SourceRole::Primary,
            }],
            // mcode 条目 schema 不表达启停字段。
            toggle_field: None,
        },
        AgentMcpAdapter {
            agent: "zcode",
            // 2026-12-11 实机复核（zcode-app-cli 官方 CONFIGURATION.md + 启动日志）：
            // 运行时每次启动只读 `setting.json` 的 `mcp.servers`；v1 旧文件 `config.json`
            // 与 `~/.agents/mcp.json` 回退均已废弃，不再接入，仅保留此一套来源。
            sources: vec![McpSourceSpec {
                path: zcode_setting_path,
                key_path: &["mcp", "servers"],
                role: SourceRole::Primary,
            }],
            // zcode 官方文档确认条目支持可选 enabled 字段（2026-12-11）。
            toggle_field: Some("enabled"),
        },
        AgentMcpAdapter {
            agent: "agy",
            sources: vec![McpSourceSpec {
                path: agy_mcp_path,
                key_path: &["mcpServers"],
                role: SourceRole::Primary,
            }],
            // agy 条目 schema 不表达启停字段。
            toggle_field: None,
        },
    ]
}

/// 已发现但确认没有 MCP 配置面的 Agent（088 曾登记 agy/mcode，2026-12-11 实机复核后
/// 两者均有自己的 MCP 配置面并移入适配表，此表暂时清空）。
pub const UNSUPPORTED_AGENTS: &[&str] = &[];

pub fn normalize_agent_name(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "mcode" | "minimax" | "minimax code" => "mcode".to_string(),
        "agy" | "antigravity" | "antigravity cli" => "agy".to_string(),
        other => other.to_string(),
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum McpTransport {
    Stdio,
    Http,
    Unknown,
}

/// 从条目 JSON 推断传输类型：显式 type 字段优先，回退按 command/url 形态判断。
pub fn infer_transport(entry: &Value) -> McpTransport {
    if let Some(t) = entry.get("type").and_then(Value::as_str) {
        match t.to_ascii_lowercase().as_str() {
            "local" | "stdio" => return McpTransport::Stdio,
            "remote" | "http" | "sse" => return McpTransport::Http,
            _ => {}
        }
    }
    if entry.get("command").and_then(Value::as_array).is_some() {
        return McpTransport::Stdio;
    }
    // mcode/标准 stdio 形态：command 为字符串 + args 数组。
    if entry
        .get("command")
        .and_then(Value::as_str)
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
    {
        return McpTransport::Stdio;
    }
    if entry.get("url").and_then(Value::as_str).is_some() {
        return McpTransport::Http;
    }
    McpTransport::Unknown
}

#[derive(Debug, Clone, Serialize)]
pub struct McpSourceView {
    pub path: String,
    pub role: String,
    /// "ok" | "missing" | "parse_error" | "bad_shape"
    pub read_state: String,
    /// 该来源当前是否实际生效（回退来源被主来源遮蔽时为 false）。
    pub active: bool,
    pub writable: bool,
    pub entry_count: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct McpEntryView {
    pub name: String,
    pub transport: McpTransport,
    /// 目标摘要：stdio 为命令行拼接，http 为 url。
    pub target: String,
    pub enabled: Option<bool>,
    pub source_path: String,
    /// 原始条目值透传，编辑弹窗以此为底稿，保留未知字段。
    pub raw: Value,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentMcpStatus {
    pub agent: String,
    /// "writable" | "unsupported"
    pub capability: String,
    pub toggle_supported: bool,
    pub sources: Vec<McpSourceView>,
    pub entries: Vec<McpEntryView>,
    /// 结构化状态码，前端据此本地化文案；None 表示正常。
    pub note_code: Option<String>,
    pub note_detail: Option<String>,
}

fn entry_target(entry: &Value) -> String {
    match infer_transport(entry) {
        McpTransport::Stdio => {
            if let Some(arr) = entry.get("command").and_then(Value::as_array) {
                return arr
                    .iter()
                    .filter_map(|v| v.as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
            }
            // mcode/标准 stdio 形态：command 字符串 + args 数组
            if let Some(cmd) = entry.get("command").and_then(Value::as_str) {
                if !cmd.trim().is_empty() {
                    let mut parts = vec![cmd.to_string()];
                    if let Some(args) = entry.get("args").and_then(Value::as_array) {
                        parts.extend(args.iter().filter_map(Value::as_str).map(str::to_string));
                    }
                    return parts.join(" ");
                }
            }
            String::new()
        }
        McpTransport::Http => entry
            .get("url")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        McpTransport::Unknown => String::new(),
    }
}

/// 从配置根对象取出条目映射表（键路径指向的 object）。
pub fn extract_map<'a>(root: &'a Value, key_path: &[&str]) -> Option<&'a Value> {
    let mut cur = root;
    for key in key_path {
        cur = cur.get(*key)?;
    }
    cur.as_object().map(|_| cur)
}

fn ensure_map_mut<'a>(root: &'a mut Value, key_path: &[&str]) -> Option<&'a mut serde_json::Map<String, Value>> {
    let mut cur = root;
    for key in key_path {
        if cur.get(*key).is_none() {
            cur[*key] = Value::Object(Default::default());
        }
        cur = cur.get_mut(*key)?;
        if !cur.is_object() {
            *cur = Value::Object(Default::default());
        }
    }
    cur.as_object_mut()
}

struct LoadedSource {
    spec_path: String,
    role: SourceRole,
    read_state: String,
    /// parse_error 时的原始错误摘要，仅用于诊断展示。
    read_detail: Option<String>,
    entries: Vec<(String, Value)>,
}

fn load_source(spec: &McpSourceSpec) -> LoadedSource {
    let path = match (spec.path)() {
        Ok(p) => p,
        Err(_) => {
            return LoadedSource {
                spec_path: "(unresolved)".to_string(),
                role: spec.role,
                read_state: "missing".to_string(),
                read_detail: None,
                entries: Vec::new(),
            }
        }
    };
    let spec_path = path.to_string_lossy().to_string();
    if !path.is_file() {
        return LoadedSource {
            spec_path,
            role: spec.role,
            read_state: "missing".to_string(),
            read_detail: None,
            entries: Vec::new(),
        };
    }
    let fail = |state: &str, detail: String| LoadedSource {
        spec_path: spec_path.clone(),
        role: spec.role,
        read_state: state.to_string(),
        read_detail: Some(detail),
        entries: Vec::new(),
    };
    let content = match fs::read_to_string(&path) {
        Ok(c) => c,
        Err(e) => return fail("parse_error", e.to_string()),
    };
    let parsed: Value = match serde_json::from_str(content.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(e) => return fail("parse_error", e.to_string()),
    };
    match extract_map(&parsed, spec.key_path) {
        Some(map) => {
            let entries = map
                .as_object()
                .map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
                .unwrap_or_default();
            LoadedSource {
                spec_path,
                role: spec.role,
                read_state: "ok".to_string(),
                read_detail: None,
                entries,
            }
        }
        None => {
            let state = if parsed.get(spec.key_path[0]).is_some() { "bad_shape" } else { "missing" };
            LoadedSource {
                spec_path,
                role: spec.role,
                read_state: state.to_string(),
                read_detail: None,
                entries: Vec::new(),
            }
        }
    }
}

/// 汇总所有已适配 Agent 的 MCP 状态（含未适配 Agent 的明确说明）。
pub fn mcp_overview() -> Vec<AgentMcpStatus> {
    let mut result = Vec::new();

    for adapter in mcp_adapters() {
        let loaded: Vec<LoadedSource> = adapter.sources.iter().map(load_source).collect();
        // 主来源有有效条目即形成遮蔽；Legacy 与 Fallback 仅在无主条目时生效。
        let primary_has_entries = loaded
            .iter()
            .any(|l| l.role == SourceRole::Primary && l.read_state == "ok" && !l.entries.is_empty());

        let mut entries: Vec<McpEntryView> = Vec::new();
        let mut seen_names: Vec<String> = Vec::new();
        let mut sources_view: Vec<McpSourceView> = Vec::new();
        let mut note_code = None;
        let mut note_detail = None;

        for src in &loaded {
            let active = match src.role {
                SourceRole::Primary => src.read_state == "ok",
                SourceRole::Fallback | SourceRole::Legacy => {
                    src.read_state == "ok" && !src.entries.is_empty() && !primary_has_entries
                }
            };
            if src.read_state == "parse_error" || src.read_state == "bad_shape" {
                note_code = Some(format!("mcp.source_{}", src.read_state));
                note_detail = Some(src.read_detail.clone().unwrap_or_else(|| src.spec_path.clone()));
            }
            if src.role != SourceRole::Primary && !src.entries.is_empty() && primary_has_entries {
                note_code = Some("mcp.source_shadowed".to_string());
                note_detail = Some(src.spec_path.clone());
            }
            sources_view.push(McpSourceView {
                path: src.spec_path.clone(),
                role: match src.role {
                    SourceRole::Primary => "primary".to_string(),
                    SourceRole::Fallback => "fallback".to_string(),
                    SourceRole::Legacy => "legacy".to_string(),
                },
                read_state: src.read_state.clone(),
                active,
                writable: src.role == SourceRole::Primary,
                entry_count: src.entries.len(),
            });
            if !active {
                continue;
            }
            for (name, raw) in &src.entries {
                if seen_names.iter().any(|n| n == name) {
                    continue;
                }
                seen_names.push(name.clone());
                let enabled = adapter
                    .toggle_field
                    .and_then(|f| raw.get(f).and_then(Value::as_bool).or(Some(true)));
                entries.push(McpEntryView {
                    name: name.clone(),
                    transport: infer_transport(raw),
                    target: entry_target(raw),
                    enabled,
                    source_path: src.spec_path.clone(),
                    raw: raw.clone(),
                });
            }
        }

        result.push(AgentMcpStatus {
            agent: adapter.agent.to_string(),
            capability: "writable".to_string(),
            toggle_supported: adapter.toggle_field.is_some(),
            sources: sources_view,
            entries,
            note_code,
            note_detail,
        });
    }

    for agent in UNSUPPORTED_AGENTS {
        result.push(AgentMcpStatus {
            agent: agent.to_string(),
            capability: "unsupported".to_string(),
            toggle_supported: false,
            sources: Vec::new(),
            entries: Vec::new(),
            note_code: Some("mcp.agent_unsupported".to_string()),
            note_detail: Some(agent.to_string()),
        });
    }

    result
}

/// 供 `mcp_hub` 等兄弟模块查询适配器的公共入口（未适配返回 None）。
pub fn adapter_for(agent: &str) -> Option<AgentMcpAdapter> {
    let normalized = normalize_agent_name(agent);
    mcp_adapters().into_iter().find(|a| a.agent == normalized)
}

fn find_adapter(agent: &str) -> Result<AgentMcpAdapter, String> {
    let normalized = normalize_agent_name(agent);
    mcp_adapters()
        .into_iter()
        .find(|a| a.agent == normalized)
        .ok_or_else(|| {
            if UNSUPPORTED_AGENTS.contains(&normalized.as_str()) {
                i18n::msgf("mcp.unsupported", &[("name", &normalized)])
            } else {
                i18n::msgf("agent.unsupported", &[("name", &normalized)])
            }
        })
}

fn primary_path(adapter: &AgentMcpAdapter) -> Result<PathBuf, String> {
    let spec = adapter
        .sources
        .iter()
        .find(|s| s.role == SourceRole::Primary)
        .ok_or_else(|| i18n::msgf("mcp.no_primary", &[("name", adapter.agent)]))?;
    (spec.path)()
}

/// 校验并规范化条目：opencode 补全 type，zcode 检查 command/url 至少其一。
pub fn validate_entry(adapter: &AgentMcpAdapter, name: &str, entry: &mut Value) -> Result<(), String> {
    if name.trim().is_empty() {
        return Err(i18n::msg("mcp.name_empty"));
    }
    let obj = entry
        .as_object_mut()
        .ok_or_else(|| i18n::msg("mcp.entry_not_object"))?;
    let has_command = obj
        .get("command")
        .map(|c| {
            if let Some(arr) = c.as_array() {
                arr.iter().any(|v| v.as_str().map(|s| !s.trim().is_empty()).unwrap_or(false))
            } else {
                c.as_str().map(|s| !s.trim().is_empty()).unwrap_or(false)
            }
        })
        .unwrap_or(false);
    let has_url = obj
        .get("url")
        .and_then(Value::as_str)
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if !has_command && !has_url {
        return Err(i18n::msg("mcp.entry_target_missing"));
    }
    if matches!(adapter.agent, "mcode" | "agy" | "zcode") {
        // mcode（MiniMax Code）/ zcode / agy（Antigravity CLI）均为标准 stdio 风格 schema：
        // 字符串 command + args 数组 + env。区别：mcode 显式携带 type（stdio/sse），
        // zcode 严格 schema 要求 type（stdio/http/sse），agy 不写 type。
        // command 与 url 并存时按远程优先处理，与 opencode 分支语义对齐。
        if has_command && !has_url {
            if let Some(arr) = obj.get("command").and_then(Value::as_array).cloned() {
                let mut iter = arr.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
                let head = iter.next().unwrap_or_default().to_string();
                if head.is_empty() {
                    return Err(i18n::msg("mcp.entry_target_missing"));
                }
                let rest: Vec<Value> = iter.map(|s| Value::String(s.to_string())).collect();
                obj.insert("command".to_string(), Value::String(head));
                if rest.is_empty() {
                    obj.remove("args");
                } else {
                    obj.insert("args".to_string(), Value::Array(rest));
                }
            }
            if adapter.agent != "agy" {
                obj.insert("type".to_string(), Value::String("stdio".to_string()));
            }
            obj.remove("url");
            obj.remove("headers");
        } else {
            obj.remove("command");
            obj.remove("args");
            obj.remove("env");
            if adapter.agent == "mcode" && !obj.contains_key("type") {
                obj.insert("type".to_string(), Value::String("sse".to_string()));
            }
            if adapter.agent == "zcode" {
                // zcode 远程 type 只认 http/sse，缺省按 http 处理。
                match obj.get("type").and_then(Value::as_str) {
                    Some(t) if t.eq_ignore_ascii_case("sse") => {
                        obj.insert("type".to_string(), Value::String("sse".to_string()));
                    }
                    _ => {
                        obj.insert("type".to_string(), Value::String("http".to_string()));
                    }
                }
            }
        }
    }
    if adapter.agent == "opencode" {
        let derived = if has_command && !has_url {
            "local"
        } else {
            match obj.get("type").and_then(Value::as_str).map(|t| t.to_ascii_lowercase()) {
                Some(t) if t == "remote" || t == "http" || t == "sse" => "remote",
                Some(t) if t == "local" || t == "stdio" => "local",
                _ => {
                    return Err(i18n::msg("mcp.opencode_type_required"));
                }
            }
        };
        obj.insert("type".to_string(), Value::String(derived.to_string()));
        if derived == "local" {
            obj.remove("url");
        } else {
            obj.remove("command");
            obj.remove("environment");
        }
    }
    Ok(())
}

/// 新增或更新条目：仅写主来源，merge 保留其他键与未编辑字段，tmp+rename 原子写。
pub fn upsert_mcp_entry(agent: &str, name: &str, mut entry: Value) -> Result<String, String> {
    let adapter = find_adapter(agent)?;
    validate_entry(&adapter, name, &mut entry)?;
    let config_file = primary_path(&adapter)?;
    if let Some(parent) = config_file.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }
    let mut root: Value = if config_file.is_file() {
        let content = fs::read_to_string(&config_file).unwrap_or_else(|_| "{}".to_string());
        serde_json::from_str(content.trim_start_matches('\u{feff}')).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };
    if !root.is_object() {
        return Err(i18n::msgf("mcp.source_bad_shape", &[("file", &config_file.to_string_lossy())]));
    }
    let map = ensure_map_mut(&mut root, adapter.sources[0].key_path)
        .ok_or_else(|| i18n::msgf("mcp.source_bad_shape", &[("file", &config_file.to_string_lossy())]))?;
    map.insert(name.trim().to_string(), entry);
    write_atomic(&config_file, &root)?;
    Ok(config_file.to_string_lossy().to_string())
}

/// 删除条目：从该 Agent 的所有可读来源中移除同名键，确保真正生效。
pub fn delete_mcp_entry(agent: &str, name: &str) -> Result<Vec<String>, String> {
    let adapter = find_adapter(agent)?;
    let mut removed_from = Vec::new();
    for spec in &adapter.sources {
        let path = match (spec.path)() {
            Ok(p) => p,
            Err(_) => continue,
        };
        if !path.is_file() {
            continue;
        }
        let content = match fs::read_to_string(&path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let mut root: Value = match serde_json::from_str(content.trim_start_matches('\u{feff}')) {
            Ok(v) => v,
            Err(_) => continue,
        };
        let existed = extract_map(&root, spec.key_path)
            .and_then(Value::as_object)
            .map(|o| o.contains_key(name.trim()))
            .unwrap_or(false);
        if !existed {
            continue;
        }
        if let Some(map) = ensure_map_mut(&mut root, spec.key_path) {
            map.remove(name.trim());
        }
        write_atomic(&path, &root)?;
        removed_from.push(path.to_string_lossy().to_string());
    }
    if removed_from.is_empty() {
        return Err(i18n::msgf("mcp.entry_not_found", &[("name", name)]));
    }
    Ok(removed_from)
}

/// 启停切换：仅 schema 支持启停字段的 Agent 可用（如 opencode `enabled`）。
pub fn set_mcp_enabled(agent: &str, name: &str, enabled: bool) -> Result<String, String> {
    let adapter = find_adapter(agent)?;
    let field = adapter
        .toggle_field
        .ok_or_else(|| i18n::msgf("mcp.toggle_unsupported", &[("name", adapter.agent)]))?;
    let config_file = primary_path(&adapter)?;
    if !config_file.is_file() {
        return Err(i18n::msgf("mcp.entry_not_found", &[("name", name)]));
    }
    let content = fs::read_to_string(&config_file)
        .map_err(|e| i18n::msgf("mcp.read_failed", &[("detail", &e.to_string())]))?;
    let mut root: Value = serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .map_err(|e| i18n::msgf("mcp.source_parse_error", &[("detail", &e.to_string())]))?;
    let hit = extract_map(&root, adapter.sources[0].key_path)
        .and_then(Value::as_object)
        .map(|o| o.contains_key(name.trim()))
        .unwrap_or(false);
    if !hit {
        return Err(i18n::msgf("mcp.entry_not_found", &[("name", name)]));
    }
    if let Some(map) = ensure_map_mut(&mut root, adapter.sources[0].key_path) {
        if let Some(entry) = map.get_mut(name.trim()) {
            entry[field] = Value::Bool(enabled);
        }
    }
    write_atomic(&config_file, &root)?;
    Ok(config_file.to_string_lossy().to_string())
}

pub(crate) fn write_atomic(path: &PathBuf, root: &Value) -> Result<(), String> {
    let formatted = serde_json::to_string_pretty(root)
        .map_err(|e| i18n::msgf("agent.serialize_failed", &[("file", &path.to_string_lossy()), ("detail", &e.to_string())]))?;
    let tmp_file = path.with_extension("json.tmp");
    fs::write(&tmp_file, &formatted)
        .map_err(|e| i18n::msgf("agent.write_tmp_failed", &[("file", &path.to_string_lossy()), ("detail", &e.to_string())]))?;
    fs::rename(&tmp_file, path)
        .map_err(|e| i18n::msgf("agent.rename_failed", &[("file", &path.to_string_lossy()), ("detail", &e.to_string())]))?;
    Ok(())
}

// ---- 测活（连通性探测，spec 088 增补 2026-12-11）----
//
// 仅由用户在控制台显式点击触发（对齐「禁止自动探测/启动时探测」约束）：
// stdio 条目短暂拉起进程做 JSON-RPC initialize 握手后立即终止；
// http/sse 条目向 url 发 initialize POST，必要时对 sse 回退 GET 事件流。

/// stdio 握手总超时（含进程启动）
const PROBE_STDIO_TIMEOUT_SECS: u64 = 10;
/// 单次 HTTP 请求超时
const PROBE_HTTP_TIMEOUT_SECS: u64 = 8;

#[derive(Debug, Clone, Serialize)]
pub struct McpProbeResult {
    pub agent: String,
    pub name: String,
    /// "alive" | "dead"
    pub state: String,
    /// 结构化原因码（alive 时为空串），前端据此本地化；dead 时另附 detail。
    pub code: String,
    /// 技术细节：alive 为 serverInfo 摘要，dead 为原始错误。
    pub detail: String,
    pub latency_ms: u64,
}

fn initialize_payload() -> Value {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": { "name": "loom-console", "version": env!("CARGO_PKG_VERSION") }
        }
    })
}

/// 识别一行 JSON-RPC 响应：仅接受 id=1 且带 result/error 的消息。
fn parse_handshake(line: &str) -> Option<Value> {
    let v: Value = serde_json::from_str(line.trim()).ok()?;
    if v.get("id").and_then(Value::as_i64) == Some(1) && (v.get("result").is_some() || v.get("error").is_some()) {
        Some(v)
    } else {
        None
    }
}

/// 从响应体提取 JSON-RPC 消息：支持纯 JSON 与 SSE（`data:` 行）两种回包。
fn extract_jsonrpc(text: &str) -> Option<Value> {
    if let Some(v) = parse_handshake(text) {
        return Some(v);
    }
    for line in text.lines() {
        if let Some(payload) = line.strip_prefix("data:") {
            if let Some(v) = parse_handshake(payload) {
                return Some(v);
            }
        }
    }
    None
}

/// 取条目环境变量（兼容 mcode/agy 的 `env` 与 opencode 的 `environment`）。
fn env_of(raw: &Value) -> Vec<(String, String)> {
    for key in ["env", "environment"] {
        if let Some(map) = raw.get(key).and_then(Value::as_object) {
            return map
                .iter()
                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                .collect();
        }
    }
    Vec::new()
}

/// 归一化 stdio 启动参数：兼容数组 command（opencode/zcode）与字符串 command + args（mcode/agy）。
fn command_parts(raw: &Value) -> Option<(String, Vec<String>)> {
    let parts: Vec<String> = match raw.get("command") {
        Some(Value::Array(arr)) => arr.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        Some(Value::String(s)) => {
            let mut out = vec![s.clone()];
            if let Some(args) = raw.get("args").and_then(Value::as_array) {
                out.extend(args.iter().filter_map(Value::as_str).map(str::to_string));
            }
            out
        }
        _ => return None,
    };
    let mut it = parts.into_iter();
    let head = it.next()?.trim().to_string();
    if head.is_empty() {
        return None;
    }
    Some((head, it.collect()))
}

/// 构造 stdio 启动命令。返回 (Command, 是否经 cmd 壳包装)，壳包装用于 .cmd/.bat 入口。
#[cfg(target_os = "windows")]
fn build_stdio_command(
    program: &str,
    args: &[String],
    env: &[(String, String)],
) -> (std::process::Command, bool) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let resolved = which::which(program).unwrap_or_else(|_| std::path::PathBuf::from(program));
    let ext = resolved
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let (mut cmd, wrapped) = if ext == "cmd" || ext == "bat" {
        let mut c = std::process::Command::new("cmd");
        c.arg("/C").arg(&resolved);
        (c, true)
    } else {
        (std::process::Command::new(&resolved), false)
    };
    cmd.args(args);
    for (k, v) in env {
        cmd.env(k, v);
    }
    cmd.creation_flags(CREATE_NO_WINDOW);
    (cmd, wrapped)
}

#[cfg(not(target_os = "windows"))]
fn build_stdio_command(
    program: &str,
    args: &[String],
    env: &[(String, String)],
) -> (std::process::Command, bool) {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    for (k, v) in env {
        cmd.env(k, v);
    }
    (cmd, false)
}

/// 终止探测进程；经 cmd 壳启动时用 taskkill /T 清整棵子进程树（npx -> node）。
#[allow(unused_mut, unused_variables)]
fn kill_probe_child(mut child: std::process::Child, wrapped: bool) {
    let pid = child.id();
    let _ = child.kill();
    let _ = child.wait();
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if wrapped {
            let _ = std::process::Command::new("taskkill")
                .args(["/F", "/T", &format!("/PID {pid}")])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
    }
}

fn probe_result(agent: &str, name: &str, started: Instant, state: &str, code: &str, detail: String) -> McpProbeResult {
    McpProbeResult {
        agent: agent.to_string(),
        name: name.to_string(),
        state: state.to_string(),
        code: code.to_string(),
        detail,
        latency_ms: started.elapsed().as_millis() as u64,
    }
}

fn probe_stdio(agent: &str, name: &str, raw: &Value, started: Instant) -> McpProbeResult {
    let dead = |code: &str, detail: String| probe_result(agent, name, started, "dead", code, detail);
    let Some((program, args)) = command_parts(raw) else {
        return dead("mcp.probe.no_command", String::new());
    };
    let (mut cmd, wrapped) = build_stdio_command(&program, &args, &env_of(raw));
    cmd.stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null());
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return dead("mcp.probe.spawn_failed", e.to_string()),
    };
    // stdin 需保持打开：stdio MCP 服务器在 EOF 时会自行退出。
    let mut sink = child.stdin.take();
    let reader = child.stdout.take().map(|out| {
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        std::thread::spawn(move || {
            for line in std::io::BufReader::new(out).lines() {
                match line {
                    Ok(l) => {
                        if tx.send(l).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });
        rx
    });
    let Some(rx) = reader else {
        kill_probe_child(child, wrapped);
        return dead("mcp.probe.no_pipe", String::new());
    };
    let payload = serde_json::to_string(&initialize_payload()).unwrap_or_default();
    let write_result = sink
        .as_mut()
        .map(|s| s.write_all(format!("{payload}\n").as_bytes()).and_then(|_| s.flush()))
        .unwrap_or_else(|| Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "stdin closed")));
    if let Err(e) = write_result {
        kill_probe_child(child, wrapped);
        return dead("mcp.probe.write_failed", e.to_string());
    }
    let from_resp = |resp: &Value| -> McpProbeResult {
        if let Some(result) = resp.get("result") {
            let detail = result
                .get("serverInfo")
                .map(|si| {
                    [si.get("name").and_then(Value::as_str), si.get("version").and_then(Value::as_str)]
                        .into_iter()
                        .flatten()
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .unwrap_or_default();
            probe_result(agent, name, started, "alive", "", detail)
        } else {
            let detail = resp
                .get("error")
                .and_then(|e| e.get("message").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_else(|| "initialize error".to_string());
            probe_result(agent, name, started, "dead", "mcp.probe.rejected", detail)
        }
    };
    let deadline = started + Duration::from_secs(PROBE_STDIO_TIMEOUT_SECS);
    // 循环内只产出结果，清理（stdin 关闭、进程终止）统一放在循环后，避免 child/sink 多次移动。
    let outcome = loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break dead("mcp.probe.timeout", String::new());
        }
        match rx.recv_timeout(remaining) {
            Ok(line) => {
                if let Some(resp) = parse_handshake(&line) {
                    break from_resp(&resp);
                }
            }
            Err(RecvTimeoutError::Timeout) => break dead("mcp.probe.timeout", String::new()),
            Err(RecvTimeoutError::Disconnected) => {
                // 读线程退出（进程结束/管道关闭）：先清积压，再无消息则判 EOF。
                match rx.try_recv() {
                    Ok(line) => {
                        if let Some(resp) = parse_handshake(&line) {
                            break from_resp(&resp);
                        }
                    }
                    Err(TryRecvError::Empty) => continue,
                    Err(TryRecvError::Disconnected) => break dead("mcp.probe.eof", String::new()),
                }
            }
        }
    };
    drop(sink);
    kill_probe_child(child, wrapped);
    outcome
}

fn probe_http(agent: &str, name: &str, raw: &Value, started: Instant) -> McpProbeResult {
    let dead = |code: &str, detail: String| probe_result(agent, name, started, "dead", code, detail);
    let url = raw.get("url").and_then(Value::as_str).unwrap_or("").trim().to_string();
    if url.is_empty() {
        return dead("mcp.probe.no_url", String::new());
    }
    let Ok(client) = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(PROBE_HTTP_TIMEOUT_SECS))
        .build()
    else {
        return dead("mcp.probe.client_failed", String::new());
    };
    let is_sse = raw
        .get("type")
        .and_then(Value::as_str)
        .map(|t| t.eq_ignore_ascii_case("sse"))
        .unwrap_or(false);
    let mut req = client
        .post(&url)
        .json(&initialize_payload())
        .header("accept", "application/json, text/event-stream");
    if let Some(headers) = raw.get("headers").and_then(Value::as_object) {
        for (k, v) in headers {
            if let Some(val) = v.as_str() {
                req = req.header(k.as_str(), val);
            }
        }
    }
    match req.send().map(|r| {
        let status = r.status();
        let text = r.text().unwrap_or_default();
        (status, text)
    }) {
        Ok((status, text)) if status.is_success() => {
            if let Some(resp) = extract_jsonrpc(&text) {
                if let Some(result) = resp.get("result") {
                    let detail = result
                        .get("serverInfo")
                        .map(|si| {
                            [si.get("name").and_then(Value::as_str), si.get("version").and_then(Value::as_str)]
                                .into_iter()
                                .flatten()
                                .collect::<Vec<_>>()
                                .join(" ")
                        })
                        .unwrap_or_default();
                    return probe_result(agent, name, started, "alive", "", detail);
                }
                let detail = resp
                    .get("error")
                    .and_then(|e| e.get("message").and_then(Value::as_str).map(str::to_string))
                    .unwrap_or_else(|| "initialize error".to_string());
                return dead("mcp.probe.rejected", detail);
            }
            // 202/空回包但连接建立：streamable-http 网关的宽松判活
            if status == reqwest::StatusCode::ACCEPTED || text.contains("event: endpoint") {
                return probe_result(agent, name, started, "alive", "", format!("HTTP {}", status.as_u16()));
            }
            dead("mcp.probe.http_bad_response", format!("HTTP {}", status.as_u16()))
        }
        Ok((status, _)) => dead("mcp.probe.http_status", format!("HTTP {}", status.as_u16())),
        Err(e) => {
            // 旧版 SSE 传输：POST 不通时回退 GET 事件流，能建立即视为存活。
            if is_sse {
                if let Ok(g) = client.get(&url).header("accept", "text/event-stream").send() {
                    if g.status().is_success() {
                        return probe_result(agent, name, started, "alive", "", "sse stream".to_string());
                    }
                    return dead("mcp.probe.http_status", format!("HTTP {}", g.status().as_u16()));
                }
            }
            dead("mcp.probe.http_failed", e.to_string())
        }
    }
}

/// 从 Agent 的可读来源按表顺序取同名条目原始值（主来源优先）。
pub fn find_raw_entry(adapter: &AgentMcpAdapter, name: &str) -> Option<Value> {
    for spec in &adapter.sources {
        let src = load_source(spec);
        if src.read_state != "ok" {
            continue;
        }
        if let Some((_, raw)) = src.entries.iter().find(|(k, _)| k == name) {
            return Some(raw.clone());
        }
    }
    None
}

/// 对任意条目原始 JSON 执行握手测活（stdio 拉起 initialize / http(sse) initialize 请求）。
pub fn probe_raw_entry(owner: &str, name: &str, raw: &Value) -> McpProbeResult {
    let started = Instant::now();
    match infer_transport(raw) {
        McpTransport::Stdio => probe_stdio(owner, name, raw, started),
        McpTransport::Http => probe_http(owner, name, raw, started),
        McpTransport::Unknown => probe_result(owner, name, started, "dead", "mcp.probe.unknown_transport", String::new()),
    }
}

/// 对单个条目测活：stdio 拉起握手 / http(sse) initialize 请求。不修改任何配置。
pub fn probe_mcp_entry(agent: &str, name: &str) -> Result<McpProbeResult, String> {
    let adapter = find_adapter(agent)?;
    let raw = find_raw_entry(&adapter, name)
        .ok_or_else(|| i18n::msgf("mcp.entry_not_found", &[("name", name)]))?;
    Ok(probe_raw_entry(agent, name, &raw))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_infer_transport() {
        assert_eq!(infer_transport(&serde_json::json!({"type": "local", "command": ["npx", "x"]})), McpTransport::Stdio);
        assert_eq!(infer_transport(&serde_json::json!({"type": "remote", "url": "https://a"})), McpTransport::Http);
        assert_eq!(infer_transport(&serde_json::json!({"command": ["node"]})), McpTransport::Stdio);
        assert_eq!(infer_transport(&serde_json::json!({"command": "node", "args": ["x"]})), McpTransport::Stdio);
        assert_eq!(infer_transport(&serde_json::json!({"url": "http://b"})), McpTransport::Http);
        assert_eq!(infer_transport(&serde_json::json!({"foo": 1})), McpTransport::Unknown);
    }

    #[test]
    fn test_validate_entry_mcode_stdio_shape() {
        let adapter = mcp_adapters().into_iter().find(|a| a.agent == "mcode").unwrap();
        // 前端统一传 command 数组，mcode 归一化为字符串 command + args。
        let mut entry = serde_json::json!({"command": ["cmd", "/c", "npx -y x"], "env": {"K": "V"}});
        validate_entry(&adapter, "srv", &mut entry).unwrap();
        assert_eq!(entry["command"], "cmd");
        assert_eq!(entry["args"], serde_json::json!(["/c", "npx -y x"]));
        assert_eq!(entry["type"], "stdio");
        assert_eq!(entry["env"]["K"], "V");
        // 远程：url 条目补 sse 并清掉本地字段。
        let mut remote = serde_json::json!({"url": "http://x", "command": "stale"});
        validate_entry(&adapter, "r", &mut remote).unwrap();
        assert_eq!(remote["type"], "sse");
        assert!(remote.get("command").is_none());
        // 字符串 command 直接可用。
        let mut direct = serde_json::json!({"command": "node", "args": ["s.js"]});
        validate_entry(&adapter, "d", &mut direct).unwrap();
        assert_eq!(direct["command"], "node");
        assert_eq!(direct["args"], serde_json::json!(["s.js"]));
        let mut bad = serde_json::json!({"args": []});
        assert!(validate_entry(&adapter, "bad", &mut bad).is_err());
    }

    #[test]
    fn test_validate_entry_opencode_derives_type() {
        let adapter = mcp_adapters().into_iter().find(|a| a.agent == "opencode").unwrap();
        let mut entry = serde_json::json!({"command": ["npx", "-y", "srv"], "extra": 1});
        validate_entry(&adapter, "srv", &mut entry).unwrap();
        assert_eq!(entry["type"], "local");
        assert_eq!(entry["extra"], 1);

        let mut remote = serde_json::json!({"type": "remote", "url": "https://x", "headers": {}});
        validate_entry(&adapter, "r", &mut remote).unwrap();
        assert_eq!(remote["type"], "remote");

        let mut bad = serde_json::json!({"args": []});
        assert!(validate_entry(&adapter, "bad", &mut bad).is_err());
    }

    #[test]
    fn test_ensure_map_mut_preserves_siblings() {
        let mut root = serde_json::json!({
            "provider": {"keep": true},
            "mcp": {"figma": {"command": ["npx", "figma"], "type": "local"}}
        });
        let map = ensure_map_mut(&mut root, &["mcp"]).unwrap();
        map.insert("new".to_string(), serde_json::json!({"type": "local", "command": ["node"]}));
        assert_eq!(root["provider"]["keep"], true);
        assert_eq!(root["mcp"]["figma"]["command"][0], "npx");
        assert!(root["mcp"]["new"].is_object());
    }

    #[test]
    fn test_ensure_map_mut_creates_nested_path() {
        let mut root = serde_json::json!({"other": 1});
        let map = ensure_map_mut(&mut root, &["mcp", "servers"]).unwrap();
        map.insert("a".to_string(), serde_json::json!({"command": ["x"]}));
        assert_eq!(root["other"], 1);
        assert_eq!(root["mcp"]["servers"]["a"]["command"][0], "x");
    }

    #[test]
    fn test_overview_shape() {
        let overview = mcp_overview();
        assert_eq!(overview.len(), 4);
        assert!(overview.iter().all(|s| !s.agent.is_empty()));
        assert_eq!(overview.iter().filter(|s| s.capability == "writable").count(), 4);
        let agy = overview.iter().find(|s| s.agent == "agy").unwrap();
        assert_eq!(agy.capability, "writable");
        assert_eq!(agy.sources.len(), 1);
        let zcode = mcp_adapters().into_iter().find(|a| a.agent == "zcode").unwrap();
        assert_eq!(zcode.sources.len(), 1);
    }

    #[test]
    fn test_zcode_source_is_setting_json() {
        // 回归：v1 的 config.json 不再被运行时读取，来源必须锁定 setting.json。
        let adapter = mcp_adapters().into_iter().find(|a| a.agent == "zcode").unwrap();
        let path = (adapter.sources[0].path)().unwrap();
        assert_eq!(path.file_name().and_then(|n| n.to_str()), Some("setting.json"));
        assert_eq!(adapter.sources[0].key_path, &["mcp", "servers"]);
    }

    #[test]
    fn test_validate_entry_agy_stdio_shape() {
        let adapter = mcp_adapters().into_iter().find(|a| a.agent == "agy").unwrap();
        // 数组 command 归一化为字符串 + args，且 agy 不注入 type 字段。
        let mut entry = serde_json::json!({"command": ["python.exe", "-m", "srv"], "env": {"K": "V"}});
        validate_entry(&adapter, "srv", &mut entry).unwrap();
        assert_eq!(entry["command"], "python.exe");
        assert_eq!(entry["args"], serde_json::json!(["-m", "srv"]));
        assert_eq!(entry["env"]["K"], "V");
        assert!(entry.get("type").is_none());
        // 远程：仅保留 url 族字段，不注入 type。
        let mut remote = serde_json::json!({"url": "http://x", "command": "stale", "headers": {}});
        validate_entry(&adapter, "r", &mut remote).unwrap();
        assert!(remote.get("command").is_none());
        assert!(remote.get("type").is_none());
        assert!(remote.get("headers").is_some());
        let mut bad = serde_json::json!({"args": ["x"]});
        assert!(validate_entry(&adapter, "bad", &mut bad).is_err());
    }

    #[test]
    fn test_probe_helpers() {
        // 数组 command（opencode/zcode 形态）
        let arr = serde_json::json!({"command": ["npx", "-y", "srv"], "environment": {"A": "B"}});
        assert_eq!(command_parts(&arr).unwrap().0, "npx");
        assert_eq!(command_parts(&arr).unwrap().1, vec!["-y".to_string(), "srv".to_string()]);
        assert_eq!(env_of(&arr), vec![("A".to_string(), "B".to_string())]);
        // 字符串 command + args（mcode/agy 形态）
        let s = serde_json::json!({"command": "node", "args": ["server.js"], "env": {"K": "V"}});
        assert_eq!(command_parts(&s).unwrap().0, "node");
        assert_eq!(command_parts(&s).unwrap().1, vec!["server.js".to_string()]);
        assert_eq!(env_of(&s), vec![("K".to_string(), "V".to_string())]);
        assert!(command_parts(&serde_json::json!({"command": "  "})).is_none());
        // 握手消息识别：id=1 的 result/error 才算，通知与其它 id 忽略。
        assert!(parse_handshake("{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}").is_some());
        assert!(parse_handshake("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}").is_none());
        assert!(parse_handshake("{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{}}").is_none());
        // SSE 回包中的 data: 行
        let sse = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"serverInfo\":{\"name\":\"x\"}}}\n";
        let got = extract_jsonrpc(sse).expect("should parse sse data line");
        assert_eq!(got["result"]["serverInfo"]["name"], "x");
    }

    #[test]
    fn test_probe_unsupported_agent_errors() {
        // 未适配 Agent 在读取任何文件前即返回结构化错误。
        assert!(probe_mcp_entry("no-such-agent", "x").is_err());
    }
}
