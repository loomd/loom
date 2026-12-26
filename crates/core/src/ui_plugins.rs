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
pub const UI_PLUGIN_MANIFEST_FILE: &str = "manifest.json";
pub const DEFAULT_ENTRY_FILE: &str = "index.html";
pub const PROJECT_POINTER_SKILL_NAME: &str = "loom-ui-plugins";
const PROJECT_POINTER_MARKER: &str = "generated-by: loom-ui-plugin-pointer";
const PROJECT_POINTER_EXCLUDE_ENTRY: &str = ".agents/skills/loom-ui-plugins/";
const MAX_PLUGIN_ID_LEN: usize = 64;
const MAX_DATA_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_ASSET_FILE_BYTES: u64 = 32 * 1024 * 1024;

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
    pub manifest_error: Option<String>,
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

/// 解析全局 UI 插件根目录：`<loom_home>/ui-plugins`。
pub fn ui_plugins_root_dir() -> Result<PathBuf, String> {
    let home = cli_install::loom_home_dir()
        .ok_or_else(|| "无法解析 Loom 全局目录（LOOM_HOME_DIR / HOME）".to_string())?;
    Ok(home.join(UI_PLUGINS_DIR_NAME))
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

/// 解析插件白名单根目录集合：`[plugin_dir] + manifest.data_roots`。
pub fn resolve_allowed_roots_for(plugin_dir: &Path, manifest: &UiPluginManifest) -> Vec<PathBuf> {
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
        let expanded = expand_home_prefix(trimmed);
        let joined = if expanded.is_absolute() {
            expanded
        } else {
            plugin_dir.join(expanded)
        };
        if let Ok(canon) = canonicalize_preserving_tail(&joined) {
            let key = path_key(&canon);
            if seen.insert(key) {
                roots.push(canon);
            }
        }
    }

    roots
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

fn load_manifest_view(plugin_dir: &Path, folder_id: &str) -> UiPluginView {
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
        manifest_error: Some(err),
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

    let entry_full = plugin_dir.join(&rel_entry);
    let entry_exists = entry_full.is_file();
    let data_roots = normalize_string_list(manifest.data_roots);
    let project_ids = normalize_string_list(manifest.project_ids);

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
        manifest_error: None,
    }
}

/// 列出指定插件根目录下的所有 UI 插件。
pub fn list_ui_plugins_at(root: &Path) -> Result<Vec<UiPluginView>, String> {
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
        items.push(load_manifest_view(&path, folder_name));
    }
    items.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.id.cmp(&b.id)));
    Ok(items)
}

pub fn list_ui_plugins() -> Result<Vec<UiPluginView>, String> {
    let root = ui_plugins_root_dir()?;
    let _ = fs::create_dir_all(&root);
    list_ui_plugins_at(&root)
}

/// 获取单个插件详情。
pub fn get_ui_plugin_at(root: &Path, id: &str) -> Result<UiPluginView, String> {
    validate_plugin_id(id)?;
    let plugin_dir = root.join(id);
    if !plugin_dir.is_dir() {
        return Err(format!("UI 插件 '{}' 不存在", id));
    }
    Ok(load_manifest_view(&plugin_dir, id))
}

pub fn get_ui_plugin(id: &str) -> Result<UiPluginView, String> {
    let root = ui_plugins_root_dir()?;
    get_ui_plugin_at(&root, id)
}

fn load_valid_manifest(root: &Path, id: &str) -> Result<(PathBuf, UiPluginManifest), String> {
    validate_plugin_id(id)?;
    let plugin_dir = root.join(id);
    if !plugin_dir.is_dir() {
        return Err(format!("UI 插件 '{}' 不存在", id));
    }
    let manifest_path = plugin_dir.join(UI_PLUGIN_MANIFEST_FILE);
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|e| format!("读取 manifest.json 失败: {}", e))?;
    let manifest: UiPluginManifest = serde_json::from_str(&raw)
        .map_err(|e| format!("解析 manifest.json 失败: {}", e))?;
    if manifest.id != id {
        return Err(format!(
            "manifest.json 中的 id ('{}') 与目录名 ('{}') 不一致",
            manifest.id, id
        ));
    }
    Ok((plugin_dir, manifest))
}

