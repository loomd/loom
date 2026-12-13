//! MCP 商店（精选目录 + 标准 MCP Registry v0.1 客户端）。
//!
//! 设计要点：
//! - 双层目录：内置精选常用 MCP（`curated`）零网络延迟且带清晰参数模板；
//!   标准 Registry v0.1（`github` / `official` / `custom`）直连远端实时搜索。
//! - 安全约束：运行时环境探测严格只调用 `which::which`，绝不执行任何外部二进制。
//! - 配置持久化在 `~/.loom/mcp-registry.json`（受 `LOOM_MCP_HUB_DIR` 测试沙箱隔离）。

use crate::i18n;
use crate::mcp;
use crate::mcp_hub;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::RwLock;
use std::time::{Duration, SystemTime};

pub const REGISTRY_SETTINGS_FILE_NAME: &str = "mcp-registry.json";
pub const SOURCE_CURATED: &str = "curated";
pub const SOURCE_GITHUB: &str = "github";
pub const SOURCE_OFFICIAL: &str = "official";
pub const SOURCE_CUSTOM: &str = "custom";

pub const GITHUB_REGISTRY_BASE_URL: &str = "https://api.mcp.github.com";
pub const OFFICIAL_REGISTRY_BASE_URL: &str = "https://registry.modelcontextprotocol.io";

const DEFAULT_PAGE_LIMIT: u32 = 24;
const GITHUB_PAGE_LIMIT: u32 = 12;
const MAX_PAGE_LIMIT: u32 = 100;
const HTTP_CONNECT_TIMEOUT_SECS: u64 = 10;
// GitHub Registry 列表接口会在每条 _meta 中内嵌完整 README（单页 24 条可达 ~1.1MB 且未压缩），
// 12 秒总超时在常规网络下极易在读取响应体时中途掐断并触发 "error decoding response body"。
const HTTP_TIMEOUT_SECS: u64 = 60;

/// MCP 商店用户配置（持久化至 `~/.loom/mcp-registry.json`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegistrySettings {
    #[serde(default = "default_source")]
    pub default_source: String,
    #[serde(default)]
    pub custom_url: Option<String>,
    #[serde(default = "default_sync_targets")]
    pub last_sync_targets: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detected_runtimes: Option<Vec<String>>,
}

fn default_source() -> String {
    SOURCE_CURATED.to_string()
}

fn default_sync_targets() -> Vec<String> {
    vec!["all".to_string()]
}

impl Default for RegistrySettings {
    fn default() -> Self {
        Self {
            default_source: default_source(),
            custom_url: None,
            last_sync_targets: default_sync_targets(),
            detected_runtimes: None,
        }
    }
}

/// 安装参数 / 密钥字段描述。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegistryInputVar {
    pub name: String,
    pub label: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub secret: bool,
    #[serde(default)]
    pub default_value: Option<String>,
    #[serde(default)]
    pub value_template: Option<String>,
    #[serde(default)]
    pub placeholder: Option<String>,
    /// `"arg" | "env" | "header" | "url_var"`
    pub kind: String,
    #[serde(default)]
    pub suggested_loom_key: Option<String>,
}

/// 单个可执行或远程安装方式。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegistryInstallOption {
    pub id: String,
    pub label: String,
    /// `"stdio" | "http" | "sse"`
    pub kind: String,
    #[serde(default)]
    pub runtime: Option<String>,
    #[serde(default)]
    pub package_type: Option<String>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args_template: Vec<String>,
    #[serde(default)]
    pub env_template: BTreeMap<String, String>,
    #[serde(default)]
    pub url_template: Option<String>,
    #[serde(default)]
    pub headers_template: BTreeMap<String, String>,
    #[serde(default)]
    pub inputs: Vec<RegistryInputVar>,
}

/// 归一化后的商店 Server 条目。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegistryServerItem {
    pub id: String,
    pub suggested_name: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub description_zh: Option<String>,
    pub category: String,
    pub source: String,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub official_verified: bool,
    #[serde(default)]
    pub stars: Option<u64>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub website_url: Option<String>,
    #[serde(default)]
    pub repository_url: Option<String>,
    #[serde(default)]
    pub install_options: Vec<RegistryInstallOption>,
}

/// 商店搜索分页结果。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RegistryPage {
    pub source: String,
    pub items: Vec<RegistryServerItem>,
    #[serde(default)]
    pub next_cursor: Option<String>,
    #[serde(default)]
    pub total_count: Option<u64>,
    #[serde(default)]
    pub available_runtimes: Vec<String>,
}

// ---------------------------------------------------------------------------
// 配置路径、校验与持久化
// ---------------------------------------------------------------------------

pub fn settings_path() -> Result<PathBuf, String> {
    Ok(mcp_hub::hub_dir()?.join(REGISTRY_SETTINGS_FILE_NAME))
}

pub fn load_settings() -> Result<RegistrySettings, String> {
    let path = settings_path()?;
    if !path.is_file() {
        return Ok(RegistrySettings::default());
    }
    let content =
        fs::read_to_string(&path).map_err(|e| i18n::msgf("mcp.read_failed", &[("detail", &e.to_string())]))?;
    let mut parsed: RegistrySettings = serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .map_err(|e| i18n::msgf("mcp.source_parse_error", &[("detail", &e.to_string())]))?;
    parsed.default_source = normalize_source(&parsed.default_source)
        .unwrap_or(SOURCE_CURATED)
        .to_string();
    if let Some(url) = parsed.custom_url.as_deref() {
        if let Ok(cleaned) = normalize_registry_base_url(url) {
            parsed.custom_url = Some(cleaned);
        } else {
            parsed.custom_url = None;
        }
    }
    if parsed.last_sync_targets.is_empty() {
        parsed.last_sync_targets = default_sync_targets();
    }
    Ok(parsed)
}

pub fn save_settings(settings: &RegistrySettings) -> Result<RegistrySettings, String> {
    let source = normalize_source(&settings.default_source)
        .ok_or_else(|| i18n::msgf("registry.source_unknown", &[("source", &settings.default_source)]))?
        .to_string();

    let custom_url = match settings.custom_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => Some(normalize_registry_base_url(raw)?),
        None => None,
    };
    if source == SOURCE_CUSTOM && custom_url.is_none() {
        return Err(i18n::msg("registry.custom_url_empty"));
    }

    let targets = if settings.last_sync_targets.is_empty() {
        default_sync_targets()
    } else {
        settings
            .last_sync_targets
            .iter()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
            .collect()
    };

    // 保存设置时若调用方未显式携带 detected_runtimes，自动保留磁盘已持久化的探测结果。
    let detected_runtimes = match &settings.detected_runtimes {
        Some(list) => Some(list.clone()),
        None => load_settings().ok().and_then(|s| s.detected_runtimes),
    };

    let cleaned = RegistrySettings {
        default_source: source,
        custom_url,
        last_sync_targets: if targets.is_empty() {
            default_sync_targets()
        } else {
            targets
        },
        detected_runtimes,
    };

    let path = settings_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }
    let root = serde_json::to_value(&cleaned).map_err(|e| e.to_string())?;
    mcp::write_atomic(&path, &root)?;

    if let Some(ref list) = cleaned.detected_runtimes {
        let mtime = file_mtime(&path);
        if let Ok(mut guard) = RUNTIME_CACHE.write() {
            *guard = Some((path, mtime, list.clone()));
        }
    }
    Ok(cleaned)
}

fn normalize_source(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | SOURCE_CURATED => Some(SOURCE_CURATED),
        SOURCE_GITHUB => Some(SOURCE_GITHUB),
        SOURCE_OFFICIAL => Some(SOURCE_OFFICIAL),
        SOURCE_CUSTOM => Some(SOURCE_CUSTOM),
        _ => None,
    }
}

/// 规范化 Registry Base URL：校验 `http://` / `https://` 前缀并剔除尾部 `/v0.1/servers`、`/v0.1` 与斜杠。
pub fn normalize_registry_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(i18n::msg("registry.custom_url_empty"));
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Err(i18n::msg("registry.custom_url_invalid"));
    }
    let after_scheme = trimmed.split_once("://").map(|(_, rest)| rest).unwrap_or("");
    let host = after_scheme.split('/').next().unwrap_or("").trim();
    if host.is_empty() {
        return Err(i18n::msg("registry.custom_url_invalid"));
    }

    let mut base = trimmed.trim_end_matches('/').to_string();
    for suffix in ["/v0.1/servers", "/v0.1"] {
        if base.to_ascii_lowercase().ends_with(suffix) {
            let keep = base.len() - suffix.len();
            base.truncate(keep);
            base = base.trim_end_matches('/').to_string();
        }
    }
    Ok(base)
}

// ---------------------------------------------------------------------------
// 运行时环境探测与持久化缓存（严格只用 which，绝不执行二进制）
// ---------------------------------------------------------------------------

type RuntimeCacheEntry = (PathBuf, Option<SystemTime>, Vec<String>);

