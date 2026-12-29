//! UI 插件外部 `dataRoots` 与项目级 `.loom/plugins/` 动态监听与事件推送（spec 112-global-ui-tab-plugins）。
//!
//! 监听：
//! 1. 各插件（全局 + 项目级）`manifest.json` 声明的外部数据目录，变化时推送 `ui-plugin-data-changed` 无感刷新。
//! 2. 各已注册项目的 `<project>/.loom/plugins/` 目录，变化时自动同步指针并推送 `ui-plugins-changed` 热重载。

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::Emitter;

pub const UI_PLUGINS_CHANGED_EVENT: &str = "ui-plugins-changed";
pub const UI_PLUGIN_DATA_CHANGED_EVENT: &str = "ui-plugin-data-changed";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginsChangedPayload {
    pub plugin_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub manifest_changed: bool,
    pub asset_changed: bool,
    pub data_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginDataChangedPayload {
    pub plugin_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub paths: Vec<String>,
}

type PluginRef = (String, Option<String>);

#[derive(Default)]
struct WatchMaps {
    data_dir_to_plugins: HashMap<PathBuf, BTreeSet<PluginRef>>,
    project_plugin_dirs: HashMap<PathBuf, String>,
    project_loom_dirs: HashMap<PathBuf, String>,
}

struct DataWatcherState {
    watcher: RecommendedWatcher,
    watched_dirs: HashMap<PathBuf, RecursiveMode>,
    maps: Arc<Mutex<WatchMaps>>,
}

static DATA_WATCHER: OnceLock<Mutex<Option<DataWatcherState>>> = OnceLock::new();

fn state_slot() -> &'static Mutex<Option<DataWatcherState>> {
    DATA_WATCHER.get_or_init(|| Mutex::new(None))
}

fn is_ignored_temp_file(path: &Path) -> bool {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    name.ends_with(".tmp") || name.starts_with(".loom_tmp_")
}

