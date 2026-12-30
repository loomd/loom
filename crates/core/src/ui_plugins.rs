//! 全局 UI Tab 插件管理内核（spec 112-global-ui-tab-plugins）。
//!
//! - 真身目录：`cli_install::loom_home_dir().join("ui-plugins")`，
//!   Release 模式为 `~/.loom/ui-plugins/<id>/`，Dev 模式自动隔离至 `~/.loom-dev/ui-plugins/<id>/`。
//! - 与 `plugin_hub.rs`（`~/.loom/plugins.json` 跨 Agent 能力包扇出）完全正交，互不干扰。
//! - 每个插件由 `manifest.json` 与入口静态文件（默认 `index.html`，允许为空由 AI 实时绘制）构成。
//! - 数据读写严格限制在 `[plugin_dir] + manifest.data_roots` 白名单内，写入采用原子替换并支持 `mtime_ms` 乐观锁。

use crate::cli_install;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const UI_PLUGINS_DIR_NAME: &str = "ui-plugins";
pub const PROJECT_PLUGINS_REL_DIR: &str = ".loom/plugins";
pub const UI_PLUGIN_STATE_DIR_NAME: &str = "ui-plugin-state";
pub const UI_PLUGIN_STATE_PROJECTS_DIR_NAME: &str = "projects";
pub const UI_PLUGIN_MANIFEST_FILE: &str = "manifest.json";
pub const UI_PLUGIN_KV_FILE: &str = "kv.json";
pub const UI_PLUGIN_COOKIES_FILE: &str = "cookies.json";
pub const DEFAULT_ENTRY_FILE: &str = "index.html";
pub const PROJECT_POINTER_SKILL_NAME: &str = "loom-ui-plugins";
pub const VALID_PLUGIN_PERMISSIONS: &[&str] = &["net", "openUrl", "exec", "spawn", "fs:all", "kv"];
pub const MAX_HTTP_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const PROJECT_POINTER_MARKER: &str = "generated-by: loom-ui-plugin-pointer";
const PROJECT_POINTER_EXCLUDE_ENTRY: &str = ".agents/skills/loom-ui-plugins/";
const MAX_PLUGIN_ID_LEN: usize = 64;
const MAX_DATA_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_KV_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ASSET_FILE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_COOKIES_PER_PLUGIN: usize = 512;

fn default_entry() -> String {
    DEFAULT_ENTRY_FILE.to_string()
}

/// 插件目录内 `manifest.json` 的结构定义。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginManifest {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default = "default_entry")]
    pub entry: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, alias = "data_roots")]
    pub data_roots: Vec<String>,
    /// 绑定的项目 ID 列表；为空表示未绑定任何项目（所有项目均不可见）。
    #[serde(default, alias = "project_ids")]
    pub project_ids: Vec<String>,
    /// 声明的宿主能力权限列表（声明即生效、未声明拒绝）。
    #[serde(default)]
    pub permissions: Vec<String>,
}

/// UI 插件来源作用域。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum UiPluginScope {
    #[default]
    Global,
    Project,
}

/// 返回给前端的插件视图对象。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginView {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub entry: String,
    pub icon: Option<String>,
    pub version: Option<String>,
    pub dir_path: String,
    pub entry_path: String,
    pub entry_exists: bool,
    pub data_roots: Vec<String>,
    pub project_ids: Vec<String>,
    pub permissions: Vec<String>,
    pub manifest_error: Option<String>,
    #[serde(default)]
    pub scope: UiPluginScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
}

/// 插件读取数据文件返回值。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginDataRead {
    pub path: String,
    pub content: String,
    pub mtime_ms: u64,
}

/// 插件写入数据文件返回值。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginDataWrite {
    pub path: String,
    pub mtime_ms: u64,
}

/// 插件列目录返回的条目。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginDirEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime_ms: u64,
}

/// 解析全局 Loom 插件根目录：`<loom_home>/ui-plugins`。
pub fn ui_plugins_root_dir() -> Result<PathBuf, String> {
    let home = cli_install::loom_home_dir()
        .ok_or_else(|| "无法解析 Loom 全局目录（LOOM_HOME_DIR / HOME）".to_string())?;
    Ok(home.join(UI_PLUGINS_DIR_NAME))
}

/// 解析全局 Loom 插件运行期状态根目录：`<loom_home>/ui-plugin-state`。
pub fn ui_plugin_state_root_dir() -> Result<PathBuf, String> {
    let home = cli_install::loom_home_dir()
        .ok_or_else(|| "无法解析 Loom 全局目录（LOOM_HOME_DIR / HOME）".to_string())?;
    Ok(home.join(UI_PLUGIN_STATE_DIR_NAME))
}

/// 解析单个插件的运行期状态目录：`<state_root>/<id>`（全局）或 `<state_root>/projects/<project_id>/<id>`（项目级）。
pub fn ui_plugin_state_dir_for_at(
    state_root: &Path,
    id: &str,
    project_id: Option<&str>,
) -> Result<PathBuf, String> {
    validate_plugin_id(id)?;
    match normalize_optional_project_id(project_id)? {
        None => Ok(state_root.join(id)),
        Some(pid) => Ok(state_root
            .join(UI_PLUGIN_STATE_PROJECTS_DIR_NAME)
            .join(pid)
            .join(id)),
    }
}

/// 解析单个插件的运行期状态目录：`<state_root>/<id>`。
pub fn ui_plugin_state_dir_at(state_root: &Path, id: &str) -> Result<PathBuf, String> {
    ui_plugin_state_dir_for_at(state_root, id, None)
}

/// 解析单个插件的运行期状态目录：`<loom_home>/ui-plugin-state/<id>`。
pub fn ui_plugin_state_dir(id: &str) -> Result<PathBuf, String> {
    let state_root = ui_plugin_state_root_dir()?;
    ui_plugin_state_dir_at(&state_root, id)
}

/// 校验并规范化可选的项目 ID，防止路径穿越。
pub fn normalize_optional_project_id(project_id: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = project_id else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed == "." || trimmed == ".." {
        return Err(format!("非法的项目 ID: '{}'", raw));
    }
    if trimmed
        .chars()
        .any(|c| c == '/' || c == '\\' || c == ':' || c.is_control())
    {
        return Err(format!("项目 ID 包含非法字符: '{}'", raw));
    }
    Ok(Some(trimmed.to_string()))
}

/// 生成用于运行时进程/请求/监听隔离的唯一键。
pub fn ui_plugin_runtime_key(id: &str, project_id: Option<&str>) -> String {
    match project_id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(pid) => format!("project:{}:{}", pid, id),
        None => id.to_string(),
    }
}

/// 计算指定项目下的项目级插件根目录：`<project_root>/.loom/plugins`。
pub fn project_plugins_root_for(project_root: &Path) -> PathBuf {
    project_root.join(PROJECT_PLUGINS_REL_DIR)
}

/// 校验并去重权限列表（保持传入顺序）。
pub fn validate_permissions(items: Vec<String>) -> Result<Vec<String>, String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for raw in items {
        let perm = raw.trim();
        if perm.is_empty() {
            continue;
        }
        if !VALID_PLUGIN_PERMISSIONS.contains(&perm) {
            return Err(format!(
                "不支持的插件权限 '{}'，允许值: {}",
                perm,
                VALID_PLUGIN_PERMISSIONS.join(", ")
            ));
        }
        if seen.insert(perm.to_string()) {
            out.push(perm.to_string());
        }
    }
    Ok(out)
}

/// 判断清单是否声明了指定权限。
pub fn has_permission(manifest: &UiPluginManifest, perm: &str) -> bool {
    manifest.permissions.iter().any(|p| p.trim() == perm)
}

/// 强制校验插件是否具备指定权限。
pub fn require_ui_plugin_permission_at(
    root: &Path,
    id: &str,
    perm: &str,
) -> Result<(PathBuf, UiPluginManifest), String> {
    let (plugin_dir, manifest) = load_valid_manifest(root, id)?;
    if !has_permission(&manifest, perm) {
        return Err(format!(
            "权限拒绝：Loom 插件 '{}' 未在 manifest.json 的 permissions 中声明 '{}'",
            id, perm
        ));
    }
    Ok((plugin_dir, manifest))
}

pub fn require_ui_plugin_permission(
    id: &str,
    perm: &str,
) -> Result<(PathBuf, UiPluginManifest), String> {
    require_ui_plugin_permission_for(id, None, perm)
}

pub fn require_ui_plugin_permission_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    perm: &str,
) -> Result<(PathBuf, Option<PathBuf>, UiPluginManifest), String> {
    let (plugin_dir, project_root, manifest) =
        load_valid_manifest_for_at(global_root, projects, id, project_id)?;
    if !has_permission(&manifest, perm) {
        return Err(format!(
            "权限拒绝：Loom 插件 '{}' 未在 manifest.json 的 permissions 中声明 '{}'",
            id, perm
        ));
    }
    Ok((plugin_dir, project_root, manifest))
}

pub fn require_ui_plugin_permission_for(
    id: &str,
    project_id: Option<&str>,
    perm: &str,
) -> Result<(PathBuf, UiPluginManifest), String> {
    let global_root = ui_plugins_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    let (dir, _proj_root, manifest) =
        require_ui_plugin_permission_for_at(&global_root, &projects, id, project_id, perm)?;
    Ok((dir, manifest))
}

/// 校验 `openUrl` 目标地址（仅放行 `http://` 与 `https://`）。
pub fn validate_open_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL 不能为空".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("URL 包含非法控制字符".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err(format!("openUrl 仅允许 http:// 或 https:// 协议: {}", trimmed));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("无效的 URL '{}': {}", trimmed, e))?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        other => Err(format!("openUrl 不支持协议 '{}'", other)),
    }
}

/// 校验插件 ID：仅允许小写字母、数字、`-`、`_`，首字符为字母或数字，防止路径穿越。
pub fn validate_plugin_id(id: &str) -> Result<(), String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("插件 ID 不能为空".to_string());
    }
    if trimmed.len() > MAX_PLUGIN_ID_LEN {
        return Err(format!("插件 ID 长度不能超过 {} 个字符", MAX_PLUGIN_ID_LEN));
    }
    if trimmed != id {
        return Err("插件 ID 不能包含首尾空白".to_string());
    }
    let mut chars = trimmed.chars();
    let first = chars.next().unwrap();
    if !first.is_ascii_lowercase() && !first.is_ascii_digit() {
        return Err(format!("插件 ID '{}' 必须以小写字母或数字开头", id));
    }
    if !chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_') {
        return Err(format!(
            "插件 ID '{}' 仅允许小写字母、数字、'-' 与 '_'",
            id
        ));
    }
    Ok(())
}

/// 校验相对路径：禁止空路径、绝对路径、盘符前缀与 `..` 父级跳转。
pub fn validate_rel_path(rel: &str) -> Result<PathBuf, String> {
    let normalized = rel.replace('\\', "/");
    let trimmed = normalized.trim_start_matches("./");
    if trimmed.is_empty() {
        return Err("相对路径不能为空".to_string());
    }
    let p = Path::new(trimmed);
    if p.is_absolute() {
        return Err(format!("不允许使用绝对路径: {}", rel));
    }
    let mut out = PathBuf::new();
    for comp in p.components() {
        match comp {
            Component::Normal(seg) => out.push(seg),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(format!("非法相对路径（禁止越界）: {}", rel));
            }
        }
    }
    if out.as_os_str().is_empty() {
        return Err("相对路径不能为空".to_string());
    }
    Ok(out)
}

fn expand_home_prefix(raw: &str) -> PathBuf {
    if let Some(rest) = raw.strip_prefix("~/").or_else(|| raw.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    } else if raw == "~" {
        if let Some(home) = dirs::home_dir() {
            return home;
        }
    }
    PathBuf::from(raw)
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn canonicalize_preserving_tail(path: &Path) -> Result<PathBuf, String> {
    if path.exists() {
        return fs::canonicalize(path)
            .map_err(|e| format!("无法规范化路径 {:?}: {}", path, e));
    }
    let mut existing = path.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    while !existing.exists() {
        let Some(name) = existing.file_name() else {
            return Ok(normalize_lexical(path));
        };
        tail.push(name.to_os_string());
        if !existing.pop() {
            return Ok(normalize_lexical(path));
        }
    }
    let mut resolved = fs::canonicalize(&existing)
        .map_err(|e| format!("无法规范化祖先路径 {:?}: {}", existing, e))?;
    for seg in tail.into_iter().rev() {
        resolved.push(seg);
    }
    Ok(resolved)
}

fn path_key(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
        stripped.replace('/', "\\").trim_end_matches('\\').to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        s.trim_end_matches('/').to_string()
    }
}

fn is_path_within(candidate: &Path, root: &Path) -> bool {
    let c = path_key(candidate);
    let r = path_key(root);
    if c == r {
        return true;
    }
    #[cfg(target_os = "windows")]
    let sep = '\\';
    #[cfg(not(target_os = "windows"))]
    let sep = '/';
    if r.is_empty() {
        return false;
    }
    c.starts_with(&format!("{}{}", r, sep))
}

fn metadata_mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn display_path_string(path: &Path) -> String {
    let raw = path.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string()
    }
    #[cfg(not(target_os = "windows"))]
    {
        raw
    }
}