static RUNTIME_CACHE: RwLock<Option<RuntimeCacheEntry>> = RwLock::new(None);

fn file_mtime(path: &PathBuf) -> Option<SystemTime> {
    fs::metadata(path).ok().and_then(|m| m.modified().ok())
}

pub fn detect_runtimes() -> Vec<String> {
    const CANDIDATES: &[&str] = &["npx", "uvx", "uv", "docker", "dnx"];
    CANDIDATES
        .iter()
        .filter(|&&cmd| which::which(cmd).is_ok())
        .map(|&cmd| cmd.to_string())
        .collect()
}

/// 获取或探测本机 MCP 运行时列表。
///
/// - 默认 (`force_refresh = false`) 优先命中进程级缓存或 `~/.loom/mcp-registry.json` 中的持久化记录，
///   仅当尚未探测过或缓存失效时才执行一次 `which::which` 并持久化写回。
/// - `force_refresh = true`（用户主动点击刷新）强制重新探测并覆盖持久化记录。
pub fn get_or_detect_runtimes(force_refresh: bool) -> Vec<String> {
    let path = settings_path().ok();

    if !force_refresh {
        if let Some(ref current_path) = path {
            let current_mtime = file_mtime(current_path);
            if let Ok(guard) = RUNTIME_CACHE.read() {
                if let Some((cached_path, cached_mtime, cached_list)) = guard.as_ref() {
                    if cached_path == current_path
                        && cached_mtime.is_some()
                        && *cached_mtime == current_mtime
                    {
                        return cached_list.clone();
                    }
                }
            }
        }

        if let Ok(settings) = load_settings() {
            if let Some(list) = settings.detected_runtimes {
                if let Some(ref current_path) = path {
                    let current_mtime = file_mtime(current_path);
                    if let Ok(mut guard) = RUNTIME_CACHE.write() {
                        *guard = Some((current_path.clone(), current_mtime, list.clone()));
                    }
                }
                return list;
            }
        }
    }

    let detected = detect_runtimes();

    let mut updated = load_settings().unwrap_or_default();
    updated.detected_runtimes = Some(detected.clone());
    let _ = save_settings(&updated);

    if let Some(ref current_path) = path {
        let mtime = file_mtime(current_path);
        if let Ok(mut guard) = RUNTIME_CACHE.write() {
            *guard = Some((current_path.clone(), mtime, detected.clone()));
        }
    }

    detected
}

// ---------------------------------------------------------------------------
// 商店搜索入口
// ---------------------------------------------------------------------------

fn default_page_limit_for_source(source: &str) -> u32 {
    if source == SOURCE_GITHUB {
        GITHUB_PAGE_LIMIT
    } else {
        DEFAULT_PAGE_LIMIT
    }
}

fn format_error_chain(err: &dyn std::error::Error) -> String {
    let mut parts = vec![err.to_string()];
    let mut cur = err.source();
    while let Some(src) = cur {
        let msg = src.to_string();
        if !msg.is_empty() && parts.last().map(|p| p != &msg).unwrap_or(true) {
            parts.push(msg);
        }
        cur = src.source();
    }
    parts.join(": ")
}

pub fn search_registry(
    source: &str,
    query: Option<&str>,
    cursor: Option<&str>,
    limit: Option<u32>,
    custom_url: Option<&str>,
) -> Result<RegistryPage, String> {
    let resolved_source = normalize_source(source)
        .ok_or_else(|| i18n::msgf("registry.source_unknown", &[("source", source)]))?;
    let available_runtimes = get_or_detect_runtimes(false);

    if resolved_source == SOURCE_CURATED {
        return Ok(search_curated(query, cursor, limit, available_runtimes));
    }

    let base_url = match resolved_source {
        SOURCE_GITHUB => GITHUB_REGISTRY_BASE_URL.to_string(),
        SOURCE_OFFICIAL => OFFICIAL_REGISTRY_BASE_URL.to_string(),
        SOURCE_CUSTOM => {
            let explicit = custom_url.map(str::trim).filter(|s| !s.is_empty());
            let stored = if explicit.is_none() {
                load_settings().ok().and_then(|s| s.custom_url)
            } else {
                None
            };
            let raw = explicit
                .or(stored.as_deref())
                .ok_or_else(|| i18n::msg("registry.custom_url_empty"))?;
            normalize_registry_base_url(raw)?
        }
        _ => unreachable!(),
    };

    let endpoint = format!("{base_url}/v0.1/servers");
    let page_limit = limit
        .unwrap_or_else(|| default_page_limit_for_source(resolved_source))
        .clamp(1, MAX_PAGE_LIMIT);

    let client = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(HTTP_CONNECT_TIMEOUT_SECS))
        .timeout(Duration::from_secs(HTTP_TIMEOUT_SECS))
        .user_agent("Loom-MCP-Store/0.8")
        .build()
        .map_err(|e| {
            i18n::msgf(
                "registry.http_client_failed",
                &[("detail", &format_error_chain(&e))],
            )
        })?;

    let mut params: Vec<(&str, String)> = vec![
        ("limit", page_limit.to_string()),
        ("version", "latest".to_string()),
    ];
    if let Some(q) = query.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(("search", q.to_string()));
    }
    if let Some(c) = cursor.map(str::trim).filter(|s| !s.is_empty()) {
        params.push(("cursor", c.to_string()));
    }

    let resp = client
        .get(&endpoint)
        .query(&params)
        .send()
        .map_err(|e| i18n::msgf("registry.request_failed", &[("detail", &format_error_chain(&e))]))?;

    let status = resp.status();
    let body = resp
        .text()
        .map_err(|e| i18n::msgf("registry.request_failed", &[("detail", &format_error_chain(&e))]))?;
    if !status.is_success() {
        let snippet: String = body.chars().take(240).collect();
        return Err(i18n::msgf(
            "registry.server_error",
            &[("status", &status.as_u16().to_string()), ("body", &snippet)],
        ));
    }

    let payload: Value = serde_json::from_str(&body)
        .map_err(|e| i18n::msgf("registry.parse_json_failed", &[("detail", &e.to_string())]))?;

    let mut page = parse_registry_v01_response(&payload, resolved_source)?;
    page.available_runtimes = available_runtimes;
    Ok(page)
}