/// 创建一个新的空白 UI 插件（仅写入 `manifest.json`，不强制生成界面，等待 AI 绘制）。
pub fn create_ui_plugin_at(
    root: &Path,
    id: &str,
    name: &str,
    description: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
) -> Result<UiPluginView, String> {
    validate_plugin_id(id)?;
    let display_name = name.trim();
    if display_name.is_empty() {
        return Err("插件名称不能为空".to_string());
    }
    fs::create_dir_all(root).map_err(|e| format!("无法创建插件根目录: {}", e))?;
    let plugin_dir = root.join(id);
    if plugin_dir.exists() {
        return Err(format!("UI 插件 '{}' 已存在", id));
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
        project_ids: normalize_string_list(project_ids),
    };
    let json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("序列化 manifest.json 失败: {}", e))?;
    atomic_write_text(&plugin_dir.join(UI_PLUGIN_MANIFEST_FILE), &json)?;
    Ok(load_manifest_view(&plugin_dir, id))
}

pub fn create_ui_plugin(
    id: &str,
    name: &str,
    description: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
) -> Result<UiPluginView, String> {
    let root = ui_plugins_root_dir()?;
    create_ui_plugin_at(&root, id, name, description, data_roots, project_ids)
}

/// 更新指定 UI 插件的 `manifest.json` 元数据（保留原有 `icon` / `version` 字段；若原文件损坏也允许重写修复）。
pub fn update_ui_plugin_at(
    root: &Path,
    id: &str,
    name: &str,
    description: Option<String>,
    entry: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
) -> Result<UiPluginView, String> {
    validate_plugin_id(id)?;
    let display_name = name.trim();
    if display_name.is_empty() {
        return Err("插件名称不能为空".to_string());
    }
    let plugin_dir = root.join(id);
    if !plugin_dir.is_dir() {
        return Err(format!("UI 插件 '{}' 不存在", id));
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
        project_ids: normalize_string_list(project_ids),
    };
    let json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| format!("序列化 manifest.json 失败: {}", e))?;
    atomic_write_text(&plugin_dir.join(UI_PLUGIN_MANIFEST_FILE), &json)?;
    Ok(load_manifest_view(&plugin_dir, id))
}

pub fn update_ui_plugin(
    id: &str,
    name: &str,
    description: Option<String>,
    entry: Option<String>,
    data_roots: Vec<String>,
    project_ids: Vec<String>,
) -> Result<UiPluginView, String> {
    let root = ui_plugins_root_dir()?;
    update_ui_plugin_at(&root, id, name, description, entry, data_roots, project_ids)
}

/// 删除指定 UI 插件目录。
pub fn delete_ui_plugin_at(root: &Path, id: &str) -> Result<(), String> {
    validate_plugin_id(id)?;
    let plugin_dir = root.join(id);
    if !plugin_dir.is_dir() {
        return Err(format!("UI 插件 '{}' 不存在", id));
    }
    let root_canon = canonicalize_preserving_tail(root)?;
    let dir_canon = canonicalize_preserving_tail(&plugin_dir)?;
    if !is_path_within(&dir_canon, &root_canon) || path_key(&dir_canon) == path_key(&root_canon) {
        return Err("拒绝删除插件根目录之外的路径".to_string());
    }
    fs::remove_dir_all(&dir_canon).map_err(|e| format!("删除插件目录失败: {}", e))
}

pub fn delete_ui_plugin(id: &str) -> Result<(), String> {
    let root = ui_plugins_root_dir()?;
    delete_ui_plugin_at(&root, id)
}

fn resolve_scoped_target(
    plugin_dir: &Path,
    manifest: &UiPluginManifest,
    requested_path: &str,
) -> Result<PathBuf, String> {
    let trimmed = requested_path.trim();
    if trimmed.is_empty() {
        return Err("文件路径不能为空".to_string());
    }
    let expanded = expand_home_prefix(trimmed);
    let candidate = if expanded.is_absolute() {
        expanded
    } else {
        let rel = validate_rel_path(trimmed)?;
        plugin_dir.join(rel)
    };
    let resolved = canonicalize_preserving_tail(&candidate)?;
    let allowed_roots = resolve_allowed_roots_for(plugin_dir, manifest);
    if !allowed_roots.iter().any(|r| is_path_within(&resolved, r)) {
        return Err(format!(
            "权限拒绝：路径 '{}' 不在插件 '{}' 的白名单目录（插件自身目录或 manifest.dataRoots）内",
            requested_path, manifest.id
        ));
    }
    Ok(resolved)
}