fn atomic_write_text(path: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("无法创建父目录 {:?}: {}", parent, e))?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_path = path.with_file_name(format!(
        ".loom_tmp_{}_{}_{}",
        std::process::id(),
        nanos,
        file_name
    ));
    fs::write(&tmp_path, content.as_bytes())
        .map_err(|e| format!("写入临时文件失败 {:?}: {}", tmp_path, e))?;
    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("原子替换文件失败 {:?}: {}", path, e));
    }
    Ok(())
}

fn expand_data_root_entry(raw: &str, plugin_dir: &Path, project_root: Option<&Path>) -> PathBuf {
    let replaced = match project_root {
        Some(pr) => {
            let pr_str = display_path_string(pr).replace('\\', "/");
            let pr_clean = pr_str.trim_end_matches('/');
            raw.replace("${projectRoot}", pr_clean)
                .replace("${PROJECT_ROOT}", pr_clean)
        }
        None => raw.to_string(),
    };
    let expanded = expand_home_prefix(&replaced);
    if expanded.is_absolute() {
        expanded
    } else {
        plugin_dir.join(expanded)
    }
}

/// 解析插件白名单根目录集合：`[plugin_dir] + manifest.data_roots`（支持 `${projectRoot}`）。
pub fn resolve_allowed_roots_for_project(
    plugin_dir: &Path,
    project_root: Option<&Path>,
    manifest: &UiPluginManifest,
) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let mut seen = BTreeSet::new();

    if let Ok(canon) = canonicalize_preserving_tail(plugin_dir) {
        let key = path_key(&canon);
        if seen.insert(key) {
            roots.push(canon);
        }
    }

    for raw in &manifest.data_roots {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let joined = expand_data_root_entry(trimmed, plugin_dir, project_root);
        if let Ok(canon) = canonicalize_preserving_tail(&joined) {
            let key = path_key(&canon);
            if seen.insert(key) {
                roots.push(canon);
            }
        }
    }

    roots
}

/// 解析插件白名单根目录集合：`[plugin_dir] + manifest.data_roots`。
pub fn resolve_allowed_roots_for(plugin_dir: &Path, manifest: &UiPluginManifest) -> Vec<PathBuf> {
    resolve_allowed_roots_for_project(plugin_dir, None, manifest)
}

fn normalize_string_list(items: Vec<String>) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for raw in items {
        let trimmed = raw.trim().to_string();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            out.push(trimmed);
        }
    }
    out
}

fn load_manifest_view_with_scope(
    plugin_dir: &Path,
    folder_id: &str,
    scope: UiPluginScope,
    project_id: Option<String>,
    project_name: Option<String>,
) -> UiPluginView {
    let manifest_path = plugin_dir.join(UI_PLUGIN_MANIFEST_FILE);
    let dir_str = display_path_string(plugin_dir);

    let make_err = |err: String| UiPluginView {
        id: folder_id.to_string(),
        name: folder_id.to_string(),
        description: None,
        entry: DEFAULT_ENTRY_FILE.to_string(),
        icon: None,
        version: None,
        dir_path: dir_str.clone(),
        entry_path: display_path_string(&plugin_dir.join(DEFAULT_ENTRY_FILE)),
        entry_exists: false,
        data_roots: Vec::new(),
        project_ids: Vec::new(),
        permissions: Vec::new(),
        manifest_error: Some(err),
        scope,
        project_id: project_id.clone(),
        project_name: project_name.clone(),
    };

    if let Err(e) = validate_plugin_id(folder_id) {
        return make_err(e);
    }

    let raw = match fs::read_to_string(&manifest_path) {
        Ok(s) => s,
        Err(e) => return make_err(format!("读取 manifest.json 失败: {}", e)),
    };

    let manifest: UiPluginManifest = match serde_json::from_str(&raw) {
        Ok(m) => m,
        Err(e) => return make_err(format!("解析 manifest.json 失败: {}", e)),
    };

    if manifest.id != folder_id {
        return make_err(format!(
            "manifest.json 中的 id ('{}') 与目录名 ('{}') 不一致",
            manifest.id, folder_id
        ));
    }

    let entry = if manifest.entry.trim().is_empty() {
        DEFAULT_ENTRY_FILE.to_string()
    } else {
        manifest.entry.trim().to_string()
    };

    let rel_entry = match validate_rel_path(&entry) {
        Ok(r) => r,
        Err(e) => return make_err(format!("entry 字段无效: {}", e)),
    };

    let permissions = match validate_permissions(manifest.permissions) {
        Ok(p) => p,
        Err(e) => return make_err(format!("permissions 字段无效: {}", e)),
    };

    let entry_full = plugin_dir.join(&rel_entry);
    let entry_exists = entry_full.is_file();
    let data_roots = normalize_string_list(manifest.data_roots);
    let project_ids = if scope == UiPluginScope::Project {
        Vec::new()
    } else {
        normalize_string_list(manifest.project_ids)
    };

    UiPluginView {
        id: manifest.id,
        name: if manifest.name.trim().is_empty() {
            folder_id.to_string()
        } else {
            manifest.name.trim().to_string()
        },
        description: manifest
            .description
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        entry: rel_entry.to_string_lossy().replace('\\', "/"),
        icon: manifest
            .icon
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        version: manifest
            .version
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        dir_path: dir_str,
        entry_path: display_path_string(&entry_full),
        entry_exists,
        data_roots,
        project_ids,
        permissions,
        manifest_error: None,
        scope,
        project_id,
        project_name,
    }
}

fn list_plugins_in_dir(
    root: &Path,
    scope: UiPluginScope,
    project_id: Option<&str>,
    project_name: Option<&str>,
) -> Result<Vec<UiPluginView>, String> {
    if !root.exists() {
        return Ok(Vec::new());
    }
    let mut items = Vec::new();
    let rd = fs::read_dir(root).map_err(|e| format!("读取插件目录失败 {:?}: {}", root, e))?;
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(folder_name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if folder_name.starts_with('.') {
            continue;
        }
        if !path.join(UI_PLUGIN_MANIFEST_FILE).exists() {
            continue;
        }
        items.push(load_manifest_view_with_scope(
            &path,
            folder_name,
            scope,
            project_id.map(str::to_string),
            project_name.map(str::to_string),
        ));
    }
    items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.cmp(&b.id)));
    Ok(items)
}

/// 列出指定插件根目录下的所有全局 UI 插件。
pub fn list_ui_plugins_at(root: &Path) -> Result<Vec<UiPluginView>, String> {
    list_plugins_in_dir(root, UiPluginScope::Global, None, None)
}

/// 列出指定项目 `.loom/plugins/` 下的所有项目级 UI 插件。
pub fn list_project_ui_plugins_at(project: &crate::storage::Project) -> Result<Vec<UiPluginView>, String> {
    let root = project_plugins_root_for(&project.root_path);
    list_plugins_in_dir(
        &root,
        UiPluginScope::Project,
        Some(&project.id),
        Some(&project.name),
    )
}

/// 列出全局插件 + 所有已注册项目的项目级插件（自动去重排序）。
pub fn list_ui_plugins_all_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
) -> Result<Vec<UiPluginView>, String> {
    let mut items = list_ui_plugins_at(global_root)?;
    for proj in projects {
        if !proj.root_path.is_dir() {
            continue;
        }
        if let Ok(proj_plugins) = list_project_ui_plugins_at(proj) {
            items.extend(proj_plugins);
        }
    }
    items.sort_by(|a, b| {
        a.name
            .to_lowercase()
            .cmp(&b.name.to_lowercase())
            .then_with(|| a.id.cmp(&b.id))
            .then_with(|| match (a.scope, b.scope) {
                (UiPluginScope::Project, UiPluginScope::Global) => std::cmp::Ordering::Less,
                (UiPluginScope::Global, UiPluginScope::Project) => std::cmp::Ordering::Greater,
                _ => a.project_id.cmp(&b.project_id),
            })
    });
    Ok(items)
}

pub fn list_ui_plugins() -> Result<Vec<UiPluginView>, String> {
    let root = ui_plugins_root_dir()?;
    let _ = fs::create_dir_all(&root);
    let projects = crate::storage::get_projects().unwrap_or_default();
    list_ui_plugins_all_at(&root, &projects)
}

/// 解析插件作用域对应的插件根目录与可选项目根目录。
pub fn resolve_plugins_root_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    project_id: Option<&str>,
) -> Result<(PathBuf, Option<PathBuf>, UiPluginScope, Option<String>), String> {
    match normalize_optional_project_id(project_id)? {
        None => Ok((global_root.to_path_buf(), None, UiPluginScope::Global, None)),
        Some(pid) => {
            let proj = projects
                .iter()
                .find(|p| p.id == pid)
                .ok_or_else(|| format!("未找到项目 '{}'", pid))?;
            if !proj.root_path.is_dir() {
                return Err(format!("项目 '{}' 的根目录不存在", proj.name));
            }
            Ok((
                project_plugins_root_for(&proj.root_path),
                Some(proj.root_path.clone()),
                UiPluginScope::Project,
                Some(proj.name.clone()),
            ))
        }
    }
}

/// 获取单个插件详情（支持全局或项目级作用域）。
pub fn get_ui_plugin_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
) -> Result<UiPluginView, String> {
    validate_plugin_id(id)?;
    let norm_pid = normalize_optional_project_id(project_id)?;
    let (root, _proj_root, scope, proj_name) =
        resolve_plugins_root_for_at(global_root, projects, norm_pid.as_deref())?;
    let plugin_dir = root.join(id);
    if !plugin_dir.is_dir() {
        return Err(format!("UI 插件 '{}' 不存在", id));
    }
    Ok(load_manifest_view_with_scope(&plugin_dir, id, scope, norm_pid, proj_name))
}

/// 获取单个全局插件详情。
pub fn get_ui_plugin_at(root: &Path, id: &str) -> Result<UiPluginView, String> {
    get_ui_plugin_for_at(root, &[], id, None)
}

pub fn get_ui_plugin_for(id: &str, project_id: Option<&str>) -> Result<UiPluginView, String> {
    let global_root = ui_plugins_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    get_ui_plugin_for_at(&global_root, &projects, id, project_id)
}

pub fn get_ui_plugin(id: &str) -> Result<UiPluginView, String> {
    get_ui_plugin_for(id, None)
}

fn load_valid_manifest_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
) -> Result<(PathBuf, Option<PathBuf>, UiPluginManifest), String> {
    validate_plugin_id(id)?;
    let norm_pid = normalize_optional_project_id(project_id)?;
    let (root, proj_root, _scope, _proj_name) =
        resolve_plugins_root_for_at(global_root, projects, norm_pid.as_deref())?;
    let plugin_dir = root.join(id);
    if !plugin_dir.is_dir() {
        return Err(format!("Loom 插件 '{}' 不存在", id));
    }
    let manifest_path = plugin_dir.join(UI_PLUGIN_MANIFEST_FILE);
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("读取 manifest.json 失败: {}", e))?;
    let mut manifest: UiPluginManifest = serde_json::from_str(&raw)
        .map_err(|e| format!("解析 manifest.json 失败: {}", e))?;
    if manifest.id != id {
        return Err(format!(
            "manifest.json 中的 id ('{}') 与目录名 ('{}') 不一致",
            manifest.id, id
        ));
    }
    manifest.permissions = validate_permissions(manifest.permissions)?;
    Ok((plugin_dir, proj_root, manifest))
}

fn load_valid_manifest(root: &Path, id: &str) -> Result<(PathBuf, UiPluginManifest), String> {
    let (dir, _proj_root, manifest) = load_valid_manifest_for_at(root, &[], id, None)?;
    Ok((dir, manifest))
}

/// 创建一个新的空白 Loom 插件（仅写入 `manifest.json`，支持全局或指定项目 `.loom/plugins/`）。
#[allow(clippy::too_many_arguments)]
pub fn create_ui_plugin_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    name: &str,
    description: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
    permissions: Vec<String>,
    target_project_id: Option<&str>,
) -> Result<UiPluginView, String> {
    validate_plugin_id(id)?;
    let display_name = name.trim();
    if display_name.is_empty() {
        return Err("插件名称不能为空".to_string());
    }
    let valid_perms = validate_permissions(permissions)?;
    let norm_pid = normalize_optional_project_id(target_project_id)?;
    let (root, _proj_root, scope, proj_name) =
        resolve_plugins_root_for_at(global_root, projects, norm_pid.as_deref())?;
    fs::create_dir_all(&root).map_err(|e| format!("无法创建插件根目录: {}", e))?;
    let plugin_dir = root.join(id);
    if plugin_dir.exists() {
        return Err(format!("Loom 插件 '{}' 已存在", id));
    }
    fs::create_dir_all(&plugin_dir).map_err(|e| format!("无法创建插件目录: {}", e))?;

    let manifest = UiPluginManifest {
        id: id.to_string(),
        name: display_name.to_string(),
        description: description.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        entry: DEFAULT_ENTRY_FILE.to_string(),
        icon: None,
        version: Some("0.1.0".to_string()),
        data_roots: normalize_string_list(data_roots),
        project_ids: if scope == UiPluginScope::Project {
            Vec::new()
        } else {
            normalize_string_list(project_ids)
        },
        permissions: valid_perms,
    };
    let json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("序列化 manifest.json 失败: {}", e))?;
    atomic_write_text(&plugin_dir.join(UI_PLUGIN_MANIFEST_FILE), &json)?;
    Ok(load_manifest_view_with_scope(&plugin_dir, id, scope, norm_pid, proj_name))
}

