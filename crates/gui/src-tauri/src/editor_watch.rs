//! 编辑器已打开文件的外部变更监听与事件推送。
//!
//! 监听已打开文件的父目录（NonRecursive），兼容各类编辑器与 Agent 的“写临时文件再 rename 覆盖”
//! 原子保存策略；按规范化路径维护引用计数，在最后一个编辑器关闭时自动释放监听。

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::Emitter;

pub const EDITOR_FILE_CHANGED_EVENT: &str = "editor-file-changed";
const DEBOUNCE_WINDOW: Duration = Duration::from_millis(180);
const SELF_WRITE_SUPPRESS_WINDOW: Duration = Duration::from_millis(600);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EditorFileChangedPayload {
    pub path: String,
    pub kind: &'static str,
}

#[derive(Debug, Clone)]
struct WatchedFileEntry {
    /// 用于存在性检测与监听匹配的目标路径（尽可能规范化父目录）。
    target_path: PathBuf,
    /// 回传给前端用于展示与匹配的路径字符串。
    display_path: String,
    /// 所在父目录的规范化 key。
    dir_key: String,
    /// 打开该文件的编辑器实例引用计数。
    ref_count: usize,
}

#[derive(Debug, Clone)]
struct WatchedDirEntry {
    dir_path: PathBuf,
    ref_count: usize,
}

#[derive(Default)]
struct WatchMaps {
    files: HashMap<String, WatchedFileEntry>,
    /// dir_key -> 目录下被监听的 file_key 集合，避免遍历全量表。
    dir_files: HashMap<String, HashSet<String>>,
    /// file_key -> 最近一次由 Loom 自己触发写入的时间戳。
    self_writes: HashMap<String, Instant>,
}

struct EditorWatcherState {
    watcher: RecommendedWatcher,
    dirs: HashMap<String, WatchedDirEntry>,
    maps: Arc<Mutex<WatchMaps>>,
}

static EDITOR_WATCHER: OnceLock<Mutex<Option<EditorWatcherState>>> = OnceLock::new();

fn state_slot() -> &'static Mutex<Option<EditorWatcherState>> {
    EDITOR_WATCHER.get_or_init(|| Mutex::new(None))
}

pub fn clean_display_path(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    let s = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
    s
}

pub fn normalize_path_key(path: &Path) -> String {
    let s = clean_display_path(path);
    #[cfg(target_os = "windows")]
    {
        s.replace('/', "\\").trim_end_matches('\\').to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        if s == "/" {
            s
        } else {
            s.trim_end_matches('/').to_string()
        }
    }
}

fn resolve_target_path(file_path: &str) -> PathBuf {
    let path = Path::new(file_path);
    let candidate = if path.is_absolute() || path.exists() {
        path.to_path_buf()
    } else {
        let mut resolved = None;
        if let Ok(projects) = loom_core::storage::get_projects() {
            for proj in projects {
                let c = proj.root_path.join(path);
                if c.exists() || c.parent().map(|p| p.exists()).unwrap_or(false) {
                    resolved = Some(c);
                    break;
                }
            }
        }
        resolved.unwrap_or_else(|| path.to_path_buf())
    };

    // 尽量规范化父目录，确保即使文件尚不存在或被原子替换也能匹配 notify 回调路径。
    if let (Some(parent), Some(file_name)) = (candidate.parent(), candidate.file_name()) {
        if !parent.as_os_str().is_empty() {
            if let Ok(canon_parent) = std::fs::canonicalize(parent) {
                return canon_parent.join(file_name);
            }
        }
    }
    candidate
}

fn should_suppress_self_write(
    self_writes: &mut HashMap<String, Instant>,
    file_key: &str,
    now: Instant,
    window: Duration,
) -> bool {
    self_writes.retain(|_, ts| now.saturating_duration_since(*ts) <= window);
    self_writes
        .get(file_key)
        .map(|ts| now.saturating_duration_since(*ts) <= window)
        .unwrap_or(false)
}

fn classify_event_kind(event_kind: &EventKind) -> bool {
    // 忽略纯读取访问事件，避免触发无意义的外部修改检测。
    !matches!(event_kind, EventKind::Access(_))
}

fn resolve_change_kind(target_path: &Path) -> &'static str {
    if target_path.exists() {
        "modified"
    } else {
        "removed"
    }
}