/// 读取插件作用域内的文本数据文件。
pub fn read_ui_plugin_data_at(
    root: &Path,
    id: &str,
    requested_path: &str,
) -> Result<UiPluginDataRead, String> {
    let (plugin_dir, manifest) = load_valid_manifest(root, id)?;
    let target = resolve_scoped_target(&plugin_dir, &manifest, requested_path)?;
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

pub fn read_ui_plugin_data(id: &str, requested_path: &str) -> Result<UiPluginDataRead, String> {
    let root = ui_plugins_root_dir()?;
    read_ui_plugin_data_at(&root, id, requested_path)
}

/// 原子写入插件作用域内的文本数据文件；可选 `expected_mtime_ms` 防止与终端 AI 并发覆盖。
pub fn write_ui_plugin_data_at(
    root: &Path,
    id: &str,
    requested_path: &str,
    content: &str,
    expected_mtime_ms: Option<u64>,
) -> Result<UiPluginDataWrite, String> {
    if content.len() as u64 > MAX_DATA_FILE_BYTES {
        return Err(format!("写入内容超过大小限制 ({} MB)", MAX_DATA_FILE_BYTES / 1024 / 1024));
    }
    let (plugin_dir, manifest) = load_valid_manifest(root, id)?;
    let target = resolve_scoped_target(&plugin_dir, &manifest, requested_path)?;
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

pub fn write_ui_plugin_data(
    id: &str,
    requested_path: &str,
    content: &str,
    expected_mtime_ms: Option<u64>,
) -> Result<UiPluginDataWrite, String> {
    let root = ui_plugins_root_dir()?;
    write_ui_plugin_data_at(&root, id, requested_path, content, expected_mtime_ms)
}

/// 列出插件作用域内某个目录下的直接子项（省略 path 时默认插件自身目录）。
pub fn list_ui_plugin_dir_at(
    root: &Path,
    id: &str,
    requested_path: Option<&str>,
) -> Result<Vec<UiPluginDirEntry>, String> {
    let (plugin_dir, manifest) = load_valid_manifest(root, id)?;
    let target = match requested_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(p) => resolve_scoped_target(&plugin_dir, &manifest, p)?,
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

pub fn list_ui_plugin_dir(id: &str, requested_path: Option<&str>) -> Result<Vec<UiPluginDirEntry>, String> {
    let root = ui_plugins_root_dir()?;
    list_ui_plugin_dir_at(&root, id, requested_path)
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

/// 生成注入插件入口 HTML 的轻量 `window.loom` 通信 SDK 脚本。
pub fn build_plugin_sdk_script(plugin_id: &str) -> String {
    let id_json = serde_json::to_string(plugin_id).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        r#"<script data-loom-sdk="1">(function(){{
  if (window.loom && window.loom.__loomSdk) return;
  var pluginId = {id_json};
  var seq = 0;
  var pending = new Map();
  var dataListeners = new Set();
  var themeListeners = new Set();
  function call(method, params) {{
    return new Promise(function(resolve, reject) {{
      var id = "loom_" + (++seq);
      var timer = setTimeout(function() {{
        if (pending.has(id)) {{
          pending.delete(id);
          reject(new Error("Loom bridge timeout: " + method));
        }}
      }}, 30000);
      pending.set(id, {{ resolve: resolve, reject: reject, timer: timer }});
      window.parent.postMessage({{ __loomPlugin: 1, type: "request", id: id, pluginId: pluginId, method: method, params: params || {{}} }}, "*");
    }});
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
    if (msg.type === "data-changed") {{
      dataListeners.forEach(function(fn) {{ try {{ fn(msg.payload); }} catch (e) {{ console.error(e); }} }});
      return;
    }}
    if (msg.type === "theme-changed") {{
      themeListeners.forEach(function(fn) {{ try {{ fn(msg.payload); }} catch (e) {{ console.error(e); }} }});
    }}
  }});
  window.loom = {{
    __loomSdk: 1,
    pluginId: pluginId,
    getContext: function() {{ return call("getContext"); }},
    getTheme: function() {{ return call("getTheme"); }},
    readFile: function(path) {{ return call("readFile", {{ path: path }}); }},
    writeFile: function(path, content, expectedMtimeMs) {{
      return call("writeFile", {{ path: path, content: String(content), expectedMtimeMs: typeof expectedMtimeMs === "number" ? expectedMtimeMs : null }});
    }},
    listDir: function(path) {{ return call("listDir", {{ path: path || null }}); }},
    openInEditor: function(path) {{ return call("openInEditor", {{ path: path }}); }},
    onDataChange: function(fn) {{
      if (typeof fn !== "function") return function() {{}};
      dataListeners.add(fn);
      return function() {{ dataListeners.delete(fn); }};
    }},
    onThemeChange: function(fn) {{
      if (typeof fn !== "function") return function() {{}};
      themeListeners.add(fn);
      return function() {{ themeListeners.delete(fn); }};
    }},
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

/// 将 SDK bootstrap 脚本注入入口 HTML（尽量紧跟 `<head>` 或文档起始位置）。
pub fn inject_sdk_into_html(html: &str, plugin_id: &str) -> String {
    let script = build_plugin_sdk_script(plugin_id);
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

/// 读取插件静态资源（供 `loom-plugin://` 自定义协议调用），严格限制在插件自身目录内。
/// 若请求路径命中插件入口 HTML，会自动注入 `window.loom` SDK。
pub fn read_ui_plugin_asset_at(
    root: &Path,
    id: &str,
    rel_path: &str,
) -> Result<(Vec<u8>, String), String> {
    let (plugin_dir, manifest) = load_valid_manifest(root, id)?;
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
        let injected = inject_sdk_into_html(&html, id);
        return Ok((injected.into_bytes(), mime));
    }
    let bytes = fs::read(&candidate).map_err(|e| format!("读取插件资源失败: {}", e))?;
    Ok((bytes, mime))
}

pub fn read_ui_plugin_asset(id: &str, rel_path: &str) -> Result<(Vec<u8>, String), String> {
    let root = ui_plugins_root_dir()?;
    read_ui_plugin_asset_at(&root, id, rel_path)
}

/// 收集当前所有插件声明的外部 `dataRoots`（返回 `(plugin_id, canonical_root)` 列表），用于后端监听外部数据变更。
pub fn collect_plugin_data_roots_at(root: &Path) -> Vec<(String, PathBuf)> {
    let Ok(plugins) = list_ui_plugins_at(root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for p in plugins {
        if p.manifest_error.is_some() {
            continue;
        }
        let plugin_dir = root.join(&p.id);
        for raw in &p.data_roots {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let expanded = expand_home_prefix(trimmed);
            let joined = if expanded.is_absolute() {
                expanded
            } else {
                plugin_dir.join(expanded)
            };
            if let Ok(canon) = fs::canonicalize(&joined) {
                if canon.is_dir() {
                    out.push((p.id.clone(), canon));
                }
            }
        }
    }
    out
}

pub fn collect_plugin_data_roots() -> Vec<(String, PathBuf)> {
    let Ok(root) = ui_plugins_root_dir() else {
        return Vec::new();
    };
    collect_plugin_data_roots_at(&root)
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
        "---\nname: {skill_name}\n{marker}\ndescription: 当前项目已绑定的 Loom 全局 UI Tab 插件索引（自动生成，只读指针）\n---\n\n# 当前项目已绑定的 Loom UI Tab 插件（{project_name}）\n\n本文件由 Loom 自动维护，用于让当前项目内的 Agent 感知已绑定的全局 UI Tab 插件（插件真身存放在 Loom 全局目录，不会向本仓库复制代码）。\n\n- 完整开发与 SDK 规范请阅读：`{guide_path}`\n- **请勿直接修改本文件**（若需完全手工接管，可在 frontmatter 中添加 `user-override: true`）。\n- 调整插件界面时，直接编辑下方对应真身目录中的入口文件（如 `index.html`），保存后 Loom 会自动热重载对应 Tab；共享数据文件写入请使用 `window.loom.writeFile(path, content, mtimeMs)` 开启乐观并发锁。\n\n## 已绑定插件列表\n",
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
        let dir_clean = p.dir_path.replace('\\', "/");
        let entry_clean = p.entry_path.replace('\\', "/");
        body.push_str(&format!("\n### {}（`{}`）\n", p.name, p.id));
        body.push_str(&format!("- 状态：{}\n", status));
        if let Some(desc) = &p.description {
            body.push_str(&format!("- 说明：{}\n", desc));
        }
        body.push_str(&format!("- 插件目录：`{}`\n", dir_clean));
        body.push_str(&format!("- 入口文件：`{}`\n", entry_clean));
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

/// 同步所有已注册项目的本地 UI 插件指引指针（`<project>/.agents/skills/loom-ui-plugins/SKILL.md`）。
///
/// - 某项目有绑定插件：幂等写入或更新指针文件，并在 `.git/info/exclude` 中添加本机忽略（不改 `.gitignore` 和 `AGENTS.md`）。
/// - 某项目无绑定插件：若存在由 Loom 生成且未标记 `user-override: true` 的指针文件，则精准回收文件、空目录与对应 exclude 行。
pub fn sync_project_ui_plugin_pointers_at(
    loom_home: &Path,
    plugins_root: &Path,
    projects: &[crate::storage::Project],
) -> Result<usize, String> {
    let plugins = list_ui_plugins_at(plugins_root)?;
    let mut updated = 0usize;

    for proj in projects {
        let proj_root = Path::new(&proj.root_path);
        if !proj_root.is_dir() {
            continue;
        }
        let bound: Vec<&UiPluginView> = plugins
            .iter()
            .filter(|p| p.project_ids.iter().any(|id| id == &proj.id))
            .collect();

        let skill_file = pointer_skill_file(proj_root);
        let existing_content = fs::read_to_string(&skill_file).ok();

        if let Some(ref text) = existing_content {
            if has_user_override(text) || !text.contains(PROJECT_POINTER_MARKER) {
                continue;
            }
        }

        if bound.is_empty() {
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

        let desired = render_project_pointer_skill(loom_home, &proj.name, &bound);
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
        let created = create_ui_plugin_at(
            &root,
            "demo-panel",
            "示例面板",
            Some("AI 绘制".to_string()),
            vec![],
            vec![],
        )
        .unwrap();
        assert_eq!(created.id, "demo-panel");
        assert!(!created.entry_exists);
        assert!(created.project_ids.is_empty());
        assert!(created.manifest_error.is_none());

        let list = list_ui_plugins_at(&root).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "示例面板");

        // 重复创建被拒绝
        assert!(create_ui_plugin_at(&root, "demo-panel", "重复", None, vec![], vec![]).is_err());

        // 写入入口文件后 entry_exists 变为 true，且协议读取注入 SDK
        fs::write(root.join("demo-panel").join("index.html"), "<!doctype html><html><head><title>T</title></head><body>OK</body></html>").unwrap();
        let fetched = get_ui_plugin_at(&root, "demo-panel").unwrap();
        assert!(fetched.entry_exists);

        // 更新元数据（保留 version，修改名称、描述、entry、dataRoots 与 projectIds 去重）
        let updated = update_ui_plugin_at(
            &root,
            "demo-panel",
            "已更新面板",
            Some("新描述".to_string()),
            Some("index.html".to_string()),
            vec!["/mock/data".to_string()],
            vec!["proj-a".to_string(), "proj-a".to_string(), "proj-b".to_string()],
        )
        .unwrap();
        assert_eq!(updated.name, "已更新面板");
        assert_eq!(updated.description.as_deref(), Some("新描述"));
        assert_eq!(updated.version.as_deref(), Some("0.1.0"));
        assert_eq!(updated.data_roots, vec!["/mock/data".to_string()]);
        assert_eq!(updated.project_ids, vec!["proj-a".to_string(), "proj-b".to_string()]);
        assert!(update_ui_plugin_at(&root, "demo-panel", "坏路径", None, Some("../bad.html".to_string()), vec![], vec![]).is_err());

        let (bytes, mime) = read_ui_plugin_asset_at(&root, "demo-panel", "index.html").unwrap();
        let html = String::from_utf8(bytes).unwrap();
        assert!(mime.starts_with("text/html"));
        assert!(html.contains("data-loom-sdk=\"1\""));
        assert!(html.contains("window.loom"));
        assert!(html.contains("OK"));

        delete_ui_plugin_at(&root, "demo-panel").unwrap();
        assert!(list_ui_plugins_at(&root).unwrap().is_empty());
        let _ = fs::remove_dir_all(&root);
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

        // 4. 越界读写严格拒绝
        assert!(read_ui_plugin_data_at(&root, "tasks", &secret_file.to_string_lossy()).is_err());
        assert!(write_ui_plugin_data_at(&root, "tasks", "../escape.txt", "boom", None).is_err());
        assert!(read_ui_plugin_asset_at(&root, "tasks", "../escape.txt").is_err());

        // 5. 列目录正常工作
        let entries = list_ui_plugin_dir_at(&root, "tasks", Some(&allowed_data.to_string_lossy())).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "items.jsonl");

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&allowed_data);
        let _ = fs::remove_dir_all(&secret_dir);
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
}