/// 创建一个新的空白全局 Loom 插件（仅写入 `manifest.json`，不强制生成界面，等待 AI 绘制）。
pub fn create_ui_plugin_at(
    root: &Path,
    id: &str,
    name: &str,
    description: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
    permissions: Vec<String>,
) -> Result<UiPluginView, String> {
    create_ui_plugin_for_at(root, &[], id, name, description, data_roots, project_ids, permissions, None)
}

#[allow(clippy::too_many_arguments)]
pub fn create_ui_plugin_for(
    id: &str,
    name: &str,
    description: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
    permissions: Vec<String>,
    target_project_id: Option<&str>,
) -> Result<UiPluginView, String> {
    let global_root = ui_plugins_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    create_ui_plugin_for_at(
        &global_root,
        &projects,
        id,
        name,
        description,
        data_roots,
        project_ids,
        permissions,
        target_project_id,
    )
}

pub fn create_ui_plugin(
    id: &str,
    name: &str,
    description: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
    permissions: Vec<String>,
) -> Result<UiPluginView, String> {
    create_ui_plugin_for(id, name, description, data_roots, project_ids, permissions, None)
}

/// 更新指定 Loom 插件的 `manifest.json` 元数据（支持全局或项目级作用域）。
#[allow(clippy::too_many_arguments)]
pub fn update_ui_plugin_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    name: &str,
    description: Option<String>,
    entry: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
    permissions: Option<Vec<String>>,
    target_project_id: Option<&str>,
) -> Result<UiPluginView, String> {
    validate_plugin_id(id)?;
    let display_name = name.trim();
    if display_name.is_empty() {
        return Err("插件名称不能为空".to_string());
    }
    let norm_pid = normalize_optional_project_id(target_project_id)?;
    let (root, _proj_root, scope, proj_name) =
        resolve_plugins_root_for_at(global_root, projects, norm_pid.as_deref())?;
    let plugin_dir = root.join(id);
    if !plugin_dir.is_dir() {
        return Err(format!("Loom 插件 '{}' 不存在", id));
    }

    let existing = fs::read_to_string(plugin_dir.join(UI_PLUGIN_MANIFEST_FILE))
        .ok()
        .and_then(|raw| serde_json::from_str::<UiPluginManifest>(&raw).ok());

    let entry_raw = entry
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            existing
                .as_ref()
                .map(|m| m.entry.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| DEFAULT_ENTRY_FILE.to_string());
    let entry_rel = validate_rel_path(&entry_raw)?;
    let entry_normalized = entry_rel.to_string_lossy().replace('\\', "/");

    let resolved_permissions = match permissions {
        Some(list) => validate_permissions(list)?,
        None => validate_permissions(
            existing
                .as_ref()
                .map(|m| m.permissions.clone())
                .unwrap_or_default(),
        )?,
    };

    let manifest = UiPluginManifest {
        id: id.to_string(),
        name: display_name.to_string(),
        description: description
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        entry: entry_normalized,
        icon: existing.as_ref().and_then(|m| m.icon.clone()),
        version: existing
            .as_ref()
            .and_then(|m| m.version.clone())
            .or_else(|| Some("0.1.0".to_string())),
        data_roots: normalize_string_list(data_roots),
        project_ids: if scope == UiPluginScope::Project {
            Vec::new()
        } else {
            normalize_string_list(project_ids)
        },
        permissions: resolved_permissions,
    };
    let json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("序列化 manifest.json 失败: {}", e))?;
    atomic_write_text(&plugin_dir.join(UI_PLUGIN_MANIFEST_FILE), &json)?;
    Ok(load_manifest_view_with_scope(&plugin_dir, id, scope, norm_pid, proj_name))
}

/// 更新指定全局 Loom 插件的 `manifest.json` 元数据（保留原有 `icon` / `version` 字段；若原文件损坏也允许重写修复）。
#[allow(clippy::too_many_arguments)]
pub fn update_ui_plugin_at(
    root: &Path,
    id: &str,
    name: &str,
    description: Option<String>,
    entry: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
    permissions: Option<Vec<String>>,
) -> Result<UiPluginView, String> {
    update_ui_plugin_for_at(
        root,
        &[],
        id,
        name,
        description,
        entry,
        data_roots,
        project_ids,
        permissions,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn update_ui_plugin_for(
    id: &str,
    name: &str,
    description: Option<String>,
    entry: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
    permissions: Option<Vec<String>>,
    target_project_id: Option<&str>,
) -> Result<UiPluginView, String> {
    let global_root = ui_plugins_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    update_ui_plugin_for_at(
        &global_root,
        &projects,
        id,
        name,
        description,
        entry,
        data_roots,
        project_ids,
        permissions,
        target_project_id,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn update_ui_plugin(
    id: &str,
    name: &str,
    description: Option<String>,
    entry: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
    permissions: Option<Vec<String>>,
) -> Result<UiPluginView, String> {
    update_ui_plugin_for(
        id,
        name,
        description,
        entry,
        data_roots,
        project_ids,
        permissions,
        None,
    )
}

/// 删除指定目录内的插件文件夹（仅允许删除根目录直接子目录）。
pub fn delete_ui_plugin_at(root: &Path, id: &str) -> Result<(), String> {
    validate_plugin_id(id)?;
    let plugin_dir = root.join(id);
    if !plugin_dir.is_dir() {
        return Err(format!("Loom 插件 '{}' 不存在", id));
    }
    let root_canon = canonicalize_preserving_tail(root)?;
    let dir_canon = canonicalize_preserving_tail(&plugin_dir)?;
    if !is_path_within(&dir_canon, &root_canon) || path_key(&dir_canon) == path_key(&root_canon) {
        return Err("拒绝删除插件根目录之外的路径".to_string());
    }
    fs::remove_dir_all(&dir_canon).map_err(|e| format!("删除插件目录失败: {}", e))
}

/// 删除指定 Loom 插件目录及其独立运行期状态目录（支持全局或项目级作用域）。
pub fn delete_ui_plugin_with_state_for_at(
    global_root: &Path,
    state_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
) -> Result<(), String> {
    validate_plugin_id(id)?;
    let norm_pid = normalize_optional_project_id(project_id)?;
    let (root, _proj_root, _scope, _proj_name) =
        resolve_plugins_root_for_at(global_root, projects, norm_pid.as_deref())?;
    delete_ui_plugin_at(&root, id)?;
    let state_dir = ui_plugin_state_dir_for_at(state_root, id, norm_pid.as_deref())?;
    if state_dir.is_dir() {
        let state_root_canon = canonicalize_preserving_tail(state_root)?;
        let state_dir_canon = canonicalize_preserving_tail(&state_dir)?;
        if is_path_within(&state_dir_canon, &state_root_canon)
            && path_key(&state_dir_canon) != path_key(&state_root_canon)
        {
            fs::remove_dir_all(&state_dir_canon)
                .map_err(|e| format!("删除插件状态目录失败: {}", e))?;
        }
    }
    Ok(())
}

pub fn delete_ui_plugin_with_state_at(
    plugins_root: &Path,
    state_root: &Path,
    id: &str,
) -> Result<(), String> {
    delete_ui_plugin_with_state_for_at(plugins_root, state_root, &[], id, None)
}

pub fn delete_ui_plugin_for(id: &str, project_id: Option<&str>) -> Result<(), String> {
    let root = ui_plugins_root_dir()?;
    let state_root = ui_plugin_state_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    delete_ui_plugin_with_state_for_at(&root, &state_root, &projects, id, project_id)
}

pub fn delete_ui_plugin(id: &str) -> Result<(), String> {
    delete_ui_plugin_for(id, None)
}

fn resolve_scoped_target_for(
    plugin_dir: &Path,
    project_root: Option<&Path>,
    manifest: &UiPluginManifest,
    requested_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = requested_path.trim();
    if trimmed.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    let replaced = match project_root {
        Some(pr) => {
            let pr_str = display_path_string(pr).replace('\\', "/");
            let pr_clean = pr_str.trim_end_matches('/');
            trimmed
                .replace("${projectRoot}", pr_clean)
                .replace("${PROJECT_ROOT}", pr_clean)
        }
        None => trimmed.to_string(),
    };
    let expanded = expand_home_prefix(&replaced);
    let candidate = if expanded.is_absolute() {
        expanded
    } else {
        let rel = validate_rel_path(&replaced)?;
        plugin_dir.join(rel)
    };
    let resolved = canonicalize_preserving_tail(&candidate)?;
    if has_permission(manifest, "fs:all") {
        return Ok(resolved);
    }
    let allowed_roots = resolve_allowed_roots_for_project(plugin_dir, project_root, manifest);
    if !allowed_roots.iter().any(|r| is_path_within(&resolved, r)) {
        return Err(format!(
            "权限拒绝：路径 '{}' 不在插件 '{}' 的白名单目录（插件自身目录或 manifest.dataRoots）内；如需访问任意路径，请在 permissions 中声明 'fs:all'",
            requested_path, manifest.id
        ));
    }
    Ok(resolved)
}

/// 供 `downloadToFile` 等宿主能力校验并解析目标写入路径（遵循 `fs:all` 或 `plugin_dir + dataRoots`）。
pub fn resolve_ui_plugin_write_target_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    requested_path: &str,
) -> Result<PathBuf, String> {
    let (plugin_dir, project_root, manifest) =
        load_valid_manifest_for_at(global_root, projects, id, project_id)?;
    resolve_scoped_target_for(&plugin_dir, project_root.as_deref(), &manifest, requested_path)
}

pub fn resolve_ui_plugin_write_target_at(
    root: &Path,
    id: &str,
    requested_path: &str,
) -> Result<PathBuf, String> {
    resolve_ui_plugin_write_target_for_at(root, &[], id, None, requested_path)
}

pub fn resolve_ui_plugin_write_target_for(
    id: &str,
    project_id: Option<&str>,
    requested_path: &str,
) -> Result<PathBuf, String> {
    let global_root = ui_plugins_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    resolve_ui_plugin_write_target_for_at(&global_root, &projects, id, project_id, requested_path)
}

pub fn resolve_ui_plugin_write_target(id: &str, requested_path: &str) -> Result<PathBuf, String> {
    resolve_ui_plugin_write_target_for(id, None, requested_path)
}

/// 读取插件作用域内的文本数据文件（支持全局或项目级作用域）。
pub fn read_ui_plugin_data_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    requested_path: &str,
) -> Result<UiPluginDataRead, String> {
    let (plugin_dir, project_root, manifest) =
        load_valid_manifest_for_at(global_root, projects, id, project_id)?;
    let target = resolve_scoped_target_for(&plugin_dir, project_root.as_deref(), &manifest, requested_path)?;
    if !target.is_file() {
        return Err(format!("文件不存在: {}", display_path_string(&target)));
    }
    let meta = fs::metadata(&target).map_err(|e| format!("读取文件元数据失败: {}", e))?;
    if meta.len() > MAX_DATA_FILE_BYTES {
        return Err(format!("文件超过大小限制 ({} MB)", MAX_DATA_FILE_BYTES / 1024 / 1024));
    }
    let content = fs::read_to_string(&target)
        .map_err(|e| format!("读取文件失败: {}", e))?;
    Ok(UiPluginDataRead {
        path: display_path_string(&target),
        content,
        mtime_ms: metadata_mtime_ms(&meta),
    })
}

pub fn read_ui_plugin_data_at(
    root: &Path,
    id: &str,
    requested_path: &str,
) -> Result<UiPluginDataRead, String> {
    read_ui_plugin_data_for_at(root, &[], id, None, requested_path)
}

pub fn read_ui_plugin_data_for(
    id: &str,
    project_id: Option<&str>,
    requested_path: &str,
) -> Result<UiPluginDataRead, String> {
    let global_root = ui_plugins_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    read_ui_plugin_data_for_at(&global_root, &projects, id, project_id, requested_path)
}

pub fn read_ui_plugin_data(id: &str, requested_path: &str) -> Result<UiPluginDataRead, String> {
    read_ui_plugin_data_for(id, None, requested_path)
}

/// 原子写入插件作用域内的文本数据文件；可选 `expected_mtime_ms` 防止与终端 AI 并发覆盖。
pub fn write_ui_plugin_data_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    requested_path: &str,
    content: &str,
    expected_mtime_ms: Option<u64>,
) -> Result<UiPluginDataWrite, String> {
    if content.len() as u64 > MAX_DATA_FILE_BYTES {
        return Err(format!("写入内容超过大小限制 ({} MB)", MAX_DATA_FILE_BYTES / 1024 / 1024));
    }
    let (plugin_dir, project_root, manifest) =
        load_valid_manifest_for_at(global_root, projects, id, project_id)?;
    let target = resolve_scoped_target_for(&plugin_dir, project_root.as_deref(), &manifest, requested_path)?;
    if let Some(expected) = expected_mtime_ms {
        if target.is_file() {
            let meta = fs::metadata(&target).map_err(|e| format!("读取文件元数据失败: {}", e))?;
            let actual = metadata_mtime_ms(&meta);
            if actual != expected {
                return Err(format!(
                    "CONFLICT: 文件 '{}' 已被外部修改（期望 mtime={}，实际 mtime={}），请先重新加载",
                    display_path_string(&target),
                    expected,
                    actual
                ));
            }
        }
    }
    atomic_write_text(&target, content)?;
    let meta = fs::metadata(&target).map_err(|e| format!("读取写入后元数据失败: {}", e))?;
    Ok(UiPluginDataWrite {
        path: display_path_string(&target),
        mtime_ms: metadata_mtime_ms(&meta),
    })
}

pub fn write_ui_plugin_data_at(
    root: &Path,
    id: &str,
    requested_path: &str,
    content: &str,
    expected_mtime_ms: Option<u64>,
) -> Result<UiPluginDataWrite, String> {
    write_ui_plugin_data_for_at(root, &[], id, None, requested_path, content, expected_mtime_ms)
}

pub fn write_ui_plugin_data_for(
    id: &str,
    project_id: Option<&str>,
    requested_path: &str,
    content: &str,
    expected_mtime_ms: Option<u64>,
) -> Result<UiPluginDataWrite, String> {
    let global_root = ui_plugins_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    write_ui_plugin_data_for_at(
        &global_root,
        &projects,
        id,
        project_id,
        requested_path,
        content,
        expected_mtime_ms,
    )
}

pub fn write_ui_plugin_data(
    id: &str,
    requested_path: &str,
    content: &str,
    expected_mtime_ms: Option<u64>,
) -> Result<UiPluginDataWrite, String> {
    write_ui_plugin_data_for(id, None, requested_path, content, expected_mtime_ms)
}

/// 列出插件作用域内某个目录下的直接子项（省略 path 时默认插件自身目录）。
pub fn list_ui_plugin_dir_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    requested_path: Option<&str>,
) -> Result<Vec<UiPluginDirEntry>, String> {
    let (plugin_dir, project_root, manifest) =
        load_valid_manifest_for_at(global_root, projects, id, project_id)?;
    let target = match requested_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => resolve_scoped_target_for(&plugin_dir, project_root.as_deref(), &manifest, p)?,
        None => canonicalize_preserving_tail(&plugin_dir)?,
    };
    if !target.is_dir() {
        return Err(format!("目录不存在: {}", display_path_string(&target)));
    }
    let mut entries = Vec::new();
    let rd = fs::read_dir(&target).map_err(|e| format!("读取目录失败: {}", e))?;
    for item in rd.flatten() {
        let p = item.path();
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with(".loom_tmp_") {
            continue;
        }
        let Ok(meta) = item.metadata() else { continue };
        entries.push(UiPluginDirEntry {
            name,
            path: display_path_string(&p),
            is_dir: meta.is_dir(),
            size: meta.len(),
            mtime_ms: metadata_mtime_ms(&meta),
        });
    }
    entries.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(entries)
}