fn normalize_dir_key(path: &Path) -> String {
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

pub fn clean_display_path(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    let s = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
    s
}

fn is_within_dir(file: &Path, dir: &Path) -> bool {
    let f = normalize_dir_key(file);
    let d = normalize_dir_key(dir);
    if f == d {
        return true;
    }
    #[cfg(target_os = "windows")]
    let sep = '\\';
    #[cfg(not(target_os = "windows"))]
    let sep = '/';
    !d.is_empty() && f.starts_with(&format!("{}{}", d, sep))
}

fn strip_within_dir(file: &Path, dir: &Path) -> Option<PathBuf> {
    if let Ok(rel) = file.strip_prefix(dir) {
        return Some(rel.to_path_buf());
    }
    let f = normalize_dir_key(file);
    let d = normalize_dir_key(dir);
    if f == d {
        return Some(PathBuf::new());
    }
    #[cfg(target_os = "windows")]
    let sep = '\\';
    #[cfg(not(target_os = "windows"))]
    let sep = '/';
    let prefix = format!("{}{}", d, sep);
    if f.starts_with(&prefix) {
        let raw_file = clean_display_path(file);
        let raw_dir = clean_display_path(dir);
        let tail = raw_file.get(raw_dir.len()..)?;
        let trimmed = tail.trim_start_matches(['/', '\\']);
        return Some(PathBuf::from(trimmed));
    }
    None
}

#[derive(Default)]
struct ProjectPluginAgg {
    plugin_ids: BTreeSet<String>,
    manifest_changed: bool,
    asset_changed: bool,
    data_paths: BTreeSet<String>,
}

fn ensure_watcher_started(app_handle: tauri::AppHandle) -> Result<(), String> {
    let mut guard = state_slot().lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Ok(());
    }

    let maps: Arc<Mutex<WatchMaps>> = Arc::new(Mutex::new(WatchMaps::default()));
    let maps_ref = Arc::clone(&maps);
    let (tx, rx) = std::sync::mpsc::channel();
    let watcher = RecommendedWatcher::new(tx, notify::Config::default())
        .map_err(|e| format!("无法创建 UI 插件数据监听器: {}", e))?;

    std::thread::spawn(move || {
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(10);
        while let Ok(ev) = rx.recv() {
            // 按 project_id 分组收集 data_roots 变更
            let mut data_by_project: BTreeMap<Option<String>, (BTreeSet<String>, BTreeSet<String>)> =
                BTreeMap::new();
            // 按 project_id 分组收集项目级 .loom/plugins/ 变更
            let mut proj_changes: BTreeMap<String, ProjectPluginAgg> = BTreeMap::new();
            let mut loom_dir_created_plugins = false;

            let collect = |event: notify::Event,
                           data_out: &mut BTreeMap<Option<String>, (BTreeSet<String>, BTreeSet<String>)>,
                           proj_out: &mut BTreeMap<String, ProjectPluginAgg>,
                           loom_plugins_created: &mut bool| {
                let Ok(m) = maps_ref.lock() else {
                    return;
                };
                for p in &event.paths {
                    if is_ignored_temp_file(p) {
                        continue;
                    }
                    // 1) 检查项目 .loom 目录（当 plugins 尚不存在时监听其创建）
                    for (loom_dir, _project_id) in &m.project_loom_dirs {
                        if let Some(rel) = strip_within_dir(p, loom_dir) {
                            let first = rel.components().next();
                            if matches!(first, Some(Component::Normal(seg)) if seg.to_str() == Some("plugins")) {
                                *loom_plugins_created = true;
                            }
                        }
                    }
                    // 2) 检查项目 .loom/plugins 目录
                    for (plugins_dir, project_id) in &m.project_plugin_dirs {
                        let Some(rel) = strip_within_dir(p, plugins_dir) else {
                            continue;
                        };
                        let Some((plugin_id, kind)) = classify_plugin_event(&rel, p) else {
                            continue;
                        };
                        let agg = proj_out.entry(project_id.clone()).or_default();
                        if let Some(pid) = plugin_id {
                            agg.plugin_ids.insert(pid);
                        }
                        match kind {
                            PluginChangeKind::Manifest => agg.manifest_changed = true,
                            PluginChangeKind::Data => {
                                agg.data_paths.insert(clean_display_path(p));
                            }
                            PluginChangeKind::Asset => agg.asset_changed = true,
                        }
                    }
                    // 3) 检查外部 dataRoots
                    let p_str = clean_display_path(p);
                    for (dir, refs) in &m.data_dir_to_plugins {
                        if is_within_dir(p, dir) {
                            for (pid, proj_id) in refs {
                                let entry = data_out.entry(proj_id.clone()).or_default();
                                entry.0.insert(pid.clone());
                                entry.1.insert(p_str.clone());
                            }
                        }
                    }
                }
            };

            if let Ok(event) = ev {
                collect(event, &mut data_by_project, &mut proj_changes, &mut loom_dir_created_plugins);
            }
            if data_by_project.is_empty() && proj_changes.is_empty() && !loom_dir_created_plugins {
                continue;
            }
            std::thread::sleep(std::time::Duration::from_millis(180));
            while let Ok(extra) = rx.try_recv() {
                if let Ok(event) = extra {
                    collect(event, &mut data_by_project, &mut proj_changes, &mut loom_dir_created_plugins);
                }
            }
            if last_emit.elapsed() < std::time::Duration::from_millis(150) {
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            last_emit = std::time::Instant::now();

            let mut need_resync = loom_dir_created_plugins;
            for (project_id, agg) in proj_changes {
                if agg.manifest_changed {
                    need_resync = true;
                }
                if agg.manifest_changed || agg.asset_changed || !agg.data_paths.is_empty() {
                    let payload = UiPluginsChangedPayload {
                        plugin_ids: agg.plugin_ids.into_iter().collect(),
                        project_id: Some(project_id),
                        manifest_changed: agg.manifest_changed,
                        asset_changed: agg.asset_changed,
                        data_paths: agg.data_paths.into_iter().collect(),
                    };
                    let _ = app_handle.emit(UI_PLUGINS_CHANGED_EVENT, payload);
                }
            }

            if need_resync {
                let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
                sync_data_root_watches(app_handle.clone());
            }

            for (proj_id, (plugin_ids, paths)) in data_by_project {
                let payload = UiPluginDataChangedPayload {
                    plugin_ids: plugin_ids.into_iter().collect(),
                    project_id: proj_id,
                    paths: paths.into_iter().collect(),
                };
                let _ = app_handle.emit(UI_PLUGIN_DATA_CHANGED_EVENT, payload);
            }
        }
    });

    *guard = Some(DataWatcherState {
        watcher,
        watched_dirs: HashMap::new(),
        maps,
    });
    Ok(())
}

/// 同步全部 UI 插件的外部 `dataRoots` 与各已注册项目 `.loom/plugins/` 目录监听集合。
pub fn sync_data_root_watches(app_handle: tauri::AppHandle) {
    if let Err(e) = ensure_watcher_started(app_handle) {
        eprintln!("[UiPluginWatch] {}", e);
        return;
    }

    let data_pairs = loom_core::ui_plugins::collect_plugin_data_roots_all();
    let mut next_data_map: HashMap<PathBuf, BTreeSet<PluginRef>> = HashMap::new();
    for (plugin_id, project_id, dir) in data_pairs {
        next_data_map
            .entry(dir)
            .or_default()
            .insert((plugin_id, project_id));
    }

    let project_pairs = loom_core::ui_plugins::collect_project_plugin_dirs();
    let mut next_project_plugin_dirs: HashMap<PathBuf, String> = HashMap::new();
    let mut next_project_loom_dirs: HashMap<PathBuf, String> = HashMap::new();
    for (project_id, plugins_dir) in project_pairs {
        if plugins_dir.is_dir() {
            let canon = std::fs::canonicalize(&plugins_dir).unwrap_or(plugins_dir);
            next_project_plugin_dirs.insert(canon, project_id);
        } else if let Some(loom_dir) = plugins_dir.parent() {
            if loom_dir.is_dir() {
                let canon = std::fs::canonicalize(loom_dir).unwrap_or_else(|_| loom_dir.to_path_buf());
                next_project_loom_dirs.insert(canon, project_id);
            }
        }
    }

    let mut desired: HashMap<PathBuf, RecursiveMode> = HashMap::new();
    for dir in next_data_map.keys() {
        desired.insert(dir.clone(), RecursiveMode::Recursive);
    }
    for dir in next_project_plugin_dirs.keys() {
        desired.insert(dir.clone(), RecursiveMode::Recursive);
    }
    for dir in next_project_loom_dirs.keys() {
        desired.entry(dir.clone()).or_insert(RecursiveMode::NonRecursive);
    }

    let Ok(mut guard) = state_slot().lock() else {
        return;
    };
    let Some(state) = guard.as_mut() else {
        return;
    };

    let current_keys: HashSet<PathBuf> = state.watched_dirs.keys().cloned().collect();
    for dir in current_keys {
        let should_remove = match desired.get(&dir) {
            None => true,
            Some(mode) => state.watched_dirs.get(&dir) != Some(mode),
        };
        if should_remove {
            let _ = state.watcher.unwatch(&dir);
            state.watched_dirs.remove(&dir);
        }
    }

    for (dir, mode) in &desired {
        if state.watched_dirs.get(dir) == Some(mode) {
            continue;
        }
        if let Err(e) = state.watcher.watch(dir, *mode) {
            eprintln!("[UiPluginWatch] failed to watch {:?}: {}", dir, e);
        } else {
            state.watched_dirs.insert(dir.clone(), *mode);
        }
    }

    if let Ok(mut maps) = state.maps.lock() {
        maps.data_dir_to_plugins = next_data_map;
        maps.project_plugin_dirs = next_project_plugin_dirs;
        maps.project_loom_dirs = next_project_loom_dirs;
    };
}

/// 插件目录内单个文件变更的分类结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PluginChangeKind {
    Manifest,
    Data,
    Asset,
}

