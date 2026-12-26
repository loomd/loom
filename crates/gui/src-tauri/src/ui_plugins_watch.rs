//! UI 插件外部 `dataRoots` 动态监听与事件推送（spec 112-global-ui-tab-plugins）。
//!
//! 监听各插件 `manifest.json` 声明的外部数据目录（例如 `/path/to/data`），
//! 当文件发生变化时（跳过临时文件），推送 `ui-plugin-data-changed` 事件给前端，
//! 由对应沙箱 iframe 局部刷新数据而不丢失滚动位置与交互状态。

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::Emitter;

pub const UI_PLUGINS_CHANGED_EVENT: &str = "ui-plugins-changed";
pub const UI_PLUGIN_DATA_CHANGED_EVENT: &str = "ui-plugin-data-changed";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginsChangedPayload {
    pub plugin_ids: Vec<String>,
    pub manifest_changed: bool,
    pub asset_changed: bool,
    pub data_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiPluginDataChangedPayload {
    pub plugin_ids: Vec<String>,
    pub paths: Vec<String>,
}

struct DataWatcherState {
    watcher: RecommendedWatcher,
    watched_dirs: HashSet<PathBuf>,
    dir_to_plugins: Arc<Mutex<HashMap<PathBuf, BTreeSet<String>>>>,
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

fn ensure_watcher_started(app_handle: tauri::AppHandle) -> Result<(), String> {
    let mut guard = state_slot().lock().map_err(|e| e.to_string())?;
    if guard.is_some() {
        return Ok(());
    }

    let dir_to_plugins: Arc<Mutex<HashMap<PathBuf, BTreeSet<String>>>> =
        Arc::new(Mutex::new(HashMap::new()));
    let mapping_ref = Arc::clone(&dir_to_plugins);
    let (tx, rx) = std::sync::mpsc::channel();
    let watcher = RecommendedWatcher::new(tx, notify::Config::default())
        .map_err(|e| format!("无法创建 UI 插件数据监听器: {}", e))?;

    std::thread::spawn(move || {
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(10);
        while let Ok(ev) = rx.recv() {
            let mut changed_paths: BTreeSet<String> = BTreeSet::new();
            let mut matched_plugins: BTreeSet<String> = BTreeSet::new();

            let collect = |event: notify::Event,
                           paths_out: &mut BTreeSet<String>,
                           plugins_out: &mut BTreeSet<String>| {
                let Ok(map) = mapping_ref.lock() else {
                    return;
                };
                for p in &event.paths {
                    if is_ignored_temp_file(p) {
                        continue;
                    }
                    let mut hit = false;
                    for (dir, ids) in map.iter() {
                        if is_within_dir(p, dir) {
                            hit = true;
                            for id in ids {
                                plugins_out.insert(id.clone());
                            }
                        }
                    }
                    if hit {
                        let s = p.to_string_lossy().to_string();
                        #[cfg(target_os = "windows")]
                        let s = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
                        paths_out.insert(s);
                    }
                }
            };

            if let Ok(event) = ev {
                collect(event, &mut changed_paths, &mut matched_plugins);
            }
            if matched_plugins.is_empty() {
                continue;
            }
            std::thread::sleep(std::time::Duration::from_millis(180));
            while let Ok(extra) = rx.try_recv() {
                if let Ok(event) = extra {
                    collect(event, &mut changed_paths, &mut matched_plugins);
                }
            }
            if last_emit.elapsed() < std::time::Duration::from_millis(150) {
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
            last_emit = std::time::Instant::now();
            let payload = UiPluginDataChangedPayload {
                plugin_ids: matched_plugins.into_iter().collect(),
                paths: changed_paths.into_iter().collect(),
            };
            let _ = app_handle.emit(UI_PLUGIN_DATA_CHANGED_EVENT, payload);
        }
    });

    *guard = Some(DataWatcherState {
        watcher,
        watched_dirs: HashSet::new(),
        dir_to_plugins,
    });
    Ok(())
}

/// 根据当前所有 UI 插件的 `manifest.dataRoots` 同步外部目录监听集合。
pub fn sync_data_root_watches(app_handle: tauri::AppHandle) {
    if let Err(e) = ensure_watcher_started(app_handle) {
        eprintln!("[UiPluginWatch] {}", e);
        return;
    }

    let pairs = loom_core::ui_plugins::collect_plugin_data_roots();
    let mut next_map: HashMap<PathBuf, BTreeSet<String>> = HashMap::new();
    for (plugin_id, dir) in pairs {
        next_map.entry(dir).or_default().insert(plugin_id);
    }
    let next_dirs: HashSet<PathBuf> = next_map.keys().cloned().collect();

    let Ok(mut guard) = state_slot().lock() else {
        return;
    };
    let Some(state) = guard.as_mut() else {
        return;
    };

    let to_remove: Vec<PathBuf> = state.watched_dirs.difference(&next_dirs).cloned().collect();
    for dir in to_remove {
        let _ = state.watcher.unwatch(&dir);
        state.watched_dirs.remove(&dir);
    }

    let to_add: Vec<PathBuf> = next_dirs.difference(&state.watched_dirs).cloned().collect();
    for dir in to_add {
        if let Err(e) = state.watcher.watch(&dir, RecursiveMode::Recursive) {
            eprintln!("[UiPluginWatch] failed to watch {:?}: {}", dir, e);
        } else {
            state.watched_dirs.insert(dir);
        }
    }

    if let Ok(mut map) = state.dir_to_plugins.lock() {
        *map = next_map;
    };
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