fn search_curated(
    query: Option<&str>,
    cursor: Option<&str>,
    limit: Option<u32>,
    available_runtimes: Vec<String>,
) -> RegistryPage {
    let all = curated_catalog();
    let needle = query.map(|q| q.trim().to_ascii_lowercase()).unwrap_or_default();
    let filtered: Vec<RegistryServerItem> = if needle.is_empty() {
        all
    } else {
        all.into_iter()
            .filter(|item| {
                item.suggested_name.to_ascii_lowercase().contains(&needle)
                    || item.title.to_ascii_lowercase().contains(&needle)
                    || item.description.to_ascii_lowercase().contains(&needle)
                    || item
                        .description_zh
                        .as_deref()
                        .unwrap_or("")
                        .to_ascii_lowercase()
                        .contains(&needle)
                    || item.category.to_ascii_lowercase().contains(&needle)
            })
            .collect()
    };

    let total_count = filtered.len() as u64;
    let offset = cursor
        .and_then(|c| c.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let take = limit.unwrap_or(DEFAULT_PAGE_LIMIT).clamp(1, MAX_PAGE_LIMIT) as usize;
    let items: Vec<RegistryServerItem> = filtered.into_iter().skip(offset).take(take).collect();
    let next_cursor = if (offset + items.len()) < total_count as usize {
        Some((offset + items.len()).to_string())
    } else {
        None
    };

    RegistryPage {
        source: SOURCE_CURATED.to_string(),
        items,
        next_cursor,
        total_count: Some(total_count),
        available_runtimes,
    }
}

// ---------------------------------------------------------------------------
// 标准 MCP Registry v0.1 响应解析与归一化
// ---------------------------------------------------------------------------

pub fn parse_registry_v01_response(payload: &Value, source: &str) -> Result<RegistryPage, String> {
    let servers_arr = payload
        .get("servers")
        .and_then(Value::as_array)
        .ok_or_else(|| i18n::msgf("registry.parse_json_failed", &[("detail", "missing servers array")]))?;

    let metadata = payload.get("metadata");
    let next_cursor = metadata
        .and_then(|m| m.get("nextCursor"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let total_count = metadata.and_then(|m| m.get("count")).and_then(Value::as_u64);

    let mut items = Vec::new();
    let mut seen_ids = HashSet::new();
    for entry in servers_arr {
        if let Some(item) = parse_registry_entry(entry, source) {
            if seen_ids.insert(item.id.clone()) {
                items.push(item);
            }
        }
    }

    Ok(RegistryPage {
        source: source.to_string(),
        items,
        next_cursor,
        total_count,
        available_runtimes: Vec::new(),
    })
}

fn parse_registry_entry(entry: &Value, source: &str) -> Option<RegistryServerItem> {
    let server = entry.get("server").unwrap_or(entry);
    let name = server.get("name").and_then(Value::as_str)?.trim();
    if name.is_empty() {
        return None;
    }

    let mut install_options = Vec::new();
    if let Some(packages) = server.get("packages").and_then(Value::as_array) {
        for (idx, pkg) in packages.iter().enumerate() {
            if let Some(opt) = parse_package_option(pkg, idx) {
                install_options.push(opt);
            }
        }
    }
    if let Some(remotes) = server.get("remotes").and_then(Value::as_array) {
        for (idx, remote) in remotes.iter().enumerate() {
            if let Some(opt) = parse_remote_option(remote, idx) {
                install_options.push(opt);
            }
        }
    }

    // 没有可用安装方式的条目直接过滤，避免前端出现无法配置的空白条目。
    if install_options.is_empty() {
        return None;
    }

    let raw_title = server
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let derived_slug = derive_suggested_name(name);
    let title = raw_title
        .map(ToString::to_string)
        .unwrap_or_else(|| titleize_slug(&derived_slug));
    let description = server
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let version = server
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let website_url = server
        .get("websiteUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let outer_meta = entry.get("_meta");
    let inner_meta = server.get("_meta");
    fn extract_github_meta(meta: &Value) -> Option<&Value> {
        meta.get("io.modelcontextprotocol.registry/publisher-provided")
            .and_then(|p| p.get("github"))
            .or_else(|| meta.get("github"))
    }
    fn extract_official_meta(meta: &Value) -> Option<&Value> {
        meta.get("io.modelcontextprotocol.registry/official")
    }

    // GitHub Registry 真实响应把 publisher-provided/github 放在内层 server._meta，
    // official 放在外层 entry._meta；同时兼容两处位置以适配不同 Registry 实现。
    let gh_meta = inner_meta
        .and_then(extract_github_meta)
        .or_else(|| outer_meta.and_then(extract_github_meta));
    let off_meta = outer_meta
        .and_then(extract_official_meta)
        .or_else(|| inner_meta.and_then(extract_official_meta));

    let repository_url = server
        .get("repository")
        .and_then(|r| r.get("url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or_else(|| {
            gh_meta
                .and_then(|g| g.get("nameWithOwner"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| s.contains('/'))
                .map(|nwo| format!("https://github.com/{nwo}"))
        });

    let stars = gh_meta
        .and_then(|g| g.get("stargazerCount").or_else(|| g.get("stars")))
        .and_then(Value::as_u64);
    let official_verified = off_meta
        .and_then(|o| o.get("status"))
        .and_then(Value::as_str)
        .map(|s| s == "active")
        .unwrap_or(false);
    let updated_at = off_meta
        .and_then(|o| o.get("updatedAt").or_else(|| o.get("publishedAt")))
        .and_then(Value::as_str)
        .or_else(|| gh_meta.and_then(|g| g.get("pushedAt")).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let category = infer_category(&derived_slug, &title, &description);

    Some(RegistryServerItem {
        id: name.to_string(),
        suggested_name: derived_slug,
        title,
        description,
        description_zh: None,
        category,
        source: source.to_string(),
        version,
        official_verified,
        stars,
        updated_at,
        website_url,
        repository_url,
        install_options,
    })
}

fn parse_package_option(pkg: &Value, idx: usize) -> Option<RegistryInstallOption> {
    let registry_type = pkg
        .get("registryType")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if registry_type == "mcpb" {
        return None;
    }

    let identifier = pkg.get("identifier").and_then(Value::as_str)?.trim();
    if identifier.is_empty() {
        return None;
    }

    let transport_type = pkg
        .get("transport")
        .and_then(|t| t.get("type"))
        .and_then(Value::as_str)
        .unwrap_or("stdio")
        .trim()
        .to_ascii_lowercase();
    if transport_type != "stdio" && !transport_type.is_empty() {
        // 本地 package 若未声明 stdio 而直接声明 http/sse 远程，且包侧带 url，则忽略以防错误拼装
        if let Some(url) = pkg.get("transport").and_then(|t| t.get("url")).and_then(Value::as_str) {
            let kind = normalize_remote_kind(&transport_type)?;
            let mut option = RegistryInstallOption {
                id: format!("pkg-remote:{idx}"),
                label: remote_label(kind).to_string(),
                kind: kind.to_string(),
                runtime: None,
                package_type: Some(registry_type),
                command: None,
                args_template: Vec::new(),
                env_template: BTreeMap::new(),
                url_template: Some(url.to_string()),
                headers_template: BTreeMap::new(),
                inputs: Vec::new(),
            };
            collect_env_vars(pkg, &mut option.env_template, &mut option.inputs);
            return Some(option);
        }
        return None;
    }

    let runtime_hint = pkg
        .get("runtimeHint")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (command, runtime, label, base_args): (String, Option<String>, String, Vec<String>) =
        match registry_type.as_str() {
            "npm" => {
                let cmd = runtime_hint.unwrap_or("npx").to_string();
                let mut args = Vec::new();
                if cmd == "npx" {
                    args.push("-y".to_string());
                }
                args.push(identifier.to_string());
                (
                    cmd.clone(),
                    Some(cmd.clone()),
                    if cmd == "npx" {
                        "npm (npx)".to_string()
                    } else {
                        format!("npm ({cmd})")
                    },
                    args,
                )
            }
            "pypi" => {
                let cmd = runtime_hint.unwrap_or("uvx").to_string();
                let mut args = Vec::new();
                if cmd == "uv" {
                    args.push("tool".to_string());
                    args.push("run".to_string());
                }
                args.push(identifier.to_string());
                (
                    cmd.clone(),
                    Some(cmd.clone()),
                    if cmd == "uvx" {
                        "uvx (PyPI)".to_string()
                    } else {
                        format!("PyPI ({cmd})")
                    },
                    args,
                )
            }
            "oci" => {
                let cmd = runtime_hint.unwrap_or("docker").to_string();
                (
                    cmd.clone(),
                    Some(cmd),
                    "Docker (OCI)".to_string(),
                    vec!["run".to_string(), "-i".to_string(), "--rm".to_string()],
                )
            }
            "nuget" => {
                let cmd = runtime_hint.unwrap_or("dnx").to_string();
                (
                    cmd.clone(),
                    Some(cmd),
                    "NuGet (dnx)".to_string(),
                    vec![identifier.to_string(), "--yes".to_string()],
                )
            }
            _ => {
                let cmd = runtime_hint?.to_string();
                (
                    cmd.clone(),
                    Some(cmd.clone()),
                    format!("{registry_type} ({cmd})"),
                    vec![identifier.to_string()],
                )
            }
        };

    let mut args_template = Vec::new();
    let mut env_template = BTreeMap::new();
    let mut inputs = Vec::new();

    if registry_type == "oci" {
        args_template.extend(base_args);
        if let Some(rt_args) = pkg.get("runtimeArguments").and_then(Value::as_array) {
            parse_oci_runtime_arguments(rt_args, &mut args_template, &mut env_template, &mut inputs);
        }
        args_template.push(identifier.to_string());
    } else {
        if let Some(rt_args) = pkg.get("runtimeArguments").and_then(Value::as_array) {
            parse_package_arguments(rt_args, &mut args_template, &mut inputs);
        }
        args_template.extend(base_args);
    }

    if let Some(pkg_args) = pkg.get("packageArguments").and_then(Value::as_array) {
        parse_package_arguments(pkg_args, &mut args_template, &mut inputs);
    }

    collect_env_vars(pkg, &mut env_template, &mut inputs);

    Some(RegistryInstallOption {
        id: format!("{registry_type}:{identifier}:{idx}"),
        label,
        kind: "stdio".to_string(),
        runtime,
        package_type: Some(registry_type),
        command: Some(command),
        args_template,
        env_template,
        url_template: None,
        headers_template: BTreeMap::new(),
        inputs,
    })
}

fn parse_oci_runtime_arguments(
    rt_args: &[Value],
    args_template: &mut Vec<String>,
    env_template: &mut BTreeMap<String, String>,
    inputs: &mut Vec<RegistryInputVar>,
) {
    for arg in rt_args {
        let arg_type = arg.get("type").and_then(Value::as_str).unwrap_or("");
        let name = arg.get("name").and_then(Value::as_str).unwrap_or("").trim();
        let value = arg.get("value").and_then(Value::as_str).unwrap_or("").trim();

        if arg_type == "named" && (name == "-e" || name == "--env") {
            if let Some((env_key, raw_val)) = value.split_once('=') {
                let env_key = env_key.trim();
                if !env_key.is_empty() {
                    args_template.push("-e".to_string());
                    args_template.push(env_key.to_string());
                    let loom_key = sanitize_env_key(env_key);
                    let meta = extract_single_var_meta(arg, raw_val);
                    if let Some(def_val) = meta.default_value.as_ref().filter(|_| !meta.secret && !meta.required) {
                        env_template.insert(env_key.to_string(), def_val.clone());
                    } else {
                        env_template.insert(env_key.to_string(), format!("{{{loom_key}}}"));
                    }
                    push_unique_input(
                        inputs,
                        RegistryInputVar {
                            name: env_key.to_string(),
                            label: env_key.to_string(),
                            description: meta.description,
                            required: meta.required,
                            secret: meta.secret,
                            default_value: meta.default_value,
                            value_template: None,
                            placeholder: None,
                            kind: "env".to_string(),
                            suggested_loom_key: Some(loom_key),
                        },
                    );
                    continue;
                }
            }
        }

        // 其他非敏感运行时参数照常展开
        parse_single_argument(arg, args_template, inputs);
    }
}

fn parse_package_arguments(args: &[Value], args_template: &mut Vec<String>, inputs: &mut Vec<RegistryInputVar>) {
    for arg in args {
        parse_single_argument(arg, args_template, inputs);
    }
}

fn parse_single_argument(arg: &Value, args_template: &mut Vec<String>, inputs: &mut Vec<RegistryInputVar>) {
    let arg_type = arg.get("type").and_then(Value::as_str).unwrap_or("positional");
    let raw_name = arg.get("name").and_then(Value::as_str).unwrap_or("").trim();
    let value_hint = arg.get("valueHint").and_then(Value::as_str).unwrap_or("").trim();
    let raw_value = arg.get("value").and_then(Value::as_str).map(str::trim);
    let required = arg.get("isRequired").and_then(Value::as_bool).unwrap_or(false);
    let secret = arg.get("isSecret").and_then(Value::as_bool).unwrap_or(false);
    let default_value = arg
        .get("default")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let description = arg
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    if arg_type == "named" && !raw_name.is_empty() {
        // 如果声明了 variables 或 {var} 模板，作为可输入参数
        let has_vars = arg
            .get("variables")
            .and_then(Value::as_object)
            .map(|m| !m.is_empty())
            .unwrap_or(false);
        let template_has_placeholder = raw_value.map(|v| v.contains('{') && v.contains('}')).unwrap_or(false);
        let is_bool_flag = arg.get("format").and_then(Value::as_str) == Some("boolean");

        if is_bool_flag {
            if required || default_value.as_deref() == Some("true") {
                args_template.push(raw_name.to_string());
            }
            return;
        }

        if let Some(fixed) = raw_value.filter(|_| !has_vars && !template_has_placeholder) {
            args_template.push(raw_name.to_string());
            args_template.push(fixed.to_string());
            return;
        }

        if !required && default_value.is_none() && !has_vars && !template_has_placeholder && value_hint.is_empty() {
            return;
        }

        let token = sanitize_arg_token(if !value_hint.is_empty() {
            value_hint
        } else {
            raw_name.trim_start_matches('-')
        });
        let value_expr = match raw_value {
            Some(v) if template_has_placeholder => rewrite_single_placeholder(v, &token),
            _ => format!("{{{token}}}"),
        };

        args_template.push(raw_name.to_string());
        args_template.push(value_expr);

        push_unique_input(
            inputs,
            RegistryInputVar {
                name: token.clone(),
                label: if !value_hint.is_empty() {
                    value_hint.to_string()
                } else {
                    raw_name.to_string()
                },
                description,
                required,
                secret,
                default_value,
                value_template: None,
                placeholder: None,
                kind: "arg".to_string(),
                suggested_loom_key: None,
            },
        );
        return;
    }

    // positional 参数
    if let Some(fixed) = raw_value.filter(|v| !(v.contains('{') && v.contains('}'))) {
        if !fixed.is_empty() {
            args_template.push(fixed.to_string());
            return;
        }
    }

    let token_base = if !value_hint.is_empty() {
        value_hint
    } else if !raw_name.is_empty() {
        raw_name
    } else {
        "arg"
    };
    let token = sanitize_arg_token(token_base);
    args_template.push(format!("{{{token}}}"));
    push_unique_input(
        inputs,
        RegistryInputVar {
            name: token.clone(),
            label: token_base.to_string(),
            description,
            required,
            secret,
            default_value,
            value_template: None,
            placeholder: None,
            kind: "arg".to_string(),
            suggested_loom_key: None,
        },
    );
}

struct ExtractedVarMeta {
    description: String,
    required: bool,
    secret: bool,
    default_value: Option<String>,
}

fn extract_single_var_meta(parent: &Value, raw_val: &str) -> ExtractedVarMeta {
    let mut description = parent
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let mut required = parent.get("isRequired").and_then(Value::as_bool).unwrap_or(false);
    let mut secret = parent.get("isSecret").and_then(Value::as_bool).unwrap_or(false);
    let mut default_value = parent
        .get("default")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    if let Some(vars) = parent.get("variables").and_then(Value::as_object) {
        let var_entry = extract_braced_token(raw_val)
            .and_then(|k| vars.get(k))
            .or_else(|| vars.values().next());
        if let Some(v) = var_entry {
            if description.is_empty() {
                description = v
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
            }
            if !required {
                required = v.get("isRequired").and_then(Value::as_bool).unwrap_or(false);
            }
            if !secret {
                secret = v.get("isSecret").and_then(Value::as_bool).unwrap_or(false);
            }
            if default_value.is_none() {
                default_value = v
                    .get("default")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string);
            }
        }
    }

    ExtractedVarMeta {
        description,
        required,
        secret,
        default_value,
    }
}

fn collect_env_vars(
    pkg: &Value,
    env_template: &mut BTreeMap<String, String>,
    inputs: &mut Vec<RegistryInputVar>,
) {
    let Some(envs) = pkg.get("environmentVariables").and_then(Value::as_array) else {
        return;
    };
    for env in envs {
        let Some(name) = env.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let raw_val = env.get("value").and_then(Value::as_str).unwrap_or("").trim();
        let meta = extract_single_var_meta(env, raw_val);
        let token = sanitize_env_key(name);
        let placeholder = format!("{{{token}}}");

        if !raw_val.is_empty() && !(raw_val.starts_with('{') && raw_val.ends_with('}')) && !raw_val.contains('{') {
            // 静态默认值
            env_template.insert(name.to_string(), raw_val.to_string());
        } else {
            env_template.insert(name.to_string(), placeholder);
        }

        push_unique_input(
            inputs,
            RegistryInputVar {
                name: token.clone(),
                label: name.to_string(),
                description: meta.description,
                required: meta.required,
                secret: meta.secret,
                default_value: meta.default_value,
                value_template: None,
                placeholder: None,
                kind: "env".to_string(),
                suggested_loom_key: Some(token),
            },
        );
    }
}

fn parse_remote_option(remote: &Value, idx: usize) -> Option<RegistryInstallOption> {
    let raw_type = remote
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let kind = normalize_remote_kind(&raw_type)?;
    let url = remote.get("url").and_then(Value::as_str)?.trim();
    if url.is_empty() {
        return None;
    }

    let mut headers_template = BTreeMap::new();
    let mut inputs = Vec::new();

    // 提取 URL 模板中的 `{var}` 占位符
    let normalized_url = extract_url_placeholders(url, &mut inputs);

    if let Some(headers) = remote.get("headers").and_then(Value::as_array) {
        for h in headers {
            let Some(h_name) = h.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                continue;
            };
            let raw_val = h.get("value").and_then(Value::as_str).map(str::trim).unwrap_or("");
            let meta = extract_single_var_meta(h, raw_val);
            let token = sanitize_env_key(h_name);
            let token_placeholder = format!("{{{token}}}");

            if raw_val.is_empty() {
                headers_template.insert(h_name.to_string(), token_placeholder.clone());
                push_unique_input(
                    inputs_mut(&mut inputs),
                    RegistryInputVar {
                        name: token.clone(),
                        label: h_name.to_string(),
                        description: meta.description,
                        required: meta.required,
                        secret: meta.secret || h_name.eq_ignore_ascii_case("authorization"),
                        default_value: meta.default_value,
                        value_template: None,
                        placeholder: None,
                        kind: "header".to_string(),
                        suggested_loom_key: Some(token),
                    },
                );
            } else if raw_val.contains('{') && raw_val.contains('}') {
                let tpl = rewrite_single_placeholder(raw_val, &token);
                headers_template.insert(h_name.to_string(), tpl.clone());
                let inner_var = extract_braced_token(raw_val).map(sanitize_env_key);
                let suggested = inner_var.unwrap_or_else(|| token.clone());
                push_unique_input(
                    &mut inputs,
                    RegistryInputVar {
                        name: token,
                        label: h_name.to_string(),
                        description: meta.description,
                        required: meta.required,
                        secret: meta.secret || h_name.eq_ignore_ascii_case("authorization"),
                        default_value: meta.default_value,
                        value_template: Some(tpl),
                        placeholder: None,
                        kind: "header".to_string(),
                        suggested_loom_key: Some(suggested),
                    },
                );
            } else {
                headers_template.insert(h_name.to_string(), raw_val.to_string());
            }
        }
    }

    Some(RegistryInstallOption {
        id: format!("remote:{kind}:{idx}"),
        label: remote_label(kind).to_string(),
        kind: kind.to_string(),
        runtime: None,
        package_type: Some("remote".to_string()),
        command: None,
        args_template: Vec::new(),
        env_template: BTreeMap::new(),
        url_template: Some(normalized_url),
        headers_template,
        inputs,
    })
}

fn inputs_mut(inputs: &mut Vec<RegistryInputVar>) -> &mut Vec<RegistryInputVar> {
    inputs
}

fn normalize_remote_kind(raw: &str) -> Option<&'static str> {
    match raw {
        "streamable-http" | "http" => Some("http"),
        "sse" => Some("sse"),
        _ => None,
    }
}

fn remote_label(kind: &str) -> &'static str {
    match kind {
        "sse" => "SSE",
        _ => "Streamable HTTP",
    }
}

fn extract_url_placeholders(url: &str, inputs: &mut Vec<RegistryInputVar>) -> String {
    let mut out = String::with_capacity(url.len());
    let mut rest = url;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        if let Some(close) = rest[open..].find('}') {
            let raw_var = &rest[open + 1..open + close];
            let token = sanitize_arg_token(raw_var);
            out.push('{');
            out.push_str(&token);
            out.push('}');
            push_unique_input(
                inputs,
                RegistryInputVar {
                    name: token.clone(),
                    label: raw_var.to_string(),
                    description: String::new(),
                    required: true,
                    secret: false,
                    default_value: None,
                    value_template: None,
                    placeholder: None,
                    kind: "url_var".to_string(),
                    suggested_loom_key: None,
                },
            );
            rest = &rest[open + close + 1..];
        } else {
            out.push_str(&rest[open..]);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

fn extract_braced_token(raw: &str) -> Option<&str> {
    let open = raw.find('{')?;
    let close = raw[open + 1..].find('}')?;
    let inner = raw[open + 1..open + 1 + close].trim();
    if inner.is_empty() {
        None
    } else {
        Some(inner)
    }
}

fn rewrite_single_placeholder(template: &str, new_token: &str) -> String {
    if let (Some(open), Some(close)) = (template.find('{'), template.find('}')) {
        if open < close {
            return format!("{}{{{new_token}}}{}", &template[..open], &template[close + 1..]);
        }
    }
    format!("{{{new_token}}}")
}

fn push_unique_input(inputs: &mut Vec<RegistryInputVar>, item: RegistryInputVar) {
    if !inputs.iter().any(|existing| existing.name == item.name && existing.kind == item.kind) {
        inputs.push(item);
    }
}

/// 将 `io.github.upstash/context7-mcp` 或 `ai.exa/exa` 规整为简洁安全的 Hub 键名。
pub fn derive_suggested_name(registry_name: &str) -> String {
    let tail = registry_name
        .rsplit('/')
        .next()
        .unwrap_or(registry_name)
        .trim();
    let mut cleaned = tail.to_ascii_lowercase();
    for prefix in ["mcp-server-", "server-"] {
        if let Some(stripped) = cleaned.strip_prefix(prefix) {
            if !stripped.is_empty() {
                cleaned = stripped.to_string();
                break;
            }
        }
    }
    for suffix in ["-mcp-server", "-mcp"] {
        if let Some(stripped) = cleaned.strip_suffix(suffix) {
            if !stripped.is_empty() {
                cleaned = stripped.to_string();
                break;
            }
        }
    }
    sanitize_slug(&cleaned)
}

fn sanitize_slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || lower == '_' || lower == '-' {
            out.push(lower);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "mcp-server".to_string()
    } else {
        trimmed
    }
}

fn sanitize_arg_token(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch.to_ascii_lowercase());
        } else if ch == '-' || ch == ' ' {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "value".to_string()
    } else {
        trimmed
    }
}

fn sanitize_env_key(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch.to_ascii_uppercase());
        } else if ch == '-' || ch == ' ' {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "MCP_SECRET".to_string()
    } else {
        trimmed
    }
}