/// 记录一次由 Loom 内部发起的文件写入，短暂抑制紧随其后的自身文件监听回调。
pub fn record_self_write(path: &Path) {
    let key = normalize_path_key(path);
    let canon_key = path
        .parent()
        .zip(path.file_name())
        .and_then(|(parent, name)| {
            std::fs::canonicalize(parent)
                .ok()
                .map(|cp| normalize_path_key(&cp.join(name)))
        });

    let Ok(guard) = state_slot().lock() else {
        return;
    };
    let Some(state) = guard.as_ref() else {
        return;
    };
    if let Ok(mut maps) = state.maps.lock() {
        let now = Instant::now();
        maps.self_writes.insert(key, now);
        if let Some(ck) = canon_key {
            maps.self_writes.insert(ck, now);
        }
    };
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
        .map_err(|e| format!("无法创建编辑器文件监听器: {}", e))?;

    std::thread::spawn(move || {
        while let Ok(ev) = rx.recv() {
            let mut touched_keys: HashSet<String> = HashSet::new();

            let collect = |event: notify::Event, out: &mut HashSet<String>| {
                if !classify_event_kind(&event.kind) {
                    return;
                }
                let Ok(m) = maps_ref.lock() else {
                    return;
                };
                for p in &event.paths {
                    let key = normalize_path_key(p);
                    if m.files.contains_key(&key) {
                        out.insert(key);
                    }
                }
            };

            if let Ok(event) = ev {
                collect(event, &mut touched_keys);
            }
            if touched_keys.is_empty() {
                continue;
            }

            // 防抖合并：兼容原子 rename（先 Remove 再 Create/Rename）以及连续写入。
            std::thread::sleep(DEBOUNCE_WINDOW);
            while let Ok(extra) = rx.try_recv() {
                if let Ok(event) = extra {
                    collect(event, &mut touched_keys);
                }
            }

            let mut payloads: BTreeMap<String, EditorFileChangedPayload> = BTreeMap::new();
            let now = Instant::now();
            if let Ok(mut m) = maps_ref.lock() {
                for key in touched_keys {
                    if should_suppress_self_write(
                        &mut m.self_writes,
                        &key,
                        now,
                        SELF_WRITE_SUPPRESS_WINDOW,
                    ) {
                        continue;
                    }
                    let Some(entry) = m.files.get(&key) else {
                        continue;
                    };
                    let kind = resolve_change_kind(&entry.target_path);
                    payloads.insert(
                        key,
                        EditorFileChangedPayload {
                            path: entry.display_path.clone(),
                            kind,
                        },
                    );
                }
            }

            for payload in payloads.into_values() {
                let _ = app_handle.emit(EDITOR_FILE_CHANGED_EVENT, payload);
            }
        }
    });

    *guard = Some(EditorWatcherState {
        watcher,
        dirs: HashMap::new(),
        maps,
    });
    Ok(())
}

/// 为某个已打开的编辑器文件增加监听引用计数。
pub fn watch_file(app_handle: tauri::AppHandle, file_path: &str) -> Result<(), String> {
    if file_path.trim().is_empty() {
        return Ok(());
    }
    let target_path = resolve_target_path(file_path);
    let Some(parent_dir) = target_path.parent().filter(|p| !p.as_os_str().is_empty()) else {
        return Ok(());
    };
    if !parent_dir.is_dir() {
        return Ok(());
    }

    ensure_watcher_started(app_handle)?;

    let file_key = normalize_path_key(&target_path);
    let dir_key = normalize_path_key(parent_dir);
    let parent_buf = parent_dir.to_path_buf();

    let mut guard = state_slot().lock().map_err(|e| e.to_string())?;
    let Some(state) = guard.as_mut() else {
        return Ok(());
    };

    if let Ok(mut maps) = state.maps.lock() {
        if let Some(entry) = maps.files.get_mut(&file_key) {
            entry.ref_count += 1;
            return Ok(());
        }
        maps.files.insert(
            file_key.clone(),
            WatchedFileEntry {
                target_path: target_path.clone(),
                display_path: file_path.to_string(),
                dir_key: dir_key.clone(),
                ref_count: 1,
            },
        );
        maps.dir_files
            .entry(dir_key.clone())
            .or_default()
            .insert(file_key.clone());
    }

    if let Some(dir_entry) = state.dirs.get_mut(&dir_key) {
        dir_entry.ref_count += 1;
        return Ok(());
    }

    if let Err(e) = state
        .watcher
        .watch(&parent_buf, RecursiveMode::NonRecursive)
    {
        if let Ok(mut maps) = state.maps.lock() {
            maps.files.remove(&file_key);
            if let Some(set) = maps.dir_files.get_mut(&dir_key) {
                set.remove(&file_key);
                if set.is_empty() {
                    maps.dir_files.remove(&dir_key);
                }
            }
        }
        return Err(format!("无法监听目录 {}: {}", parent_buf.display(), e));
    }

    state.dirs.insert(
        dir_key,
        WatchedDirEntry {
            dir_path: parent_buf,
            ref_count: 1,
        },
    );
    Ok(())
}

