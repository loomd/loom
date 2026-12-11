//! 跨 Agent 的 MCP 配置适配层（spec 088-087a）。
//!
//! 表驱动登记各已适配 Agent 的 MCP 配置来源（路径 + 键形态），统一读取条目并标注
//! 能力（可写 / 暂不支持）、传输类型（stdio / http）与来源状态；写入仅落在主来源，
//! 采用 merge 保留未编辑字段 + tmp/rename 原子写，模式对齐 `agent_config.rs`。

use crate::i18n;
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;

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

fn zcode_user_config_path() -> Result<PathBuf, String> {
    Ok(zcode_cli_dir()?.join("config.json"))
}

fn zcode_legacy_setting_path() -> Result<PathBuf, String> {
    Ok(zcode_cli_dir()?.join("setting.json"))
}

fn shared_agents_mcp_path() -> Result<PathBuf, String> {
    Ok(home()?.join(".agents").join("mcp.json"))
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
            agent: "zcode",
            sources: vec![
                McpSourceSpec {
                    path: zcode_user_config_path,
                    key_path: &["mcp", "servers"],
                    role: SourceRole::Primary,
                },
                McpSourceSpec {
                    path: zcode_legacy_setting_path,
                    key_path: &["mcp", "servers"],
                    role: SourceRole::Legacy,
                },
                McpSourceSpec {
                    path: shared_agents_mcp_path,
                    key_path: &["mcpServers"],
                    role: SourceRole::Fallback,
                },
            ],
            toggle_field: None,
        },
    ]
}

/// 已发现但确认没有 MCP 配置面的 Agent（088 实机调研结论）。
pub const UNSUPPORTED_AGENTS: &[&str] = &["agy", "mcode"];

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
        McpTransport::Stdio => entry
            .get("command")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_str())
                    .collect::<Vec<_>>()
                    .join(" ")
            })
            .unwrap_or_default(),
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
        .and_then(Value::as_array)
        .map(|arr| arr.iter().any(|v| v.as_str().map(|s| !s.trim().is_empty()).unwrap_or(false)))
        .unwrap_or(false);
    let has_url = obj
        .get("url")
        .and_then(Value::as_str)
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if !has_command && !has_url {
        return Err(i18n::msg("mcp.entry_target_missing"));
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

fn write_atomic(path: &PathBuf, root: &Value) -> Result<(), String> {
    let formatted = serde_json::to_string_pretty(root)
        .map_err(|e| i18n::msgf("agent.serialize_failed", &[("file", &path.to_string_lossy()), ("detail", &e.to_string())]))?;
    let tmp_file = path.with_extension("json.tmp");
    fs::write(&tmp_file, &formatted)
        .map_err(|e| i18n::msgf("agent.write_tmp_failed", &[("file", &path.to_string_lossy()), ("detail", &e.to_string())]))?;
    fs::rename(&tmp_file, path)
        .map_err(|e| i18n::msgf("agent.rename_failed", &[("file", &path.to_string_lossy()), ("detail", &e.to_string())]))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_infer_transport() {
        assert_eq!(infer_transport(&serde_json::json!({"type": "local", "command": ["npx", "x"]})), McpTransport::Stdio);
        assert_eq!(infer_transport(&serde_json::json!({"type": "remote", "url": "https://a"})), McpTransport::Http);
        assert_eq!(infer_transport(&serde_json::json!({"command": ["node"]})), McpTransport::Stdio);
        assert_eq!(infer_transport(&serde_json::json!({"url": "http://b"})), McpTransport::Http);
        assert_eq!(infer_transport(&serde_json::json!({"foo": 1})), McpTransport::Unknown);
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
        assert_eq!(overview.iter().filter(|s| s.capability == "writable").count(), 2);
        let agy = overview.iter().find(|s| s.agent == "agy").unwrap();
        assert_eq!(agy.capability, "unsupported");
        let zcode = mcp_adapters().into_iter().find(|a| a.agent == "zcode").unwrap();
        assert_eq!(zcode.sources.len(), 3);
    }
}