pub fn list_ui_plugin_dir_at(
    root: &Path,
    id: &str,
    requested_path: Option<&str>,
) -> Result<Vec<UiPluginDirEntry>, String> {
    list_ui_plugin_dir_for_at(root, &[], id, None, requested_path)
}

pub fn list_ui_plugin_dir_for(
    id: &str,
    project_id: Option<&str>,
    requested_path: Option<&str>,
) -> Result<Vec<UiPluginDirEntry>, String> {
    let global_root = ui_plugins_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    list_ui_plugin_dir_for_at(&global_root, &projects, id, project_id, requested_path)
}

pub fn list_ui_plugin_dir(id: &str, requested_path: Option<&str>) -> Result<Vec<UiPluginDirEntry>, String> {
    list_ui_plugin_dir_for(id, None, requested_path)
}

/// 根据文件扩展名推断静态资源的 MIME Content-Type。
pub fn guess_mime_type(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "jsonl" | "ndjson" => "application/x-ndjson; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "md" | "txt" | "csv" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// RFC 4648 标准 Base64 编码（无换行，用于 HTTP 二进制响应/请求体）。
pub fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0];
        let b1 = if chunk.len() > 1 { chunk[1] } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] } else { 0 };
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// RFC 4648 标准 Base64 解码（忽略空白字符）。
pub fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    fn val(b: u8) -> Option<u8> {
        match b {
            b'A'..=b'Z' => Some(b - b'A'),
            b'a'..=b'z' => Some(b - b'a' + 26),
            b'0'..=b'9' => Some(b - b'0' + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    if !clean.len().is_multiple_of(4) {
        return Err("Base64 长度无效".to_string());
    }
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for chunk in clean.chunks(4) {
        let a = val(chunk[0]).ok_or_else(|| "Base64 包含非法字符".to_string())?;
        let b = val(chunk[1]).ok_or_else(|| "Base64 包含非法字符".to_string())?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2]).ok_or_else(|| "Base64 包含非法字符".to_string())?;
            out.push(((b & 0x0f) << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3]).ok_or_else(|| "Base64 包含非法字符".to_string())?;
                out.push(((c & 0x03) << 6) | d);
            }
        }
    }
    Ok(out)
}

fn read_kv_map(state_dir: &Path) -> Result<serde_json::Map<String, serde_json::Value>, String> {
    let file = state_dir.join(UI_PLUGIN_KV_FILE);
    if !file.is_file() {
        return Ok(serde_json::Map::new());
    }
    let meta = fs::metadata(&file).map_err(|e| format!("读取 KV 文件元数据失败: {}", e))?;
    if meta.len() > MAX_KV_FILE_BYTES {
        return Err("KV 存储超过大小限制".to_string());
    }
    let raw = fs::read_to_string(&file).map_err(|e| format!("读取 KV 文件失败: {}", e))?;
    let val: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("解析 KV 文件失败: {}", e))?;
    Ok(val.as_object().cloned().unwrap_or_default())
}

fn write_kv_map(
    state_dir: &Path,
    map: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), String> {
    let json = serde_json::to_string_pretty(&serde_json::Value::Object(map.clone()))
        .map_err(|e| format!("序列化 KV 数据失败: {}", e))?;
    if json.len() as u64 > MAX_KV_FILE_BYTES {
        return Err(format!(
            "KV 存储超过大小限制 ({} MB)",
            MAX_KV_FILE_BYTES / 1024 / 1024
        ));
    }
    atomic_write_text(&state_dir.join(UI_PLUGIN_KV_FILE), &json)
}

pub fn kv_get_for_at(
    global_root: &Path,
    state_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    key: &str,
) -> Result<Option<serde_json::Value>, String> {
    require_ui_plugin_permission_for_at(global_root, projects, id, project_id, "kv")?;
    let k = key.trim();
    if k.is_empty() {
        return Err("KV key 不能为空".to_string());
    }
    let state_dir = ui_plugin_state_dir_for_at(state_root, id, project_id)?;
    let map = read_kv_map(&state_dir)?;
    Ok(map.get(k).cloned())
}

pub fn kv_set_for_at(
    global_root: &Path,
    state_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    key: &str,
    value: serde_json::Value,
) -> Result<(), String> {
    require_ui_plugin_permission_for_at(global_root, projects, id, project_id, "kv")?;
    let k = key.trim();
    if k.is_empty() {
        return Err("KV key 不能为空".to_string());
    }
    let state_dir = ui_plugin_state_dir_for_at(state_root, id, project_id)?;
    let mut map = read_kv_map(&state_dir)?;
    map.insert(k.to_string(), value);
    write_kv_map(&state_dir, &map)
}

pub fn kv_delete_for_at(
    global_root: &Path,
    state_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    key: &str,
) -> Result<bool, String> {
    require_ui_plugin_permission_for_at(global_root, projects, id, project_id, "kv")?;
    let k = key.trim();
    if k.is_empty() {
        return Err("KV key 不能为空".to_string());
    }
    let state_dir = ui_plugin_state_dir_for_at(state_root, id, project_id)?;
    let mut map = read_kv_map(&state_dir)?;
    let removed = map.remove(k).is_some();
    if removed {
        write_kv_map(&state_dir, &map)?;
    }
    Ok(removed)
}

pub fn kv_keys_for_at(
    global_root: &Path,
    state_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
) -> Result<Vec<String>, String> {
    require_ui_plugin_permission_for_at(global_root, projects, id, project_id, "kv")?;
    let state_dir = ui_plugin_state_dir_for_at(state_root, id, project_id)?;
    let map = read_kv_map(&state_dir)?;
    let mut keys: Vec<String> = map.keys().cloned().collect();
    keys.sort();
    Ok(keys)
}

pub fn kv_get_at(
    plugins_root: &Path,
    state_root: &Path,
    id: &str,
    key: &str,
) -> Result<Option<serde_json::Value>, String> {
    kv_get_for_at(plugins_root, state_root, &[], id, None, key)
}

pub fn kv_set_at(
    plugins_root: &Path,
    state_root: &Path,
    id: &str,
    key: &str,
    value: serde_json::Value,
) -> Result<(), String> {
    kv_set_for_at(plugins_root, state_root, &[], id, None, key, value)
}

pub fn kv_delete_at(
    plugins_root: &Path,
    state_root: &Path,
    id: &str,
    key: &str,
) -> Result<bool, String> {
    kv_delete_for_at(plugins_root, state_root, &[], id, None, key)
}

pub fn kv_keys_at(
    plugins_root: &Path,
    state_root: &Path,
    id: &str,
) -> Result<Vec<String>, String> {
    kv_keys_for_at(plugins_root, state_root, &[], id, None)
}

pub fn kv_get_for(
    id: &str,
    project_id: Option<&str>,
    key: &str,
) -> Result<Option<serde_json::Value>, String> {
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    kv_get_for_at(&ui_plugins_root_dir()?, &ui_plugin_state_root_dir()?, &projects, id, project_id, key)
}

pub fn kv_set_for(
    id: &str,
    project_id: Option<&str>,
    key: &str,
    value: serde_json::Value,
) -> Result<(), String> {
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    kv_set_for_at(&ui_plugins_root_dir()?, &ui_plugin_state_root_dir()?, &projects, id, project_id, key, value)
}

pub fn kv_delete_for(
    id: &str,
    project_id: Option<&str>,
    key: &str,
) -> Result<bool, String> {
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    kv_delete_for_at(&ui_plugins_root_dir()?, &ui_plugin_state_root_dir()?, &projects, id, project_id, key)
}

pub fn kv_keys_for(id: &str, project_id: Option<&str>) -> Result<Vec<String>, String> {
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    kv_keys_for_at(&ui_plugins_root_dir()?, &ui_plugin_state_root_dir()?, &projects, id, project_id)
}

pub fn kv_get(id: &str, key: &str) -> Result<Option<serde_json::Value>, String> {
    kv_get_for(id, None, key)
}

pub fn kv_set(id: &str, key: &str, value: serde_json::Value) -> Result<(), String> {
    kv_set_for(id, None, key, value)
}

pub fn kv_delete(id: &str, key: &str) -> Result<bool, String> {
    kv_delete_for(id, None, key)
}

pub fn kv_keys(id: &str) -> Result<Vec<String>, String> {
    kv_keys_for(id, None)
}

/// 按插件隔离并持久化在 `ui-plugin-state/<id>/cookies.json` 的 Cookie 条目。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredCookie {
    pub domain: String,
    pub path: String,
    pub name: String,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_ms: Option<u64>,
    #[serde(default)]
    pub secure: bool,
    #[serde(default)]
    pub http_only: bool,
    #[serde(default)]
    pub host_only: bool,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn default_cookie_path(url_path: &str) -> String {
    if !url_path.starts_with('/') {
        return "/".to_string();
    }
    match url_path.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(idx) => url_path[..idx].to_string(),
    }
}

fn cookie_domain_matches(host: &str, cookie: &StoredCookie) -> bool {
    let h = host.to_ascii_lowercase();
    let d = cookie.domain.trim_start_matches('.').to_ascii_lowercase();
    if cookie.host_only {
        h == d
    } else {
        h == d || h.ends_with(&format!(".{}", d))
    }
}

fn cookie_path_matches(req_path: &str, cookie_path: &str) -> bool {
    if cookie_path == "/" {
        return true;
    }
    if req_path == cookie_path {
        return true;
    }
    if let Some(rest) = req_path.strip_prefix(cookie_path) {
        return cookie_path.ends_with('/') || rest.starts_with('/');
    }
    false
}

/// 解析 HTTP 日期（简化支持 RFC 7231 IMF-fixdate / 常见 GMT 日期）为 Unix ms。
fn parse_http_date_ms(raw: &str) -> Option<u64> {
    let s = raw.trim();
    // 跳过可选星期前缀（如 "Wed, "）
    let body = s.split_once(',').map(|(_, r)| r.trim()).unwrap_or(s);
    let tokens: Vec<&str> = body
        .split(|c: char| c.is_ascii_whitespace() || c == '-')
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.len() < 4 {
        return None;
    }
    let day: i64 = tokens[0].parse().ok()?;
    let month: i64 = match tokens[1].to_ascii_lowercase().as_str() {
        "jan" => 1,
        "feb" => 2,
        "mar" => 3,
        "apr" => 4,
        "may" => 5,
        "jun" => 6,
        "jul" => 7,
        "aug" => 8,
        "sep" => 9,
        "oct" => 10,
        "nov" => 11,
        "dec" => 12,
        _ => return None,
    };
    let mut year: i64 = tokens[2].parse().ok()?;
    if year < 100 {
        year += if year >= 70 { 1900 } else { 2000 };
    }
    let hms: Vec<&str> = tokens[3].split(':').collect();
    if hms.len() != 3 {
        return None;
    }
    let hour: i64 = hms[0].parse().ok()?;
    let min: i64 = hms[1].parse().ok()?;
    let sec: i64 = hms[2].parse().ok()?;
    // Howard Hinnant civil-from-days inverse
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = month;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let total_secs = days * 86_400 + hour * 3_600 + min * 60 + sec;
    if total_secs < 0 {
        Some(0)
    } else {
        Some((total_secs as u64).saturating_mul(1000))
    }
}