/// 减少某个编辑器文件的监听引用计数，归零时自动释放文件及无引用目录监听。
pub fn unwatch_file(file_path: &str) {
    if file_path.trim().is_empty() {
        return;
    }
    let target_path = resolve_target_path(file_path);
    let file_key = normalize_path_key(&target_path);

    let Ok(mut guard) = state_slot().lock() else {
        return;
    };
    let Some(state) = guard.as_mut() else {
        return;
    };

    let removed_dir_key = {
        let Ok(mut maps) = state.maps.lock() else {
            return;
        };
        let Some(entry) = maps.files.get_mut(&file_key) else {
            return;
        };
        if entry.ref_count > 1 {
            entry.ref_count -= 1;
            return;
        }
        let dir_key = entry.dir_key.clone();
        maps.files.remove(&file_key);
        if let Some(set) = maps.dir_files.get_mut(&dir_key) {
            set.remove(&file_key);
            if set.is_empty() {
                maps.dir_files.remove(&dir_key);
            }
        }
        dir_key
    };

    let should_unwatch = if let Some(dir_entry) = state.dirs.get_mut(&removed_dir_key) {
        if dir_entry.ref_count > 1 {
            dir_entry.ref_count -= 1;
            None
        } else {
            Some(dir_entry.dir_path.clone())
        }
    } else {
        None
    };

    if let Some(dir_path) = should_unwatch {
        let _ = state.watcher.unwatch(&dir_path);
        state.dirs.remove(&removed_dir_key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_path_key_strips_prefix_and_unifies_separators() {
        #[cfg(target_os = "windows")]
        {
            let a = Path::new(r"\\?\D:\Demo\src\App.tsx");
            let b = Path::new("d:/demo/src/app.tsx");
            assert_eq!(normalize_path_key(a), normalize_path_key(b));
        }
        #[cfg(not(target_os = "windows"))]
        {
            assert_eq!(
                normalize_path_key(Path::new("/tmp/demo/a.ts")),
                "/tmp/demo/a.ts"
            );
        }
    }

    #[test]
    fn ignore_access_events() {
        assert!(!classify_event_kind(&EventKind::Access(
            notify::event::AccessKind::Read
        )));
        assert!(classify_event_kind(&EventKind::Modify(
            notify::event::ModifyKind::Data(notify::event::DataChange::Content)
        )));
        assert!(classify_event_kind(&EventKind::Remove(
            notify::event::RemoveKind::File
        )));
        assert!(classify_event_kind(&EventKind::Create(
            notify::event::CreateKind::File
        )));
    }

    #[test]
    fn self_write_suppresses_within_window_and_expires() {
        let mut map = HashMap::new();
        let base = Instant::now();
        map.insert("a.ts".to_string(), base);

        assert!(should_suppress_self_write(
            &mut map,
            "a.ts",
            base + Duration::from_millis(200),
            Duration::from_millis(600)
        ));
        assert!(!should_suppress_self_write(
            &mut map,
            "a.ts",
            base + Duration::from_millis(700),
            Duration::from_millis(600)
        ));
        assert!(map.is_empty());
    }

    #[test]
    fn resolve_change_kind_checks_existence() {
        let base = std::env::temp_dir().join(format!("loom_editor_watch_test_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&base);
        let file = base.join("sample.txt");
        let _ = std::fs::write(&file, "hello");
        assert_eq!(resolve_change_kind(&file), "modified");
        let _ = std::fs::remove_file(&file);
        assert_eq!(resolve_change_kind(&file), "removed");
        let _ = std::fs::remove_dir_all(&base);
    }
}