/// 判断插件自身目录内的变更文件是否为数据文件（避免因数据写入整页重载 iframe）。
pub fn is_plugin_data_file(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "jsonl" | "ndjson" | "json" | "csv" | "md" | "txt")
}

/// 判断插件自身目录内的变更文件是否为前端静态资源（触发 iframe 热重载）。
///
/// 使用白名单而非兜底判定，避免插件运行期生成的电子书、数据库、压缩包等产物
/// （如 `.epub`、`.pdf`、`.sqlite`）误触发整个 iframe 重载。
pub fn is_plugin_asset_file(path: &Path) -> bool {
    if path.is_dir() {
        return false;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(
        ext.as_str(),
        "html"
            | "htm"
            | "js"
            | "mjs"
            | "cjs"
            | "css"
            | "svg"
            | "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "ico"
            | "woff2"
            | "woff"
            | "ttf"
            | "otf"
            | "wasm"
    )
}

/// 根据相对于插件根目录的路径，对一次文件变更进行分类并提取所属 `plugin_id`。
/// 返回 `None` 表示忽略该变更，不触发热重载或数据刷新事件。
pub fn classify_plugin_event(
    rel: &Path,
    path: &Path,
) -> Option<(Option<String>, PluginChangeKind)> {
    if is_ignored_temp_file(path) {
        return None;
    }
    let mut comps = rel.components();
    let Some(Component::Normal(plugin_seg)) = comps.next() else {
        return Some((None, PluginChangeKind::Manifest));
    };
    let plugin_id = plugin_seg.to_string_lossy().to_string();
    if plugin_id.starts_with('.') {
        return None;
    }
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    let kind = if comps.next().is_none()
        || name == loom_core::ui_plugins::UI_PLUGIN_MANIFEST_FILE
    {
        PluginChangeKind::Manifest
    } else if is_plugin_data_file(path) {
        PluginChangeKind::Data
    } else if is_plugin_asset_file(path) {
        PluginChangeKind::Asset
    } else {
        return None;
    };
    Some((Some(plugin_id), kind))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classify_manifest_and_plugin_dir_changes() {
        assert_eq!(
            classify_plugin_event(Path::new(""), Path::new("/plugins")),
            Some((None, PluginChangeKind::Manifest))
        );
        assert_eq!(
            classify_plugin_event(Path::new("reader"), Path::new("/plugins/reader")),
            Some((Some("reader".to_string()), PluginChangeKind::Manifest))
        );
        assert_eq!(
            classify_plugin_event(
                Path::new("reader/manifest.json"),
                Path::new("/plugins/reader/manifest.json")
            ),
            Some((Some("reader".to_string()), PluginChangeKind::Manifest))
        );
    }

    #[test]
    fn classify_data_files_without_asset_reload() {
        for name in ["state.json", "log.jsonl", "feed.ndjson", "books.csv", "note.md", "book.TXT"] {
            let rel = Path::new("reader/books").join(name);
            let full = Path::new("/plugins").join(&rel);
            assert_eq!(
                classify_plugin_event(&rel, &full),
                Some((Some("reader".to_string()), PluginChangeKind::Data)),
                "expected Data for {}",
                name
            );
        }
    }

    #[test]
    fn classify_frontend_assets_as_asset_reload() {
        for name in [
            "index.html",
            "page.HTM",
            "app.js",
            "mod.mjs",
            "util.cjs",
            "style.css",
            "icon.svg",
            "cover.png",
            "pic.jpg",
            "pic.jpeg",
            "anim.gif",
            "hero.webp",
            "favicon.ico",
            "font.woff2",
            "font.woff",
            "font.ttf",
            "font.otf",
            "engine.wasm",
        ] {
            let rel = Path::new("reader/assets").join(name);
            let full = Path::new("/plugins").join(&rel);
            assert_eq!(
                classify_plugin_event(&rel, &full),
                Some((Some("reader".to_string()), PluginChangeKind::Asset)),
                "expected Asset for {}",
                name
            );
        }
    }

    #[test]
    fn ignore_non_asset_artifacts_temp_and_hidden_entries() {
        for rel_str in [
            "reader/books/novel.epub",
            "reader/books/NOVEL.EPUB",
            "reader/books/manual.pdf",
            "reader/books/archive.mobi",
            "reader/books/pack.zip",
            "reader/cache/library.sqlite",
            "reader/cache/library.db",
            "reader/cache/library.db-wal",
            "reader/cache/blob.bin",
            "reader/books/noext",
            "reader/books/.loom_tmp_dl_1_novel.epub",
            "reader/books/novel.epub.tmp",
            ".hidden/index.html",
        ] {
            let rel = Path::new(rel_str);
            let full = Path::new("/plugins").join(rel);
            assert_eq!(
                classify_plugin_event(rel, &full),
                None,
                "expected None for {}",
                rel_str
            );
        }
    }

    #[test]
    fn ignore_directory_even_with_asset_extension() {
        let base = std::env::temp_dir().join(format!(
            "loom_ui_plugin_watch_test_{}",
            std::process::id()
        ));
        let dir_with_ext = base.join("reader").join("fake.css");
        let _ = std::fs::create_dir_all(&dir_with_ext);
        let rel = Path::new("reader/fake.css");
        let result = classify_plugin_event(rel, &dir_with_ext);
        let _ = std::fs::remove_dir_all(&base);
        assert_eq!(result, None);
    }
}