pub fn load_cookie_jar_for_at(
    state_root: &Path,
    id: &str,
    project_id: Option<&str>,
) -> Result<Vec<StoredCookie>, String> {
    let state_dir = ui_plugin_state_dir_for_at(state_root, id, project_id)?;
    let file = state_dir.join(UI_PLUGIN_COOKIES_FILE);
    if !file.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&file).map_err(|e| format!("读取 cookies.json 失败: {}", e))?;
    let mut cookies: Vec<StoredCookie> =
        serde_json::from_str(&raw).unwrap_or_default();
    let now = now_unix_ms();
    cookies.retain(|c| c.expires_ms.map(|e| e > now).unwrap_or(true));
    Ok(cookies)
}

pub fn load_cookie_jar_at(state_root: &Path, id: &str) -> Result<Vec<StoredCookie>, String> {
    load_cookie_jar_for_at(state_root, id, None)
}

pub fn save_cookie_jar_for_at(
    state_root: &Path,
    id: &str,
    project_id: Option<&str>,
    cookies: &[StoredCookie],
) -> Result<(), String> {
    let state_dir = ui_plugin_state_dir_for_at(state_root, id, project_id)?;
    let now = now_unix_ms();
    let mut kept: Vec<&StoredCookie> = cookies
        .iter()
        .filter(|c| c.expires_ms.map(|e| e > now).unwrap_or(true))
        .collect();
    if kept.len() > MAX_COOKIES_PER_PLUGIN {
        let drop_n = kept.len() - MAX_COOKIES_PER_PLUGIN;
        kept.drain(0..drop_n);
    }
    let json = serde_json::to_string_pretty(&kept)
        .map_err(|e| format!("序列化 cookies.json 失败: {}", e))?;
    atomic_write_text(&state_dir.join(UI_PLUGIN_COOKIES_FILE), &json)
}

pub fn save_cookie_jar_at(
    state_root: &Path,
    id: &str,
    cookies: &[StoredCookie],
) -> Result<(), String> {
    save_cookie_jar_for_at(state_root, id, None, cookies)
}

/// 根据目标 URL 生成 Cookie 请求头值（仅匹配域名、路径、安全标志及未过期项）。
pub fn build_cookie_header_for_at(
    state_root: &Path,
    id: &str,
    project_id: Option<&str>,
    target_url: &str,
) -> Result<Option<String>, String> {
    let parsed = reqwest::Url::parse(target_url).map_err(|e| format!("无效 URL: {}", e))?;
    let Some(host) = parsed.host_str() else {
        return Ok(None);
    };
    let is_https = parsed.scheme().eq_ignore_ascii_case("https");
    let req_path = parsed.path();
    let cookies = load_cookie_jar_for_at(state_root, id, project_id)?;
    let mut pairs: Vec<String> = Vec::new();
    for c in cookies {
        if c.secure && !is_https {
            continue;
        }
        if !cookie_domain_matches(host, &c) {
            continue;
        }
        if !cookie_path_matches(req_path, &c.path) {
            continue;
        }
        pairs.push(format!("{}={}", c.name, c.value));
    }
    if pairs.is_empty() {
        Ok(None)
    } else {
        Ok(Some(pairs.join("; ")))
    }
}

pub fn build_cookie_header_at(
    state_root: &Path,
    id: &str,
    target_url: &str,
) -> Result<Option<String>, String> {
    build_cookie_header_for_at(state_root, id, None, target_url)
}

/// 解析响应中的多条 `Set-Cookie` 头并更新持久化 Cookie Jar。
pub fn ingest_set_cookie_headers_for_at(
    state_root: &Path,
    id: &str,
    project_id: Option<&str>,
    target_url: &str,
    set_cookie_values: &[String],
) -> Result<(), String> {
    if set_cookie_values.is_empty() {
        return Ok(());
    }
    let parsed = reqwest::Url::parse(target_url).map_err(|e| format!("无效 URL: {}", e))?;
    let Some(host) = parsed.host_str() else {
        return Ok(());
    };
    let host_lower = host.to_ascii_lowercase();
    let mut cookies = load_cookie_jar_for_at(state_root, id, project_id)?;
    let now = now_unix_ms();

    for raw in set_cookie_values {
        let mut parts = raw.split(';');
        let Some(first) = parts.next() else { continue };
        let Some((name_raw, value_raw)) = first.split_once('=') else { continue };
        let name = name_raw.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let value = value_raw.trim().to_string();
        let mut domain = host_lower.clone();
        let mut host_only = true;
        let mut path = default_cookie_path(parsed.path());
        let mut expires_ms: Option<u64> = None;
        let mut max_age_override: Option<i64> = None;
        let mut secure = false;
        let mut http_only = false;

        for attr in parts {
            let trimmed = attr.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some((k, v)) = trimmed.split_once('=') {
                let kl = k.trim().to_ascii_lowercase();
                let vv = v.trim();
                match kl.as_str() {
                    "domain" => {
                        let d = vv.trim_start_matches('.').to_ascii_lowercase();
                        if !d.is_empty()
                            && (host_lower == d || host_lower.ends_with(&format!(".{}", d)))
                        {
                            domain = d;
                            host_only = false;
                        }
                    }
                    "path" => {
                        if vv.starts_with('/') {
                            path = vv.to_string();
                        }
                    }
                    "max-age" => {
                        if let Ok(secs) = vv.parse::<i64>() {
                            max_age_override = Some(secs);
                        }
                    }
                    "expires" => {
                        expires_ms = parse_http_date_ms(vv);
                    }
                    _ => {}
                }
            } else {
                match trimmed.to_ascii_lowercase().as_str() {
                    "secure" => secure = true,
                    "httponly" => http_only = true,
                    _ => {}
                }
            }
        }

        if let Some(secs) = max_age_override {
            expires_ms = if secs <= 0 {
                Some(0)
            } else {
                Some(now.saturating_add((secs as u64).saturating_mul(1000)))
            };
        }

        // 先移除同 (name, domain, path) 旧条目
        cookies.retain(|c| !(c.name == name && c.domain == domain && c.path == path));

        if expires_ms.map(|e| e <= now).unwrap_or(false) {
            continue;
        }
        cookies.push(StoredCookie {
            domain,
            path,
            name,
            value,
            expires_ms,
            secure,
            http_only,
            host_only,
        });
    }

    save_cookie_jar_for_at(state_root, id, project_id, &cookies)
}

pub fn ingest_set_cookie_headers_at(
    state_root: &Path,
    id: &str,
    target_url: &str,
    set_cookie_values: &[String],
) -> Result<(), String> {
    ingest_set_cookie_headers_for_at(state_root, id, None, target_url, set_cookie_values)
}

/// 清理指定插件（或指定域名）的持久化 Cookie。
pub fn clear_cookies_for_at(
    global_root: &Path,
    state_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    domain: Option<&str>,
) -> Result<usize, String> {
    require_ui_plugin_permission_for_at(global_root, projects, id, project_id, "net")?;
    let mut cookies = load_cookie_jar_for_at(state_root, id, project_id)?;
    let before = cookies.len();
    match domain.map(str::trim).filter(|s| !s.is_empty()) {
        Some(filter) => {
            let f = filter.trim_start_matches('.').to_ascii_lowercase();
            cookies.retain(|c| {
                let d = c.domain.trim_start_matches('.').to_ascii_lowercase();
                !(d == f || d.ends_with(&format!(".{}", f)))
            });
        }
        None => cookies.clear(),
    }
    let removed = before - cookies.len();
    save_cookie_jar_for_at(state_root, id, project_id, &cookies)?;
    Ok(removed)
}

pub fn clear_cookies_at(
    plugins_root: &Path,
    state_root: &Path,
    id: &str,
    domain: Option<&str>,
) -> Result<usize, String> {
    clear_cookies_for_at(plugins_root, state_root, &[], id, None, domain)
}

pub fn clear_cookies_for(
    id: &str,
    project_id: Option<&str>,
    domain: Option<&str>,
) -> Result<usize, String> {
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    clear_cookies_for_at(
        &ui_plugins_root_dir()?,
        &ui_plugin_state_root_dir()?,
        &projects,
        id,
        project_id,
        domain,
    )
}

pub fn clear_cookies(id: &str, domain: Option<&str>) -> Result<usize, String> {
    clear_cookies_for(id, None, domain)
}

pub fn build_cookie_header_for(
    id: &str,
    project_id: Option<&str>,
    target_url: &str,
) -> Result<Option<String>, String> {
    build_cookie_header_for_at(&ui_plugin_state_root_dir()?, id, project_id, target_url)
}

pub fn build_cookie_header(id: &str, target_url: &str) -> Result<Option<String>, String> {
    build_cookie_header_for(id, None, target_url)
}

pub fn ingest_set_cookie_headers_for(
    id: &str,
    project_id: Option<&str>,
    target_url: &str,
    set_cookie_values: &[String],
) -> Result<(), String> {
    ingest_set_cookie_headers_for_at(
        &ui_plugin_state_root_dir()?,
        id,
        project_id,
        target_url,
        set_cookie_values,
    )
}

pub fn ingest_set_cookie_headers(
    id: &str,
    target_url: &str,
    set_cookie_values: &[String],
) -> Result<(), String> {
    ingest_set_cookie_headers_for(id, None, target_url, set_cookie_values)
}