fn titleize_slug(slug: &str) -> String {
    slug.split(['-', '_'])
        .filter(|s| !s.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn infer_category(slug: &str, title: &str, description: &str) -> String {
    let text = format!("{slug} {title} {description}").to_ascii_lowercase();
    if text.contains("playwright") || text.contains("puppeteer") || text.contains("chrome") || text.contains("browser") {
        "browser"
    } else if text.contains("filesystem") || text.contains("file system") || text.contains("desktop") {
        "filesystem"
    } else if text.contains("git") || text.contains("github") || text.contains("gitlab") {
        "git"
    } else if text.contains("postgres")
        || text.contains("sqlite")
        || text.contains("mysql")
        || text.contains("database")
        || text.contains("sql")
    {
        "database"
    } else if text.contains("search")
        || text.contains("tavily")
        || text.contains("brave")
        || text.contains("exa")
        || text.contains("firecrawl")
        || text.contains("fetch")
    {
        "search"
    } else if text.contains("doc") || text.contains("context7") || text.contains("wiki") {
        "docs"
    } else if text.contains("thinking") || text.contains("memory") || text.contains("knowledge") {
        "thinking"
    } else if text.contains("aws") || text.contains("azure") || text.contains("cloudflare") || text.contains("kubernetes") {
        "cloud"
    } else if text.contains("markdown") || text.contains("notion") || text.contains("linear") || text.contains("slack") {
        "productivity"
    } else {
        "other"
    }
    .to_string()
}

// ---------------------------------------------------------------------------
// 内置精选热门 MCP 目录（Curated）
// ---------------------------------------------------------------------------

pub fn curated_catalog() -> Vec<RegistryServerItem> {
    vec![
        RegistryServerItem {
            id: "curated/context7".into(),
            suggested_name: "context7".into(),
            title: "Context7".into(),
            description: "Up-to-date code documentation and library examples directly from source repositories.".into(),
            description_zh: Some("实时拉取各大开发框架与开源库的最新官方文档与代码示例。".into()),
            category: "docs".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: Some("https://context7.com".into()),
            repository_url: Some("https://github.com/upstash/context7".into()),
            install_options: vec![
                RegistryInstallOption {
                    id: "npm:@upstash/context7-mcp".into(),
                    label: "npm (npx)".into(),
                    kind: "stdio".into(),
                    runtime: Some("npx".into()),
                    package_type: Some("npm".into()),
                    command: Some("npx".into()),
                    args_template: vec!["-y".into(), "@upstash/context7-mcp".into()],
                    env_template: BTreeMap::from([("CONTEXT7_API_KEY".into(), "{CONTEXT7_API_KEY}".into())]),
                    url_template: None,
                    headers_template: BTreeMap::new(),
                    inputs: vec![RegistryInputVar {
                        name: "CONTEXT7_API_KEY".into(),
                        label: "CONTEXT7_API_KEY".into(),
                        description: "Optional API key for higher Context7 rate limits".into(),
                        required: false,
                        secret: true,
                        default_value: None,
                        value_template: None,
                        placeholder: Some("ctx7sk-...".into()),
                        kind: "env".into(),
                        suggested_loom_key: Some("CONTEXT7_API_KEY".into()),
                    }],
                },
                RegistryInstallOption {
                    id: "remote:context7".into(),
                    label: "Streamable HTTP".into(),
                    kind: "http".into(),
                    runtime: None,
                    package_type: Some("remote".into()),
                    command: None,
                    args_template: Vec::new(),
                    env_template: BTreeMap::new(),
                    url_template: Some("https://mcp.context7.com/mcp".into()),
                    headers_template: BTreeMap::from([("CONTEXT7_API_KEY".into(), "{CONTEXT7_API_KEY}".into())]),
                    inputs: vec![RegistryInputVar {
                        name: "CONTEXT7_API_KEY".into(),
                        label: "CONTEXT7_API_KEY".into(),
                        description: "Optional Context7 API key header".into(),
                        required: false,
                        secret: true,
                        default_value: None,
                        value_template: None,
                        placeholder: Some("ctx7sk-...".into()),
                        kind: "header".into(),
                        suggested_loom_key: Some("CONTEXT7_API_KEY".into()),
                    }],
                },
            ],
        },
        RegistryServerItem {
            id: "curated/playwright".into(),
            suggested_name: "playwright".into(),
            title: "Playwright".into(),
            description: "Official Microsoft browser automation and accessibility snapshot MCP server.".into(),
            description_zh: Some("微软官方浏览器自动化与页面无障碍树操作工具，适合端到端验证与网页调试。".into()),
            category: "browser".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: None,
            repository_url: Some("https://github.com/microsoft/playwright-mcp".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:@playwright/mcp".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec!["-y".into(), "@playwright/mcp@latest".into()],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: Vec::new(),
            }],
        },
        RegistryServerItem {
            id: "curated/chrome-devtools".into(),
            suggested_name: "chrome-devtools".into(),
            title: "Chrome DevTools".into(),
            description: "Inspect live Chrome tabs, console logs, network requests, and performance traces.".into(),
            description_zh: Some("Google 官方 Chrome DevTools MCP，支持控制台日志、网络请求诊断与性能追踪。".into()),
            category: "browser".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: None,
            repository_url: Some("https://github.com/ChromeDevTools/chrome-devtools-mcp".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:chrome-devtools-mcp".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec!["-y".into(), "chrome-devtools-mcp@latest".into()],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: Vec::new(),
            }],
        },
        RegistryServerItem {
            id: "curated/filesystem".into(),
            suggested_name: "filesystem".into(),
            title: "Filesystem".into(),
            description: "Secure local file operations scoped to explicitly allowed workspace directories.".into(),
            description_zh: Some("官方受限本地文件系统访问服务，仅允许读写指定授权目录。".into()),
            category: "filesystem".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: None,
            repository_url: Some("https://github.com/modelcontextprotocol/servers".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:@modelcontextprotocol/server-filesystem".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec![
                    "-y".into(),
                    "@modelcontextprotocol/server-filesystem".into(),
                    "{allowed_dir}".into(),
                ],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: vec![RegistryInputVar {
                    name: "allowed_dir".into(),
                    label: "Allowed Directory".into(),
                    description: "Root directory path that the server is permitted to access".into(),
                    required: true,
                    secret: false,
                    default_value: Some(".".into()),
                    value_template: None,
                    placeholder: Some("D:\\Develop\\project".into()),
                    kind: "arg".into(),
                    suggested_loom_key: None,
                }],
            }],
        },
        RegistryServerItem {
            id: "curated/fetch".into(),
            suggested_name: "fetch".into(),
            title: "Fetch".into(),
            description: "Official HTTP web fetching and HTML-to-Markdown extraction server.".into(),
            description_zh: Some("官方轻量网页抓取并自动转换为 Markdown 文本的工具服务。".into()),
            category: "search".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: None,
            repository_url: Some("https://github.com/modelcontextprotocol/servers".into()),
            install_options: vec![RegistryInstallOption {
                id: "pypi:mcp-server-fetch".into(),
                label: "uvx (PyPI)".into(),
                kind: "stdio".into(),
                runtime: Some("uvx".into()),
                package_type: Some("pypi".into()),
                command: Some("uvx".into()),
                args_template: vec!["mcp-server-fetch".into()],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: Vec::new(),
            }],
        },
        RegistryServerItem {
            id: "curated/git".into(),
            suggested_name: "git".into(),
            title: "Git".into(),
            description: "Read git status, diffs, logs, and branches inside a configured repository.".into(),
            description_zh: Some("官方 Git 仓库只读检索与 Diff 检查工具服务。".into()),
            category: "git".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: None,
            repository_url: Some("https://github.com/modelcontextprotocol/servers".into()),
            install_options: vec![RegistryInstallOption {
                id: "pypi:mcp-server-git".into(),
                label: "uvx (PyPI)".into(),
                kind: "stdio".into(),
                runtime: Some("uvx".into()),
                package_type: Some("pypi".into()),
                command: Some("uvx".into()),
                args_template: vec![
                    "mcp-server-git".into(),
                    "--repository".into(),
                    "{repo_path}".into(),
                ],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: vec![RegistryInputVar {
                    name: "repo_path".into(),
                    label: "Repository Directory".into(),
                    description: "Local path to the Git repository".into(),
                    required: true,
                    secret: false,
                    default_value: Some(".".into()),
                    value_template: None,
                    placeholder: Some("D:\\Develop\\loom".into()),
                    kind: "arg".into(),
                    suggested_loom_key: None,
                }],
            }],
        },
        RegistryServerItem {
            id: "curated/sequential-thinking".into(),
            suggested_name: "sequential-thinking".into(),
            title: "Sequential Thinking".into(),
            description: "Structured step-by-step reflective reasoning server for complex problem solving.".into(),
            description_zh: Some("官方结构化分步推理与反思校验工具，适合复杂架构拆解。".into()),
            category: "thinking".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: None,
            repository_url: Some("https://github.com/modelcontextprotocol/servers".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:@modelcontextprotocol/server-sequential-thinking".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec![
                    "-y".into(),
                    "@modelcontextprotocol/server-sequential-thinking".into(),
                ],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: Vec::new(),
            }],
        },
        RegistryServerItem {
            id: "curated/memory".into(),
            suggested_name: "memory".into(),
            title: "Memory".into(),
            description: "Local knowledge graph server for persistent entities, relations, and observations.".into(),
            description_zh: Some("官方本地知识图谱持久化记忆服务，记录跨会话实体与关系。".into()),
            category: "thinking".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: None,
            repository_url: Some("https://github.com/modelcontextprotocol/servers".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:@modelcontextprotocol/server-memory".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec!["-y".into(), "@modelcontextprotocol/server-memory".into()],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: Vec::new(),
            }],
        },
        RegistryServerItem {
            id: "curated/github".into(),
            suggested_name: "github".into(),
            title: "GitHub".into(),
            description: "Official GitHub MCP server for repositories, issues, pull requests, and code search.".into(),
            description_zh: Some("GitHub 官方 MCP 服务，支持仓库、Issue、Pull Request 与代码检索。".into()),
            category: "git".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: Some("https://github.com/github/github-mcp-server".into()),
            repository_url: Some("https://github.com/github/github-mcp-server".into()),
            install_options: vec![
                RegistryInstallOption {
                    id: "remote:github-copilot".into(),
                    label: "Streamable HTTP".into(),
                    kind: "http".into(),
                    runtime: None,
                    package_type: Some("remote".into()),
                    command: None,
                    args_template: Vec::new(),
                    env_template: BTreeMap::new(),
                    url_template: Some("https://api.githubcopilot.com/mcp/".into()),
                    headers_template: BTreeMap::from([(
                        "Authorization".into(),
                        "Bearer {GITHUB_PERSONAL_ACCESS_TOKEN}".into(),
                    )]),
                    inputs: vec![RegistryInputVar {
                        name: "GITHUB_PERSONAL_ACCESS_TOKEN".into(),
                        label: "GitHub PAT".into(),
                        description: "GitHub Personal Access Token for API authentication".into(),
                        required: true,
                        secret: true,
                        default_value: None,
                        value_template: Some("Bearer {GITHUB_PERSONAL_ACCESS_TOKEN}".into()),
                        placeholder: Some("ghp_...".into()),
                        kind: "header".into(),
                        suggested_loom_key: Some("GITHUB_PERSONAL_ACCESS_TOKEN".into()),
                    }],
                },
                RegistryInstallOption {
                    id: "oci:github-mcp-server".into(),
                    label: "Docker (OCI)".into(),
                    kind: "stdio".into(),
                    runtime: Some("docker".into()),
                    package_type: Some("oci".into()),
                    command: Some("docker".into()),
                    args_template: vec![
                        "run".into(),
                        "-i".into(),
                        "--rm".into(),
                        "-e".into(),
                        "GITHUB_PERSONAL_ACCESS_TOKEN".into(),
                        "ghcr.io/github/github-mcp-server".into(),
                    ],
                    env_template: BTreeMap::from([(
                        "GITHUB_PERSONAL_ACCESS_TOKEN".into(),
                        "{GITHUB_PERSONAL_ACCESS_TOKEN}".into(),
                    )]),
                    url_template: None,
                    headers_template: BTreeMap::new(),
                    inputs: vec![RegistryInputVar {
                        name: "GITHUB_PERSONAL_ACCESS_TOKEN".into(),
                        label: "GITHUB_PERSONAL_ACCESS_TOKEN".into(),
                        description: "GitHub Personal Access Token passed into container env".into(),
                        required: true,
                        secret: true,
                        default_value: None,
                        value_template: None,
                        placeholder: Some("ghp_...".into()),
                        kind: "env".into(),
                        suggested_loom_key: Some("GITHUB_PERSONAL_ACCESS_TOKEN".into()),
                    }],
                },
            ],
        },
        RegistryServerItem {
            id: "curated/markitdown".into(),
            suggested_name: "markitdown".into(),
            title: "MarkItDown".into(),
            description: "Convert PDF, Office documents, HTML, and local files cleanly to Markdown.".into(),
            description_zh: Some("微软开源文档解析工具，支持将 PDF、Office 文档与网页一键转换为 Markdown。".into()),
            category: "productivity".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: None,
            repository_url: Some("https://github.com/microsoft/markitdown".into()),
            install_options: vec![RegistryInstallOption {
                id: "pypi:markitdown-mcp".into(),
                label: "uvx (PyPI)".into(),
                kind: "stdio".into(),
                runtime: Some("uvx".into()),
                package_type: Some("pypi".into()),
                command: Some("uvx".into()),
                args_template: vec!["markitdown-mcp".into()],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: Vec::new(),
            }],
        },
        RegistryServerItem {
            id: "curated/tavily".into(),
            suggested_name: "tavily".into(),
            title: "Tavily Search".into(),
            description: "AI-optimized real-time web search and structured content extraction engine.".into(),
            description_zh: Some("面向 AI Agent 优化的实时联网搜索与网页正文提取引擎。".into()),
            category: "search".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: Some("https://tavily.com".into()),
            repository_url: Some("https://github.com/tavily-ai/tavily-mcp".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:tavily-mcp".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec!["-y".into(), "tavily-mcp@latest".into()],
                env_template: BTreeMap::from([("TAVILY_API_KEY".into(), "{TAVILY_API_KEY}".into())]),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: vec![RegistryInputVar {
                    name: "TAVILY_API_KEY".into(),
                    label: "TAVILY_API_KEY".into(),
                    description: "Tavily API key".into(),
                    required: true,
                    secret: true,
                    default_value: None,
                    value_template: None,
                    placeholder: Some("tvly-...".into()),
                    kind: "env".into(),
                    suggested_loom_key: Some("TAVILY_API_KEY".into()),
                }],
            }],
        },
        RegistryServerItem {
            id: "curated/brave-search".into(),
            suggested_name: "brave-search".into(),
            title: "Brave Search".into(),
            description: "Web and local search powered by the Brave Search API.".into(),
            description_zh: Some("基于 Brave Search API 的全网搜索与本地生活检索工具。".into()),
            category: "search".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: Some("https://brave.com/search/api/".into()),
            repository_url: Some("https://github.com/brave/brave-search-mcp-server".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:@modelcontextprotocol/server-brave-search".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec!["-y".into(), "@modelcontextprotocol/server-brave-search".into()],
                env_template: BTreeMap::from([("BRAVE_API_KEY".into(), "{BRAVE_API_KEY}".into())]),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: vec![RegistryInputVar {
                    name: "BRAVE_API_KEY".into(),
                    label: "BRAVE_API_KEY".into(),
                    description: "Brave Search API subscription token".into(),
                    required: true,
                    secret: true,
                    default_value: None,
                    value_template: None,
                    placeholder: Some("BSA...".into()),
                    kind: "env".into(),
                    suggested_loom_key: Some("BRAVE_API_KEY".into()),
                }],
            }],
        },
        RegistryServerItem {
            id: "curated/exa".into(),
            suggested_name: "exa".into(),
            title: "Exa Search".into(),
            description: "Semantic neural search across web pages, code repositories, and research papers.".into(),
            description_zh: Some("语义检索与网页/代码上下文搜索服务，适合技术调研与论文追踪。".into()),
            category: "search".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: Some("https://exa.ai".into()),
            repository_url: Some("https://github.com/exa-labs/exa-mcp-server".into()),
            install_options: vec![
                RegistryInstallOption {
                    id: "npm:exa-mcp-server".into(),
                    label: "npm (npx)".into(),
                    kind: "stdio".into(),
                    runtime: Some("npx".into()),
                    package_type: Some("npm".into()),
                    command: Some("npx".into()),
                    args_template: vec!["-y".into(), "exa-mcp-server".into()],
                    env_template: BTreeMap::from([("EXA_API_KEY".into(), "{EXA_API_KEY}".into())]),
                    url_template: None,
                    headers_template: BTreeMap::new(),
                    inputs: vec![RegistryInputVar {
                        name: "EXA_API_KEY".into(),
                        label: "EXA_API_KEY".into(),
                        description: "Exa API key".into(),
                        required: true,
                        secret: true,
                        default_value: None,
                        value_template: None,
                        placeholder: None,
                        kind: "env".into(),
                        suggested_loom_key: Some("EXA_API_KEY".into()),
                    }],
                },
                RegistryInstallOption {
                    id: "remote:exa".into(),
                    label: "Streamable HTTP".into(),
                    kind: "http".into(),
                    runtime: None,
                    package_type: Some("remote".into()),
                    command: None,
                    args_template: Vec::new(),
                    env_template: BTreeMap::new(),
                    url_template: Some("https://mcp.exa.ai/mcp".into()),
                    headers_template: BTreeMap::new(),
                    inputs: Vec::new(),
                },
            ],
        },
        RegistryServerItem {
            id: "curated/firecrawl".into(),
            suggested_name: "firecrawl".into(),
            title: "Firecrawl".into(),
            description: "Full-site crawling, dynamic JS page scraping, and structured Markdown extraction.".into(),
            description_zh: Some("全站爬虫与动态渲染网页抓取出站服务，输出干净结构化数据。".into()),
            category: "search".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: Some("https://firecrawl.dev".into()),
            repository_url: Some("https://github.com/firecrawl/firecrawl-mcp-server".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:firecrawl-mcp".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec!["-y".into(), "firecrawl-mcp".into()],
                env_template: BTreeMap::from([("FIRECRAWL_API_KEY".into(), "{FIRECRAWL_API_KEY}".into())]),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: vec![RegistryInputVar {
                    name: "FIRECRAWL_API_KEY".into(),
                    label: "FIRECRAWL_API_KEY".into(),
                    description: "Firecrawl API key".into(),
                    required: true,
                    secret: true,
                    default_value: None,
                    value_template: None,
                    placeholder: Some("fc-...".into()),
                    kind: "env".into(),
                    suggested_loom_key: Some("FIRECRAWL_API_KEY".into()),
                }],
            }],
        },
        RegistryServerItem {
            id: "curated/postgres".into(),
            suggested_name: "postgres".into(),
            title: "PostgreSQL".into(),
            description: "Read-only SQL querying and database schema inspection for PostgreSQL.".into(),
            description_zh: Some("PostgreSQL 数据库表结构探查与只读 SQL 查询工具。".into()),
            category: "database".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: true,
            stars: None,
            updated_at: None,
            website_url: None,
            repository_url: Some("https://github.com/modelcontextprotocol/servers".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:@modelcontextprotocol/server-postgres".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec![
                    "-y".into(),
                    "@modelcontextprotocol/server-postgres".into(),
                    "{database_url}".into(),
                ],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: vec![RegistryInputVar {
                    name: "database_url".into(),
                    label: "PostgreSQL Connection URI".into(),
                    description: "Connection string in postgresql://user:pass@host:5432/db format".into(),
                    required: true,
                    secret: true,
                    default_value: None,
                    value_template: None,
                    placeholder: Some("postgresql://localhost:5432/mydb".into()),
                    kind: "arg".into(),
                    suggested_loom_key: None,
                }],
            }],
        },
        RegistryServerItem {
            id: "curated/desktop-commander".into(),
            suggested_name: "desktop-commander".into(),
            title: "Desktop Commander".into(),
            description: "Terminal execution, file diff editing, and local process management toolset.".into(),
            description_zh: Some("本地终端命令执行、增量代码 Diff 修改与进程管理强化工具集。".into()),
            category: "filesystem".into(),
            source: SOURCE_CURATED.into(),
            version: Some("latest".into()),
            official_verified: false,
            stars: None,
            updated_at: None,
            website_url: Some("https://desktopcommander.app".into()),
            repository_url: Some("https://github.com/wonderwhy-er/DesktopCommanderMCP".into()),
            install_options: vec![RegistryInstallOption {
                id: "npm:@wonderwhy-er/desktop-commander".into(),
                label: "npm (npx)".into(),
                kind: "stdio".into(),
                runtime: Some("npx".into()),
                package_type: Some("npm".into()),
                command: Some("npx".into()),
                args_template: vec!["-y".into(), "@wonderwhy-er/desktop-commander".into()],
                env_template: BTreeMap::new(),
                url_template: None,
                headers_template: BTreeMap::new(),
                inputs: Vec::new(),
            }],
        },
    ]
}