/// 生成注入插件入口 HTML 的轻量 `window.loom` 通信 SDK 脚本（支持作用域元数据）。
pub fn build_plugin_sdk_script_for(plugin_id: &str, project_id: Option<&str>) -> String {
    let id_json = serde_json::to_string(plugin_id).unwrap_or_else(|_| "\"\"".to_string());
    let norm_pid = project_id.map(str::trim).filter(|s| !s.is_empty());
    let scope_json = if norm_pid.is_some() { "\"project\"" } else { "\"global\"" };
    let pid_json = match norm_pid {
        Some(pid) => serde_json::to_string(pid).unwrap_or_else(|_| "null".to_string()),
        None => "null".to_string(),
    };
    format!(
        r#"<script data-loom-sdk="1">(function(){{
  if (window.loom && window.loom.__loomSdk) return;
  var pluginId = {id_json};
  var pluginScope = {scope_json};
  var pluginProjectId = {pid_json};
  var seq = 0;
  var pending = new Map();
  var dataListeners = new Set();
  var themeListeners = new Set();
  var chunkListeners = new Set();
  var downloadListeners = new Set();
  var procOutputListeners = new Set();
  var procExitListeners = new Set();
  function call(method, params, timeoutMs) {{
    return new Promise(function(resolve, reject) {{
      var id = "loom_" + (++seq);
      var wait = typeof timeoutMs === "number" && timeoutMs > 0 ? timeoutMs : 30000;
      var timer = setTimeout(function() {{
        if (pending.has(id)) {{
          pending.delete(id);
          reject(new Error("Loom bridge timeout: " + method));
        }}
      }}, wait);
      pending.set(id, {{ resolve: resolve, reject: reject, timer: timer }});
      window.parent.postMessage({{ __loomPlugin: 1, type: "request", id: id, pluginId: pluginId, method: method, params: params || {{}} }}, "*");
    }});
  }}
  function subscribe(set, fn) {{
    if (typeof fn !== "function") return function() {{}};
    set.add(fn);
    return function() {{ set.delete(fn); }};
  }}
  function emit(set, payload) {{
    set.forEach(function(fn) {{ try {{ fn(payload); }} catch (e) {{ console.error(e); }} }});
  }}
  window.addEventListener("message", function(ev) {{
    var msg = ev.data;
    if (!msg || msg.__loomHost !== 1) return;
    if (msg.type === "response" && pending.has(msg.id)) {{
      var entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || "Unknown error"));
      return;
    }}
    if (msg.type === "data-changed") {{ emit(dataListeners, msg.payload); return; }}
    if (msg.type === "theme-changed") {{ emit(themeListeners, msg.payload); return; }}
    if (msg.type === "http-chunk") {{ emit(chunkListeners, msg.payload); return; }}
    if (msg.type === "download-progress") {{ emit(downloadListeners, msg.payload); return; }}
    if (msg.type === "proc-output") {{ emit(procOutputListeners, msg.payload); return; }}
    if (msg.type === "proc-exit") {{ emit(procExitListeners, msg.payload); return; }}
  }});
  function notifyHostFocus() {{
    window.parent.postMessage({{ __loomPlugin: 1, type: "focus", pluginId: pluginId }}, "*");
  }}
  window.addEventListener("pointerdown", notifyHostFocus, true);
  window.addEventListener("focus", notifyHostFocus, true);
  window.addEventListener("keydown", function(e) {{
    if (e.altKey || !(e.ctrlKey || e.metaKey)) return;
    var active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)) return;
    var key = typeof e.key === "string" ? e.key.toLowerCase() : "";
    var shortcut = null;
    if (key === "tab") shortcut = "ctrl-tab";
    else if (key === "w") shortcut = e.shiftKey ? "ctrl-shift-w" : "ctrl-w";
    if (!shortcut) return;
    e.preventDefault();
    e.stopPropagation();
    window.parent.postMessage({{ __loomPlugin: 1, type: "shortcut", pluginId: pluginId, shortcut: shortcut }}, "*");
  }}, true);
  window.loom = {{
    __loomSdk: 1,
    pluginId: pluginId,
    scope: pluginScope,
    projectId: pluginProjectId,
    getContext: function() {{ return call("getContext"); }},
    getTheme: function() {{ return call("getTheme"); }},
    readFile: function(path) {{ return call("readFile", {{ path: path }}); }},
    writeFile: function(path, content, expectedMtimeMs) {{
      return call("writeFile", {{ path: path, content: String(content), expectedMtimeMs: typeof expectedMtimeMs === "number" ? expectedMtimeMs : null }});
    }},
    listDir: function(path) {{ return call("listDir", {{ path: path || null }}); }},
    openInEditor: function(path) {{ return call("openInEditor", {{ path: path }}); }},
    openUrl: function(url) {{ return call("openUrl", {{ url: String(url) }}); }},
    kvGet: function(key) {{ return call("kvGet", {{ key: String(key) }}); }},
    kvSet: function(key, value) {{ return call("kvSet", {{ key: String(key), value: value }}); }},
    kvDelete: function(key) {{ return call("kvDelete", {{ key: String(key) }}); }},
    kvKeys: function() {{ return call("kvKeys"); }},
    httpRequest: function(opts) {{
      var t = opts && typeof opts.timeoutMs === "number" ? opts.timeoutMs + 5000 : 65000;
      return call("httpRequest", opts || {{}}, t);
    }},
    httpStream: function(opts) {{ return call("httpStream", opts || {{}}, 30000); }},
    downloadToFile: function(opts) {{
      var t = opts && typeof opts.timeoutMs === "number" ? opts.timeoutMs + 5000 : 300000;
      return call("downloadToFile", opts || {{}}, t);
    }},
    abortRequest: function(requestId) {{ return call("abortRequest", {{ requestId: String(requestId) }}); }},
    clearCookies: function(domain) {{ return call("clearCookies", {{ domain: domain || null }}); }},
    exec: function(opts) {{
      var t = opts && typeof opts.timeoutMs === "number" ? opts.timeoutMs + 5000 : 65000;
      return call("exec", opts || {{}}, t);
    }},
    spawn: function(opts) {{ return call("spawn", opts || {{}}, 30000); }},
    killProcess: function(procId) {{ return call("killProcess", {{ procId: String(procId) }}); }},
    listProcesses: function() {{ return call("listProcesses"); }},
    onDataChange: function(fn) {{ return subscribe(dataListeners, fn); }},
    onThemeChange: function(fn) {{ return subscribe(themeListeners, fn); }},
    onResponseChunk: function(fn) {{ return subscribe(chunkListeners, fn); }},
    onDownloadProgress: function(fn) {{ return subscribe(downloadListeners, fn); }},
    onProcessOutput: function(fn) {{ return subscribe(procOutputListeners, fn); }},
    onProcessExit: function(fn) {{ return subscribe(procExitListeners, fn); }},
    applyThemeVars: function(vars) {{
      if (!vars || typeof vars !== "object") return;
      var root = document.documentElement;
      Object.keys(vars).forEach(function(k) {{
        if (k.indexOf("--") === 0) root.style.setProperty(k, vars[k]);
      }});
    }}
  }};
}})();</script>"#
    )
}

/// 兼容旧签名：生成全局插件 SDK bootstrap 脚本。
pub fn build_plugin_sdk_script(plugin_id: &str) -> String {
    build_plugin_sdk_script_for(plugin_id, None)
}

/// 将 SDK bootstrap 脚本注入入口 HTML（尽量紧跟 `<head>` 或文档起始位置）。
pub fn inject_sdk_into_html_for(html: &str, plugin_id: &str, project_id: Option<&str>) -> String {
    let script = build_plugin_sdk_script_for(plugin_id, project_id);
    let lower = html.to_ascii_lowercase();
    if let Some(head_pos) = lower.find("<head") {
        if let Some(rel_end) = lower[head_pos..].find('>') {
            let insert_at = head_pos + rel_end + 1;
            let mut out = String::with_capacity(html.len() + script.len() + 2);
            out.push_str(&html[..insert_at]);
            out.push_str(&script);
            out.push_str(&html[insert_at..]);
            return out;
        }
    }
    if let Some(html_pos) = lower.find("<html") {
        if let Some(rel_end) = lower[html_pos..].find('>') {
            let insert_at = html_pos + rel_end + 1;
            let mut out = String::with_capacity(html.len() + script.len() + 2);
            out.push_str(&html[..insert_at]);
            out.push_str(&script);
            out.push_str(&html[insert_at..]);
            return out;
        }
    }
    format!("{}{}", script, html)
}

pub fn inject_sdk_into_html(html: &str, plugin_id: &str) -> String {
    inject_sdk_into_html_for(html, plugin_id, None)
}

/// 读取插件静态资源（供 `loom-plugin://` 自定义协议调用），严格限制在插件自身目录内。
/// 若请求路径命中插件入口 HTML，会自动注入 `window.loom` SDK。
pub fn read_ui_plugin_asset_for_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
    id: &str,
    project_id: Option<&str>,
    rel_path: &str,
) -> Result<(Vec<u8>, String), String> {
    let norm_pid = normalize_optional_project_id(project_id)?;
    let (plugin_dir, _proj_root, manifest) =
        load_valid_manifest_for_at(global_root, projects, id, norm_pid.as_deref())?;
    let entry_rel = if manifest.entry.trim().is_empty() {
        DEFAULT_ENTRY_FILE.to_string()
    } else {
        manifest.entry.trim().to_string()
    };
    let clean_rel = validate_rel_path(if rel_path.trim().is_empty() {
        &entry_rel
    } else {
        rel_path
    })?;
    let plugin_dir_canon = canonicalize_preserving_tail(&plugin_dir)?;
    let candidate = canonicalize_preserving_tail(&plugin_dir.join(&clean_rel))?;
    if !is_path_within(&candidate, &plugin_dir_canon) {
        return Err(format!("禁止访问插件目录外的资源: {}", rel_path));
    }
    if !candidate.is_file() {
        return Err(format!("插件资源不存在: {}", rel_path));
    }
    let meta = fs::metadata(&candidate).map_err(|e| format!("读取资源元数据失败: {}", e))?;
    if meta.len() > MAX_ASSET_FILE_BYTES {
        return Err("插件资源超过大小限制".to_string());
    }
    let mime = guess_mime_type(&candidate).to_string();
    let is_entry = validate_rel_path(&entry_rel)
        .map(|e| path_key(&canonicalize_preserving_tail(&plugin_dir.join(e)).unwrap_or_default()) == path_key(&candidate))
        .unwrap_or(false);
    if is_entry && mime.starts_with("text/html") {
        let html = fs::read_to_string(&candidate)
            .map_err(|e| format!("读取入口 HTML 失败: {}", e))?;
        let injected = inject_sdk_into_html_for(&html, id, norm_pid.as_deref());
        return Ok((injected.into_bytes(), mime));
    }
    let bytes = fs::read(&candidate).map_err(|e| format!("读取插件资源失败: {}", e))?;
    Ok((bytes, mime))
}

pub fn read_ui_plugin_asset_at(
    root: &Path,
    id: &str,
    rel_path: &str,
) -> Result<(Vec<u8>, String), String> {
    read_ui_plugin_asset_for_at(root, &[], id, None, rel_path)
}

pub fn read_ui_plugin_asset_for(
    id: &str,
    project_id: Option<&str>,
    rel_path: &str,
) -> Result<(Vec<u8>, String), String> {
    let global_root = ui_plugins_root_dir()?;
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    read_ui_plugin_asset_for_at(&global_root, &projects, id, project_id, rel_path)
}

pub fn read_ui_plugin_asset(id: &str, rel_path: &str) -> Result<(Vec<u8>, String), String> {
    read_ui_plugin_asset_for(id, None, rel_path)
}

/// 收集全局与项目级插件声明的全部外部 `dataRoots`（返回 `(plugin_id, project_id, canonical_root)`）。
pub fn collect_plugin_data_roots_all_at(
    global_root: &Path,
    projects: &[crate::storage::Project],
) -> Vec<(String, Option<String>, PathBuf)> {
    let Ok(plugins) = list_ui_plugins_all_at(global_root, projects) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for p in plugins {
        if p.manifest_error.is_some() {
            continue;
        }
        let plugin_dir = PathBuf::from(&p.dir_path);
        let project_root = if p.scope == UiPluginScope::Project {
            p.project_id
                .as_deref()
                .and_then(|pid| projects.iter().find(|proj| proj.id == pid))
                .map(|proj| proj.root_path.as_path())
        } else {
            None
        };
        for raw in &p.data_roots {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let joined = expand_data_root_entry(trimmed, &plugin_dir, project_root);
            if let Ok(canon) = fs::canonicalize(&joined) {
                if canon.is_dir() {
                    out.push((p.id.clone(), p.project_id.clone(), canon));
                }
            }
        }
    }
    out
}

pub fn collect_plugin_data_roots_all() -> Vec<(String, Option<String>, PathBuf)> {
    let Ok(global_root) = ui_plugins_root_dir() else {
        return Vec::new();
    };
    let projects = crate::storage::get_projects().unwrap_or_default();
    collect_plugin_data_roots_all_at(&global_root, &projects)
}

/// 收集所有已注册项目的 `<project>/.loom/plugins` 目录（用于监听项目级插件变更）。
pub fn collect_project_plugin_dirs_at(projects: &[crate::storage::Project]) -> Vec<(String, PathBuf)> {
    let mut out = Vec::new();
    for proj in projects {
        if !proj.root_path.is_dir() {
            continue;
        }
        out.push((proj.id.clone(), project_plugins_root_for(&proj.root_path)));
    }
    out
}

pub fn collect_project_plugin_dirs() -> Vec<(String, PathBuf)> {
    let projects = crate::storage::get_projects().unwrap_or_default();
    collect_project_plugin_dirs_at(&projects)
}

/// 收集当前所有全局插件声明的外部 `dataRoots`（返回 `(plugin_id, canonical_root)` 列表）。
pub fn collect_plugin_data_roots_at(root: &Path) -> Vec<(String, PathBuf)> {
    collect_plugin_data_roots_all_at(root, &[])
        .into_iter()
        .map(|(id, _pid, dir)| (id, dir))
        .collect()
}

pub fn collect_plugin_data_roots() -> Vec<(String, PathBuf)> {
    collect_plugin_data_roots_all()
        .into_iter()
        .map(|(id, _pid, dir)| (id, dir))
        .collect()
}

fn pointer_skill_file(project_root: &Path) -> PathBuf {
    project_root
        .join(".agents")
        .join("skills")
        .join(PROJECT_POINTER_SKILL_NAME)
        .join("SKILL.md")
}

fn render_project_pointer_skill(
    loom_home: &Path,
    project_name: &str,
    plugins: &[&UiPluginView],
) -> String {
    let guide_path = display_path_string(
        &loom_home
            .join(".agents")
            .join("skills")
            .join("loom-ui-plugin")
            .join("SKILL.md"),
    )
    .replace('\\', "/");

    let mut body = format!(
        "---\nname: {skill_name}\n{marker}\ndescription: 当前项目可用的 Loom 插件索引（项目级 + 已绑定全局，自动生成只读指针）\n---\n\n# 当前项目可用的 Loom 插件（{project_name}）\n\n本文件由 Loom 自动维护，用于让当前项目内的 Agent 感知项目级插件（`.loom/plugins/<id>/`，随仓库同步、免绑定）以及已绑定到本项目的全局插件（`~/.loom/ui-plugins/<id>/`）。\n\n- 完整开发与 SDK 规范请阅读：`{guide_path}`\n- **请勿直接修改本文件**（若需完全手工接管，可在 frontmatter 中添加 `user-override: true`）。\n- 调整插件界面时，直接编辑下方对应插件目录中的入口文件（如 `index.html`），保存后 Loom 会自动热重载对应 Tab；共享数据文件写入请使用 `window.loom.writeFile(path, content, mtimeMs)` 开启乐观并发锁。\n\n## 可用插件列表\n",
        skill_name = PROJECT_POINTER_SKILL_NAME,
        marker = PROJECT_POINTER_MARKER,
        project_name = project_name,
        guide_path = guide_path,
    );

    for p in plugins {
        let status = if p.manifest_error.is_some() {
            "配置异常"
        } else if p.entry_exists {
            "已就绪"
        } else {
            "空白画布（待绘制入口文件）"
        };
        let scope_label = match p.scope {
            UiPluginScope::Project => "项目级（`.loom/plugins/`，免绑定）",
            UiPluginScope::Global => "全局（已绑定本项目）",
        };
        let dir_clean = p.dir_path.replace('\\', "/");
        let entry_clean = p.entry_path.replace('\\', "/");
        body.push_str(&format!("\n### {}（`{}`）\n", p.name, p.id));
        body.push_str(&format!("- 来源：{}\n", scope_label));
        body.push_str(&format!("- 状态：{}\n", status));
        if let Some(desc) = &p.description {
            body.push_str(&format!("- 说明：{}\n", desc));
        }
        body.push_str(&format!("- 插件目录：`{}`\n", dir_clean));
        body.push_str(&format!("- 入口文件：`{}`\n", entry_clean));
        if !p.permissions.is_empty() {
            body.push_str(&format!(
                "- 已声明权限（permissions）：{}\n",
                p.permissions
                    .iter()
                    .map(|perm| format!("`{}`", perm))
                    .collect::<Vec<_>>()
                    .join("、")
            ));
        }
        if !p.data_roots.is_empty() {
            body.push_str(&format!(
                "- 授权数据目录（dataRoots）：{}\n",
                p.data_roots
                    .iter()
                    .map(|r| format!("`{}`", r.replace('\\', "/")))
                    .collect::<Vec<_>>()
                    .join("、")
            ));
        }
    }

    body
}

fn ensure_git_local_exclude(project_root: &Path, add: bool) {
    let git_dir = project_root.join(".git");
    if !git_dir.is_dir() {
        return;
    }
    let info_dir = git_dir.join("info");
    let exclude_path = info_dir.join("exclude");
    if add {
        if fs::create_dir_all(&info_dir).is_err() {
            return;
        }
        let existing = fs::read_to_string(&exclude_path).unwrap_or_default();
        if existing
            .lines()
            .any(|line| line.trim() == PROJECT_POINTER_EXCLUDE_ENTRY)
        {
            return;
        }
        let mut next = existing;
        if !next.is_empty() && !next.ends_with('\n') {
            next.push('\n');
        }
        next.push_str(PROJECT_POINTER_EXCLUDE_ENTRY);
        next.push('\n');
        let _ = atomic_write_text(&exclude_path, &next);
    } else if exclude_path.is_file() {
        let Ok(existing) = fs::read_to_string(&exclude_path) else {
            return;
        };
        let filtered: Vec<&str> = existing
            .lines()
            .filter(|line| line.trim() != PROJECT_POINTER_EXCLUDE_ENTRY)
            .collect();
        if filtered.len() != existing.lines().count() {
            let mut next = filtered.join("\n");
            if !next.is_empty() {
                next.push('\n');
            }
            let _ = atomic_write_text(&exclude_path, &next);
        }
    }
}

fn has_user_override(content: &str) -> bool {
    let mut lines = content.lines();
    if lines.next().map(str::trim) != Some("---") {
        return false;
    }
    for line in lines {
        let trimmed = line.trim();
        if trimmed == "---" {
            break;
        }
        if trimmed.eq_ignore_ascii_case("user-override: true") {
            return true;
        }
    }
    false
}

/// 同步所有已注册项目的本地 Loom 插件指引指针（`<project>/.agents/skills/loom-ui-plugins/SKILL.md`）。
///
/// - 合并两路来源：① `<project>/.loom/plugins/<id>/` 项目级插件（免绑定）；② 全局插件中 `projectIds` 包含该项目的插件。
/// - 某项目有可用插件：幂等写入或更新指针文件，并在 `.git/info/exclude` 中添加本机忽略（不改 `.gitignore` 和 `AGENTS.md`）。
/// - 某项目无可用插件：若存在由 Loom 生成且未标记 `user-override: true` 的指针文件，则精准回收文件、空目录与对应 exclude 行。
pub fn sync_project_ui_plugin_pointers_at(
    loom_home: &Path,
    plugins_root: &Path,
    projects: &[crate::storage::Project],
) -> Result<usize, String> {
    let global_plugins = list_ui_plugins_at(plugins_root)?;
    let mut updated = 0usize;

    for proj in projects {
        let proj_root = Path::new(&proj.root_path);
        if !proj_root.is_dir() {
            continue;
        }
        let proj_plugins = list_project_ui_plugins_at(proj).unwrap_or_default();
        let mut combined: Vec<&UiPluginView> = Vec::new();
        for p in &proj_plugins {
            combined.push(p);
        }
        for p in &global_plugins {
            if p.project_ids.iter().any(|id| id == &proj.id) {
                combined.push(p);
            }
        }
        combined.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
                .then_with(|| match (a.scope, b.scope) {
                    (UiPluginScope::Project, UiPluginScope::Global) => std::cmp::Ordering::Less,
                    (UiPluginScope::Global, UiPluginScope::Project) => std::cmp::Ordering::Greater,
                    _ => std::cmp::Ordering::Equal,
                })
        });

        let skill_file = pointer_skill_file(proj_root);
        let existing_content = fs::read_to_string(&skill_file).ok();

        if let Some(ref text) = existing_content {
            if has_user_override(text) || !text.contains(PROJECT_POINTER_MARKER) {
                continue;
            }
        }

        if combined.is_empty() {
            if existing_content.is_some() {
                let _ = fs::remove_file(&skill_file);
                if let Some(dir) = skill_file.parent() {
                    let _ = fs::remove_dir(dir);
                }
                ensure_git_local_exclude(proj_root, false);
                updated += 1;
            }
            continue;
        }

        let desired = render_project_pointer_skill(loom_home, &proj.name, &combined);
        if existing_content.as_deref() != Some(desired.as_str()) {
            atomic_write_text(&skill_file, &desired)?;
            updated += 1;
        }
        ensure_git_local_exclude(proj_root, true);
    }

    Ok(updated)
}