// ---------------------------------------------------------------------------
// 单元测试
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    struct RegistrySandbox {
        root: PathBuf,
    }

    impl RegistrySandbox {
        fn new(tag: &str) -> Self {
            let root = std::env::temp_dir().join(format!("loom-reg-test-{}-{}", tag, std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).expect("create sandbox");
            std::env::set_var("LOOM_MCP_HUB_DIR", &root);
            Self { root }
        }
    }

    impl Drop for RegistrySandbox {
        fn drop(&mut self) {
            std::env::remove_var("LOOM_MCP_HUB_DIR");
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn test_curated_catalog_integrity() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = RegistrySandbox::new("curated");

        let items = curated_catalog();
        assert_eq!(items.len(), 16);
        let mut ids = HashSet::new();
        for item in &items {
            assert!(ids.insert(item.id.clone()), "duplicate id: {}", item.id);
            assert!(!item.suggested_name.is_empty());
            assert!(!item.title.is_empty());
            assert!(item.description_zh.as_deref().map(|s| !s.is_empty()).unwrap_or(false));
            assert!(!item.install_options.is_empty(), "empty install_options for {}", item.id);
        }
        let filtered = search_registry("curated", Some("playwright"), None, None, None).unwrap();
        assert_eq!(filtered.items.len(), 1);
        assert_eq!(filtered.items[0].suggested_name, "playwright");
    }

    #[test]
    fn test_parse_registry_v01_packages_and_remotes() {
        let payload = serde_json::json!({
            "servers": [
                {
                    "server": {
                        "name": "io.github.upstash/context7-mcp",
                        "title": "Context7",
                        "description": "Up-to-date docs",
                        "version": "1.0.2",
                        "packages": [
                            { "registryType": "mcpb", "identifier": "bundle.zip" },
                            {
                                "registryType": "npm",
                                "identifier": "@upstash/context7-mcp",
                                "transport": { "type": "stdio" },
                                "environmentVariables": [
                                    { "name": "CONTEXT7_API_KEY", "isRequired": false, "isSecret": true, "description": "API Key" }
                                ]
                            }
                        ],
                        "remotes": [
                            {
                                "type": "streamable-http",
                                "url": "https://mcp.context7.com/mcp",
                                "headers": [
                                    { "name": "Authorization", "value": "Bearer {ctx_key}", "isRequired": true, "isSecret": true }
                                ]
                            }
                        ]
                    },
                    "_meta": {
                        "io.modelcontextprotocol.registry/official": {
                            "status": "active",
                            "updatedAt": "2026-12-10T14:56:36Z"
                        },
                        "io.modelcontextprotocol.registry/publisher-provided": {
                            "github": { "stargazerCount": 12345 }
                        }
                    }
                },
                {
                    "server": {
                        "name": "com.example/oci-gh",
                        "description": "GitHub OCI server",
                        "_meta": {
                            "io.modelcontextprotocol.registry/publisher-provided": {
                                "github": {
                                    "stargazerCount": 201122,
                                    "nameWithOwner": "github/github-mcp-server",
                                    "pushedAt": "2026-12-03T04:59:30Z"
                                }
                            }
                        },
                        "packages": [
                            {
                                "registryType": "oci",
                                "identifier": "ghcr.io/github/github-mcp-server",
                                "transport": { "type": "stdio" },
                                "runtimeArguments": [
                                    { "type": "named", "name": "-e", "value": "GITHUB_PERSONAL_ACCESS_TOKEN={pat}", "variables": { "pat": { "isSecret": true, "isRequired": true, "description": "Token" } } }
                                ]
                            }
                        ]
                    }
                },
                {
                    "server": {
                        "name": "com.example/empty-mcpb-only",
                        "description": "Should be filtered",
                        "packages": [
                            { "registryType": "mcpb", "identifier": "only.mcpb" }
                        ]
                    }
                }
            ],
            "metadata": {
                "nextCursor": "cursor-abc",
                "count": 2
            }
        });

        let page = parse_registry_v01_response(&payload, SOURCE_GITHUB).unwrap();
        assert_eq!(page.next_cursor.as_deref(), Some("cursor-abc"));
        assert_eq!(page.total_count, Some(2));
        assert_eq!(page.items.len(), 2, "mcpb-only item must be skipped");

        let ctx = &page.items[0];
        assert_eq!(ctx.suggested_name, "context7");
        assert_eq!(ctx.stars, Some(12345));
        assert_eq!(ctx.updated_at.as_deref(), Some("2026-12-10T14:56:36Z"));
        assert!(ctx.official_verified);
        assert_eq!(ctx.install_options.len(), 2);
        assert_eq!(ctx.install_options[0].command.as_deref(), Some("npx"));
        assert_eq!(ctx.install_options[0].args_template, vec!["-y", "@upstash/context7-mcp"]);
        assert_eq!(
            ctx.install_options[0].env_template.get("CONTEXT7_API_KEY").map(String::as_str),
            Some("{CONTEXT7_API_KEY}")
        );
        assert_eq!(ctx.install_options[1].kind, "http");
        assert_eq!(
            ctx.install_options[1].headers_template.get("Authorization").map(String::as_str),
            Some("Bearer {AUTHORIZATION}")
        );
        assert_eq!(ctx.install_options[1].inputs[0].suggested_loom_key.as_deref(), Some("CTX_KEY"));

        let oci = &page.items[1];
        assert_eq!(oci.stars, Some(201122));
        assert_eq!(oci.updated_at.as_deref(), Some("2026-12-03T04:59:30Z"));
        assert_eq!(
            oci.repository_url.as_deref(),
            Some("https://github.com/github/github-mcp-server")
        );
        assert_eq!(oci.install_options[0].command.as_deref(), Some("docker"));
        assert_eq!(
            oci.install_options[0].args_template,
            vec!["run", "-i", "--rm", "-e", "GITHUB_PERSONAL_ACCESS_TOKEN", "ghcr.io/github/github-mcp-server"]
        );
        assert_eq!(
            oci.install_options[0].env_template.get("GITHUB_PERSONAL_ACCESS_TOKEN").map(String::as_str),
            Some("{GITHUB_PERSONAL_ACCESS_TOKEN}")
        );
        assert!(oci.install_options[0].inputs[0].secret);
        assert!(oci.install_options[0].inputs[0].required);
    }

    #[test]
    fn test_settings_persistence_and_url_validation() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = RegistrySandbox::new("settings");

        assert!(load_settings().unwrap().default_source == SOURCE_CURATED);
        assert!(normalize_registry_base_url("ftp://bad").is_err());
        assert_eq!(
            normalize_registry_base_url("https://mcp.corp.local/v0.1/servers/").unwrap(),
            "https://mcp.corp.local"
        );

        let saved = save_settings(&RegistrySettings {
            default_source: SOURCE_CUSTOM.into(),
            custom_url: Some("https://mcp.corp.local/v0.1/".into()),
            last_sync_targets: vec!["mcode".into(), "zcode".into()],
            detected_runtimes: None,
        })
        .unwrap();
        assert_eq!(saved.custom_url.as_deref(), Some("https://mcp.corp.local"));

        let reloaded = load_settings().unwrap();
        assert_eq!(reloaded, saved);
    }

    #[test]
    fn test_runtime_detection_persistence_and_refresh() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());

        // 1) 首次探测会写入 mcp-registry.json，后续普通 save_settings(detected_runtimes: None) 会保留它
        {
            let _sandbox = RegistrySandbox::new("rt-first");
            assert!(load_settings().unwrap().detected_runtimes.is_none());

            let detected = get_or_detect_runtimes(false);
            let persisted = load_settings().unwrap();
            assert_eq!(persisted.detected_runtimes.as_ref(), Some(&detected));

            let saved_without_rt = save_settings(&RegistrySettings {
                default_source: SOURCE_GITHUB.into(),
                custom_url: None,
                last_sync_targets: vec!["mcode".into()],
                detected_runtimes: None,
            })
            .unwrap();
            assert_eq!(saved_without_rt.detected_runtimes.as_ref(), Some(&detected));
            assert_eq!(load_settings().unwrap().detected_runtimes.as_ref(), Some(&detected));
        }

        // 2) 若磁盘已有持久化记录，get_or_detect_runtimes(false) 直接复用而不重新扫描；force_refresh=true 会覆盖
        {
            let _sandbox = RegistrySandbox::new("rt-override");
            let seeded = vec!["mock-sentinel-runtime".to_string()];
            save_settings(&RegistrySettings {
                default_source: SOURCE_CURATED.into(),
                custom_url: None,
                last_sync_targets: vec!["all".into()],
                detected_runtimes: Some(seeded.clone()),
            })
            .unwrap();

            assert_eq!(get_or_detect_runtimes(false), seeded);
            assert_eq!(
                search_registry("curated", None, None, None, None)
                    .unwrap()
                    .available_runtimes,
                seeded
            );

            let refreshed = get_or_detect_runtimes(true);
            assert_eq!(refreshed, detect_runtimes());
            assert_ne!(refreshed, seeded);
            assert_eq!(load_settings().unwrap().detected_runtimes.as_ref(), Some(&refreshed));
        }
    }

    #[test]
    fn test_default_page_limit_for_source_and_error_chain() {
        assert_eq!(default_page_limit_for_source(SOURCE_GITHUB), GITHUB_PAGE_LIMIT);
        assert_eq!(default_page_limit_for_source(SOURCE_OFFICIAL), DEFAULT_PAGE_LIMIT);
        assert_eq!(default_page_limit_for_source(SOURCE_CUSTOM), DEFAULT_PAGE_LIMIT);

        #[derive(Debug)]
        struct DummyErr {
            msg: &'static str,
            src: Option<Box<DummyErr>>,
        }
        impl std::fmt::Display for DummyErr {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.msg)
            }
        }
        impl std::error::Error for DummyErr {
            fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
                self.src.as_deref().map(|e| e as &(dyn std::error::Error + 'static))
            }
        }

        let err = DummyErr {
            msg: "error decoding response body",
            src: Some(Box::new(DummyErr {
                msg: "error decoding response body",
                src: Some(Box::new(DummyErr {
                    msg: "operation timed out",
                    src: None,
                })),
            })),
        };
        assert_eq!(
            format_error_chain(&err),
            "error decoding response body: operation timed out"
        );
    }
}