/// 同步当前 Loom 环境下所有已注册项目的 UI 插件指引指针。
pub fn sync_project_ui_plugin_pointers() -> Result<usize, String> {
    let Some(loom_home) = cli_install::loom_home_dir() else {
        return Ok(0);
    };
    let plugins_root = loom_home.join(UI_PLUGINS_DIR_NAME);
    let projects = crate::storage::get_projects().map_err(|e| e.to_string())?;
    sync_project_ui_plugin_pointers_at(&loom_home, &plugins_root, &projects)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "loom_ui_plugins_test_{}_{}",
            tag,
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_validate_plugin_id() {
        assert!(validate_plugin_id("my-panel").is_ok());
        assert!(validate_plugin_id("board_01").is_ok());
        assert!(validate_plugin_id("").is_err());
        assert!(validate_plugin_id("../evil").is_err());
        assert!(validate_plugin_id("MyPlugin").is_err());
        assert!(validate_plugin_id("-leading").is_err());
        assert!(validate_plugin_id("a/b").is_err());
    }

    #[test]
    fn test_create_list_empty_and_delete() {
        let root = temp_root("lifecycle");
        let state_root = temp_root("lifecycle_state");
        let created = create_ui_plugin_at(
            &root,
            "demo-panel",
            "示例面板",
            Some("AI 绘制".to_string()),
            vec![],
            vec![],
            vec!["net".to_string(), "kv".to_string(), "net".to_string()],
        )
        .unwrap();
        assert_eq!(created.id, "demo-panel");
        assert!(!created.entry_exists);
        assert!(created.project_ids.is_empty());
        assert_eq!(created.permissions, vec!["net".to_string(), "kv".to_string()]);
        assert!(created.manifest_error.is_none());

        // 非法权限被拒绝
        assert!(create_ui_plugin_at(
            &root,
            "bad-perm",
            "坏权限",
            None,
            vec![],
            vec![],
            vec!["root".to_string()],
        )
        .is_err());

        let list = list_ui_plugins_at(&root).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "示例面板");

        // 重复创建被拒绝
        assert!(create_ui_plugin_at(&root, "demo-panel", "重复", None, vec![], vec![], vec![]).is_err());

        // 写入入口文件后 entry_exists 变为 true，且协议读取注入 SDK
        fs::write(root.join("demo-panel").join("index.html"), "<!doctype html><html><head><title>T</title></head><body>OK</body></html>").unwrap();
        let fetched = get_ui_plugin_at(&root, "demo-panel").unwrap();
        assert!(fetched.entry_exists);

        // 更新元数据（保留 version，修改名称、描述、entry、dataRoots、projectIds 与 permissions）
        let updated = update_ui_plugin_at(
            &root,
            "demo-panel",
            "已更新面板",
            Some("新描述".to_string()),
            Some("index.html".to_string()),
            vec!["/mock/data".to_string()],
            vec!["proj-a".to_string(), "proj-a".to_string(), "proj-b".to_string()],
            Some(vec!["openUrl".to_string(), "kv".to_string()]),
        )
        .unwrap();
        assert_eq!(updated.name, "已更新面板");
        assert_eq!(updated.description.as_deref(), Some("新描述"));
        assert_eq!(updated.version.as_deref(), Some("0.1.0"));
        assert_eq!(updated.data_roots, vec!["/mock/data".to_string()]);
        assert_eq!(updated.project_ids, vec!["proj-a".to_string(), "proj-b".to_string()]);
        assert_eq!(updated.permissions, vec!["openUrl".to_string(), "kv".to_string()]);
        assert!(update_ui_plugin_at(&root, "demo-panel", "坏路径", None, Some("../bad.html".to_string()), vec![], vec![], None).is_err());

        let (bytes, mime) = read_ui_plugin_asset_at(&root, "demo-panel", "index.html").unwrap();
        let html = String::from_utf8(bytes).unwrap();
        assert!(mime.starts_with("text/html"));
        assert!(html.contains("data-loom-sdk=\"1\""));
        assert!(html.contains("httpStream"));
        assert!(html.contains("downloadToFile"));
        assert!(html.contains("kvSet"));
        assert!(html.contains("spawn"));
        assert!(html.contains("OK"));

        // 模拟写入状态目录，验证删除插件时自动连带清理
        let p_state = ui_plugin_state_dir_at(&state_root, "demo-panel").unwrap();
        fs::create_dir_all(&p_state).unwrap();
        fs::write(p_state.join("kv.json"), "{}").unwrap();
        delete_ui_plugin_with_state_at(&root, &state_root, "demo-panel").unwrap();
        assert!(list_ui_plugins_at(&root).unwrap().is_empty());
        assert!(!p_state.exists());
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&state_root);
    }

    #[test]
    fn test_data_scope_and_optimistic_lock() {
        let root = temp_root("scope");
        let allowed_data = temp_root("allowed_data");
        let secret_dir = temp_root("secret");
        let secret_file = secret_dir.join("secret.txt");
        fs::write(&secret_file, "top-secret").unwrap();

        create_ui_plugin_at(
            &root,
            "tasks",
            "Tasks",
            None,
            vec![allowed_data.to_string_lossy().to_string()],
            vec![],
            vec![],
        )
        .unwrap();

        // 1. 允许读写插件自身目录相对路径
        let w1 = write_ui_plugin_data_at(&root, "tasks", "state.json", "{\"ok\":true}", None).unwrap();
        let r1 = read_ui_plugin_data_at(&root, "tasks", "state.json").unwrap();
        assert_eq!(r1.content, "{\"ok\":true}");
        assert_eq!(r1.mtime_ms, w1.mtime_ms);

        // 2. 允许读写 manifest.dataRoots 内的绝对路径
        let data_file = allowed_data.join("items.jsonl");
        let dw1 = write_ui_plugin_data_at(
            &root,
            "tasks",
            &data_file.to_string_lossy(),
            "{\"id\":\"t1\"}\n",
            None,
        )
        .unwrap();
        let dr1 = read_ui_plugin_data_at(&root, "tasks", &data_file.to_string_lossy()).unwrap();
        assert_eq!(dr1.content, "{\"id\":\"t1\"}\n");

        // 3. 乐观锁冲突检测
        let conflict = write_ui_plugin_data_at(
            &root,
            "tasks",
            &data_file.to_string_lossy(),
            "{\"id\":\"t2\"}\n",
            Some(dw1.mtime_ms.saturating_sub(1)),
        );
        assert!(conflict.is_err());
        assert!(conflict.unwrap_err().contains("CONFLICT:"));

        // 4. 未声明 fs:all 时越界读写严格拒绝
        assert!(read_ui_plugin_data_at(&root, "tasks", &secret_file.to_string_lossy()).is_err());
        assert!(write_ui_plugin_data_at(&root, "tasks", "../escape.txt", "boom", None).is_err());
        assert!(read_ui_plugin_asset_at(&root, "tasks", "../escape.txt").is_err());

        // 5. 声明 fs:all 后允许读写任意路径
        update_ui_plugin_at(
            &root,
            "tasks",
            "Tasks",
            None,
            None,
            vec![allowed_data.to_string_lossy().to_string()],
            vec![],
            Some(vec!["fs:all".to_string()]),
        )
        .unwrap();
        let sr = read_ui_plugin_data_at(&root, "tasks", &secret_file.to_string_lossy()).unwrap();
        assert_eq!(sr.content, "top-secret");

        // 6. 列目录正常工作
        let entries = list_ui_plugin_dir_at(&root, "tasks", Some(&allowed_data.to_string_lossy())).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "items.jsonl");

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&allowed_data);
        let _ = fs::remove_dir_all(&secret_dir);
    }

    #[test]
    fn test_kv_cookie_base64_and_open_url() {
        let root = temp_root("caps");
        let state_root = temp_root("caps_state");
        create_ui_plugin_at(&root, "reader", "Reader", None, vec![], vec![], vec![]).unwrap();

        // 未声明权限拒绝调用
        assert!(kv_get_at(&root, &state_root, "reader", "token").is_err());
        assert!(clear_cookies_at(&root, &state_root, "reader", None).is_err());

        // 声明 kv + net 后正常运作
        update_ui_plugin_at(
            &root,
            "reader",
            "Reader",
            None,
            None,
            vec![],
            vec![],
            Some(vec!["kv".to_string(), "net".to_string()]),
        )
        .unwrap();

        assert!(kv_get_at(&root, &state_root, "reader", "a").unwrap().is_none());
        kv_set_at(&root, &state_root, "reader", "a", serde_json::json!({"n": 42})).unwrap();
        assert_eq!(kv_keys_at(&root, &state_root, "reader").unwrap(), vec!["a".to_string()]);
        assert_eq!(
            kv_get_at(&root, &state_root, "reader", "a").unwrap(),
            Some(serde_json::json!({"n": 42}))
        );
        assert!(kv_delete_at(&root, &state_root, "reader", "a").unwrap());
        assert!(kv_keys_at(&root, &state_root, "reader").unwrap().is_empty());

        // Cookie Jar 解析、匹配与域名清理
        ingest_set_cookie_headers_at(
            &state_root,
            "reader",
            "https://example.org/login/submit",
            &[
                "sid=abc123; Domain=example.org; Path=/; HttpOnly; Secure; Max-Age=3600".to_string(),
                "local=v1; Path=/login".to_string(),
                "expired=gone; Max-Age=0".to_string(),
            ],
        )
        .unwrap();
        let h_match = build_cookie_header_at(&state_root, "reader", "https://sub.example.org/api")
            .unwrap()
            .unwrap();
        assert!(h_match.contains("sid=abc123"));
        assert!(!h_match.contains("local=v1"));
        assert!(!h_match.contains("expired=gone"));
        let h_http = build_cookie_header_at(&state_root, "reader", "http://sub.example.org/api").unwrap();
        assert!(h_http.is_none()); // Secure cookie 不发往 HTTP

        let removed = clear_cookies_at(&root, &state_root, "reader", Some("example.org")).unwrap();
        assert_eq!(removed, 2);
        assert!(build_cookie_header_at(&state_root, "reader", "https://example.org/login")
            .unwrap()
            .is_none());

        // Base64 往返
        for sample in [b"".as_slice(), b"f", b"fo", b"foo", b"hello\x00world\xff"] {
            let enc = base64_encode(sample);
            let dec = base64_decode(&enc).unwrap();
            assert_eq!(dec, sample);
        }

        // openUrl 校验
        assert!(validate_open_url("https://example.com/a?b=1").is_ok());
        assert!(validate_open_url("http://127.0.0.1:8080").is_ok());
        assert!(validate_open_url("javascript:alert(1)").is_err());
        assert!(validate_open_url("file:///etc/passwd").is_err());
        assert!(validate_open_url("").is_err());

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&state_root);
    }

    #[test]
    fn test_manifest_id_mismatch_reported() {
        let root = temp_root("mismatch");
        let dir = root.join("foo");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("manifest.json"), "{\"id\":\"bar\",\"name\":\"Bar\"}").unwrap();
        let list = list_ui_plugins_at(&root).unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].manifest_error.as_deref().unwrap_or("").contains("不一致"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn test_sync_project_ui_plugin_pointers_lifecycle() {
        let loom_home = temp_root("ptr_home");
        let plugins_root = loom_home.join(UI_PLUGINS_DIR_NAME);
        let proj_a_root = temp_root("ptr_proj_a");
        let proj_b_root = temp_root("ptr_proj_b");
        // 给 proj_a 模拟一个 .git 目录，验证 .git/info/exclude 自动维护
        fs::create_dir_all(proj_a_root.join(".git").join("info")).unwrap();

        let projects = vec![
            crate::storage::Project {
                id: "proj-a".to_string(),
                name: "项目 A".to_string(),
                root_path: proj_a_root.clone(),
                env_profiles: Default::default(),
                quick_commands: vec![],
            },
            crate::storage::Project {
                id: "proj-b".to_string(),
                name: "项目 B".to_string(),
                root_path: proj_b_root.clone(),
                env_profiles: Default::default(),
                quick_commands: vec![],
            },
        ];

        create_ui_plugin_at(
            &plugins_root,
            "demo-panel",
            "示例面板",
            Some("测试描述".to_string()),
            vec!["/mock/data".to_string()],
            vec!["proj-a".to_string()],
            vec![],
        )
        .unwrap();

        // 1) 绑定到 proj-a 后，自动生成指针与 .git/info/exclude，proj-b 无文件
        let n1 = sync_project_ui_plugin_pointers_at(&loom_home, &plugins_root, &projects).unwrap();
        assert_eq!(n1, 1);
        let ptr_a = pointer_skill_file(&proj_a_root);
        let ptr_b = pointer_skill_file(&proj_b_root);
        assert!(ptr_a.is_file());
        assert!(!ptr_b.exists());
        let text_a = fs::read_to_string(&ptr_a).unwrap();
        assert!(text_a.contains(PROJECT_POINTER_MARKER));
        assert!(text_a.contains("demo-panel"));
        assert!(text_a.contains("/mock/data"));
        let exclude = fs::read_to_string(proj_a_root.join(".git").join("info").join("exclude")).unwrap();
        assert!(exclude.contains(PROJECT_POINTER_EXCLUDE_ENTRY));

        // 2) 幂等执行不再重复写入
        let n2 = sync_project_ui_plugin_pointers_at(&loom_home, &plugins_root, &projects).unwrap();
        assert_eq!(n2, 0);

        // 3) 解绑 proj-a、绑定 proj-b 后，回收 proj-a 指针与 exclude，生成 proj-b 指针
        let upd = update_ui_plugin_at(
            &plugins_root,
            "demo-panel",
            "示例面板",
            Some("测试描述".to_string()),
            None,
            vec!["/mock/data".to_string()],
            vec!["proj-b".to_string()],
            None,
        )
        .unwrap();
        assert_eq!(upd.project_ids, vec!["proj-b".to_string()]);
        let n3 = sync_project_ui_plugin_pointers_at(&loom_home, &plugins_root, &projects).unwrap();
        assert_eq!(n3, 2);
        assert!(!ptr_a.exists());
        assert!(!ptr_a.parent().unwrap().exists());
        assert!(ptr_b.is_file());
        let exclude_after = fs::read_to_string(proj_a_root.join(".git").join("info").join("exclude")).unwrap();
        assert!(!exclude_after.contains(PROJECT_POINTER_EXCLUDE_ENTRY));

        // 4) user-override: true 保护不被回收或覆盖
        fs::write(&ptr_b, "---\nname: loom-ui-plugins\nuser-override: true\n---\ncustom").unwrap();
        delete_ui_plugin_at(&plugins_root, "demo-panel").unwrap();
        let n4 = sync_project_ui_plugin_pointers_at(&loom_home, &plugins_root, &projects).unwrap();
        assert_eq!(n4, 0);
        assert!(fs::read_to_string(&ptr_b).unwrap().contains("custom"));

        let _ = fs::remove_dir_all(&loom_home);
        let _ = fs::remove_dir_all(&proj_a_root);
        let _ = fs::remove_dir_all(&proj_b_root);
    }

    #[test]
    fn test_project_scoped_plugins_lifecycle_and_pointer_merge() {
        let loom_home = temp_root("proj_scope_home");
        let global_root = loom_home.join(UI_PLUGINS_DIR_NAME);
        let state_root = loom_home.join(UI_PLUGIN_STATE_DIR_NAME);
        let proj_root = temp_root("proj_scope_repo");
        fs::create_dir_all(proj_root.join(".git").join("info")).unwrap();
        let data_dir = proj_root.join("data");
        fs::create_dir_all(&data_dir).unwrap();

        let projects = vec![crate::storage::Project {
            id: "proj-sys".to_string(),
            name: "系统仓库".to_string(),
            root_path: proj_root.clone(),
            env_profiles: Default::default(),
            quick_commands: vec![],
        }];

        // 同名全局插件 + 同名项目级插件并存
        create_ui_plugin_at(
            &global_root,
            "tasks",
            "全局任务",
            Some("Global".to_string()),
            vec![],
            vec!["proj-sys".to_string()],
            vec!["kv".to_string()],
        )
        .unwrap();

        let created = create_ui_plugin_for_at(
            &global_root,
            &projects,
            "tasks",
            "项目任务",
            Some("Project".to_string()),
            vec!["${projectRoot}/data".to_string()],
            vec!["should-be-ignored".to_string()],
            vec!["kv".to_string()],
            Some("proj-sys"),
        )
        .unwrap();
        assert_eq!(created.scope, UiPluginScope::Project);
        assert_eq!(created.project_id.as_deref(), Some("proj-sys"));
        assert_eq!(created.project_name.as_deref(), Some("系统仓库"));
        assert!(created.project_ids.is_empty());
        assert!(created.dir_path.replace('\\', "/").ends_with(".loom/plugins/tasks"));

        // 全局与项目级同时被 list_ui_plugins_all_at 返回，不互相覆盖
        let all = list_ui_plugins_all_at(&global_root, &projects).unwrap();
        assert_eq!(all.len(), 2);

        // ${projectRoot}/data 占位符可正常读写
        let w = write_ui_plugin_data_for_at(
            &global_root,
            &projects,
            "tasks",
            Some("proj-sys"),
            "${projectRoot}/data/tasks.jsonl",
            "{\"id\":\"t1\"}\n",
            None,
        )
        .unwrap();
        let r = read_ui_plugin_data_for_at(
            &global_root,
            &projects,
            "tasks",
            Some("proj-sys"),
            "${projectRoot}/data/tasks.jsonl",
        )
        .unwrap();
        assert_eq!(r.content, "{\"id\":\"t1\"}\n");
        assert_eq!(r.mtime_ms, w.mtime_ms);

        // 入口 HTML 注入 scope = "project" 与 projectId
        fs::write(
            proj_root.join(".loom").join("plugins").join("tasks").join("index.html"),
            "<html><head></head><body>Proj</body></html>",
        )
        .unwrap();
        let (bytes, _mime) = read_ui_plugin_asset_for_at(
            &global_root,
            &projects,
            "tasks",
            Some("proj-sys"),
            "index.html",
        )
        .unwrap();
        let html = String::from_utf8(bytes).unwrap();
        assert!(html.contains("pluginScope = \"project\""));
        assert!(html.contains("pluginProjectId = \"proj-sys\""));

        // KV 状态隔离：全局与项目级同名插件互不覆盖
        kv_set_for_at(&global_root, &state_root, &projects, "tasks", None, "k", serde_json::json!("global")).unwrap();
        kv_set_for_at(&global_root, &state_root, &projects, "tasks", Some("proj-sys"), "k", serde_json::json!("project")).unwrap();
        assert_eq!(
            kv_get_for_at(&global_root, &state_root, &projects, "tasks", None, "k").unwrap(),
            Some(serde_json::json!("global"))
        );
        assert_eq!(
            kv_get_for_at(&global_root, &state_root, &projects, "tasks", Some("proj-sys"), "k").unwrap(),
            Some(serde_json::json!("project"))
        );

        // Skill 指针自动合并两路来源并标明来源
        let n = sync_project_ui_plugin_pointers_at(&loom_home, &global_root, &projects).unwrap();
        assert_eq!(n, 1);
        let ptr_text = fs::read_to_string(pointer_skill_file(&proj_root)).unwrap();
        assert!(ptr_text.contains("项目任务"));
        assert!(ptr_text.contains("项目级（`.loom/plugins/`，免绑定）"));
        assert!(ptr_text.contains("全局任务"));
        assert!(ptr_text.contains("全局（已绑定本项目）"));
        let exclude = fs::read_to_string(proj_root.join(".git").join("info").join("exclude")).unwrap();
        assert!(exclude.contains(PROJECT_POINTER_EXCLUDE_ENTRY));

        // 删除项目级插件只清理项目级状态目录，不影响全局同名插件
        let proj_state_dir = ui_plugin_state_dir_for_at(&state_root, "tasks", Some("proj-sys")).unwrap();
        assert!(proj_state_dir.is_dir());
        delete_ui_plugin_with_state_for_at(&global_root, &state_root, &projects, "tasks", Some("proj-sys")).unwrap();
        assert!(!proj_state_dir.exists());
        assert_eq!(
            kv_get_for_at(&global_root, &state_root, &projects, "tasks", None, "k").unwrap(),
            Some(serde_json::json!("global"))
        );

        let _ = fs::remove_dir_all(&loom_home);
        let _ = fs::remove_dir_all(&proj_root);
    }

    #[test]
    fn sdk_script_forwards_focus_and_host_shortcuts() {
        let script = build_plugin_sdk_script_for("demo", None);
        assert!(script.contains("window.addEventListener(\"pointerdown\", notifyHostFocus, true);"));
        assert!(script.contains("window.addEventListener(\"focus\", notifyHostFocus, true);"));
        assert!(script.contains("type: \"focus\""));
        assert!(script.contains("type: \"shortcut\""));
        assert!(script.contains("ctrl-w"));
        assert!(script.contains("ctrl-shift-w"));
        assert!(script.contains("ctrl-tab"));
        assert!(script.contains("isContentEditable"));
    }
}
