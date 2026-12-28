#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[global_allocator]
static GLOBAL: mimalloc::MiMalloc = mimalloc::MiMalloc;

const MIN_WINDOW_WIDTH: u32 = 800;
const MIN_WINDOW_HEIGHT: u32 = 560;

use loom_core::agent_config::{
    check_all_agent_updates, discover_agents, fetch_agent_latest_version, fetch_models,
    get_agent_config_path as core_get_agent_config_path, write_agy_config, write_mcode_config,
    write_opencode_config, write_zcode_config, AgentUpdateCheckReport, DiscoveryOverview,
    FetchedModel,
};
use loom_core::cli_install::{self as cli_install, CliInstallStatus};
use loom_core::git::{check_git_status, pull_git_project as core_pull_git_project, GitProjectStatus, GitPullResult};
use loom_core::skills::{get_existing_skill_paths, inject_loom_skills, LOOM_SKILL_VERSION};
use loom_core::storage::{self as cstore, AgentDoc, AgentHistoryEntry, AgentHistoryPage, AgentInstance, Category, CliTool, GlobalEnvVar, PersistedTerminal, Project, ProjectSkill, ScanResult, SplitWeights, Template};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

static PROCESS_START: OnceLock<std::time::Instant> = OnceLock::new();
static FRONTEND_CONTACT_LOGGED: OnceLock<()> = OnceLock::new();
static OPEN_PROJECT_WINDOWS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn get_open_project_windows_set() -> &'static Mutex<HashSet<String>> {
    OPEN_PROJECT_WINDOWS.get_or_init(|| Mutex::new(HashSet::new()))
}

/// 编译期内嵌的 loom CLI 字节（release 构建由 build.rs 注入；dev 为空数组，运行时注入会优雅降级）
#[cfg(embed_loom_cli)]
static LOOM_CLI_BYTES: &[u8] = include_bytes!(env!("LOOM_CLI_EMBED_PATH"));
#[cfg(not(embed_loom_cli))]
static LOOM_CLI_BYTES: &[u8] = &[];

fn startup_elapsed_ms() -> u128 {
    PROCESS_START
        .get()
        .map(|t0| t0.elapsed().as_millis())
        .unwrap_or(0)
}
use tauri::{
    image::Image,
    menu::{MenuBuilder, MenuItem, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TrayMenuLabels {
    show: &'static str,
    maximize: &'static str,
    minimize: &'static str,
    quit: &'static str,
}

struct TrayMenuState {
    current_lang: Mutex<&'static str>,
    show: MenuItem<tauri::Wry>,
    maximize: MenuItem<tauri::Wry>,
    minimize: MenuItem<tauri::Wry>,
    quit: MenuItem<tauri::Wry>,
}

fn normalize_tray_language(lang: &str) -> &'static str {
    loom_core::i18n::Language::parse(lang).as_str()
}

fn tray_menu_labels(lang: &str) -> TrayMenuLabels {
    let parsed = loom_core::i18n::Language::parse(lang);
    TrayMenuLabels {
        show: loom_core::i18n::msg_lang(parsed, "tray.show"),
        maximize: loom_core::i18n::msg_lang(parsed, "tray.maximize"),
        minimize: loom_core::i18n::msg_lang(parsed, "tray.minimize"),
        quit: loom_core::i18n::msg_lang(parsed, "tray.quit"),
    }
}

fn update_tray_menu_language(app: &tauri::AppHandle, lang: &str) {
    let target_lang = normalize_tray_language(lang);
    let Some(tray_state) = app.try_state::<TrayMenuState>() else {
        return;
    };
    {
        let mut current_lang = tray_state.current_lang.lock().unwrap();
        if *current_lang == target_lang {
            return;
        }
        *current_lang = target_lang;
    }
    let labels = tray_menu_labels(target_lang);
    let _ = tray_state.show.set_text(labels.show);
    let _ = tray_state.maximize.set_text(labels.maximize);
    let _ = tray_state.minimize.set_text(labels.minimize);
    let _ = tray_state.quit.set_text(labels.quit);
}
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
#[cfg(target_os = "windows")]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn update_ime_position(
    _window: tauri::Window,
    _x: f64,
    _y: f64,
    _cursor_x: i32,
    _cursor_y: i32,
    _cell_w: f64,
    _cell_h: f64,
    _is_cursor_hidden: bool,
) {
    // Stub implementation: positioning is now handled natively by WebView2
    // using unclipped, sized CSS overrides on the textarea during composition.
}

#[tauri::command]
async fn get_cli_tools() -> Result<Vec<CliTool>, String> {
    tauri::async_runtime::spawn_blocking(cstore::get_cli_tools)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_categories() -> Result<Vec<Category>, String> {
    cstore::get_categories().map_err(|e| e.to_string())
}

#[tauri::command]
fn import_cli_tool(path: String) -> Result<CliTool, String> {
    cstore::import_cli_tool(path).map_err(|e| e.to_string())
}

#[tauri::command]
async fn sync_known_agent_tools() -> Result<Vec<CliTool>, String> {
    tauri::async_runtime::spawn_blocking(cstore::sync_known_agent_tools)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn resolve_or_register_cli_tool(command: String) -> Result<CliTool, String> {
    tauri::async_runtime::spawn_blocking(move || cstore::resolve_or_register_cli_tool(command))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn scan_path_env() -> Result<Vec<CliTool>, String> {
    // PATH 目录遍历与配置写入为阻塞 IO，放到阻塞线程池执行，避免阻塞 UI 主线程。
    tauri::async_runtime::spawn_blocking(cstore::scan_path_env)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn scan_directory(path: String) -> Result<Vec<CliTool>, String> {
    tauri::async_runtime::spawn_blocking(move || cstore::scan_directory(path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn create_category(name: String, desc: String) -> Result<Category, String> {
    cstore::create_category(name, desc).map_err(|e| e.to_string())
}

#[tauri::command]
fn assign_cli_category(cli_id: String, cat_id: Option<String>) -> Result<(), String> {
    cstore::assign_cli_category(cli_id, cat_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_template_color(template_id: String, color: Option<String>) -> Result<(), String> {
    cstore::set_template_color(template_id, color).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_cli_env(cli_id: String, env: HashMap<String, String>) -> Result<(), String> {
    cstore::update_cli_env(cli_id, env).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_cli_args(cli_id: String, args: Vec<String>) -> Result<(), String> {
    cstore::update_cli_args(cli_id, args).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_cli_alias(cli_id: String, alias: Option<String>) -> Result<(), String> {
    cstore::update_cli_alias(cli_id, alias).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_template(
    cli_id: String,
    name: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    env_var_ids: Vec<String>,
    pwd: Option<String>,
    env_mode: Option<String>,
) -> Result<Template, String> {
    cstore::create_template(cli_id, name, args, env, env_var_ids, pwd, env_mode)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_templates() -> Result<Vec<Template>, String> {
    cstore::get_templates().map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_template(template_id: String) -> Result<(), String> {
    cstore::delete_template(template_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_template(
    template_id: String,
    name: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    env_var_ids: Vec<String>,
    pwd: Option<String>,
    env_mode: Option<String>,
) -> Result<Template, String> {
    cstore::update_template(template_id, name, args, env, env_var_ids, pwd, env_mode)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_global_env_vars() -> Result<Vec<GlobalEnvVar>, String> {
    cstore::get_global_env_vars().map_err(|e| e.to_string())
}

#[tauri::command]
fn create_global_env_var(
    key: String,
    value: String,
    description: String,
) -> Result<GlobalEnvVar, String> {
    cstore::create_global_env_var(key, value, description).map_err(|e| e.to_string())
}

#[tauri::command]
fn update_global_env_var(
    id: String,
    key: String,
    value: String,
    description: String,
) -> Result<GlobalEnvVar, String> {
    cstore::update_global_env_var(id, key, value, description).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_global_env_var(id: String) -> Result<(), String> {
    cstore::delete_global_env_var(id).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_cli_tool(cli_id: String) -> Result<(), String> {
    cstore::delete_cli_tool(cli_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_ai_agent(cli_id: String) -> Result<(), String> {
    cstore::delete_ai_agent(cli_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_cli_tool_agent(cli_id: String) -> Result<CliTool, String> {
    cstore::toggle_cli_tool_agent(cli_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_category(cat_id: String) -> Result<(), String> {
    cstore::delete_category(cat_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn run_cli_template(app_handle: tauri::AppHandle, template_id: String) -> Result<String, String> {
    use tauri::Emitter;
    let on_event = std::sync::Arc::new(move |event_name: String, payload: serde_json::Value| {
        let _ = app_handle.emit(&event_name, payload);
    });
    cstore::run_cli_template(template_id, Some(on_event)).map_err(|e| e.to_string())
}

#[tauri::command]
fn kill_cli_instance(instance_id: String) -> Result<(), String> {
    cstore::kill_cli_instance(instance_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_language() -> Result<String, String> {
    cstore::get_language().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_language(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    cstore::set_language(lang.clone()).map_err(|e| e.to_string())?;
    // 同步后端进程级语言，使托盘、通知与后端错误文案立即跟随界面语言。
    loom_core::i18n::set_language(Some(loom_core::i18n::Language::parse(&lang)));
    update_tray_menu_language(&app, &lang);
    Ok(())
}

#[tauri::command]
fn get_theme() -> Result<String, String> {
    cstore::get_theme().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_theme(app: tauri::AppHandle, theme: String) -> Result<(), String> {
    cstore::set_theme(theme.clone()).map_err(|e| e.to_string())?;
    let material = cstore::get_window_material().unwrap_or_else(|_| cstore::default_window_material());
    apply_window_material_to_all(&app, &material, &theme);
    Ok(())
}

/// 将原生毛玻璃材质（Windows 11 DWM Acrylic）及深浅主题同步应用到指定窗口。
fn apply_window_material(window: &tauri::WebviewWindow, material: &str, theme: &str) {
    let normalized = cstore::normalize_window_material(material);
    let is_day = theme == "day";

    let tauri_theme = if is_day {
        tauri::Theme::Light
    } else {
        tauri::Theme::Dark
    };
    let _ = window.set_theme(Some(tauri_theme));

    #[cfg(target_os = "windows")]
    {
        use tauri::utils::config::WindowEffectsConfig;
        use tauri::window::Effect;

        let effects = match normalized.as_str() {
            "acrylic" => Some(WindowEffectsConfig {
                effects: vec![Effect::Acrylic],
                state: None,
                radius: None,
                color: None,
            }),
            _ => None,
        };
        // 切换材质前先清除旧 DWM backdrop，避免关闭时残留
        let _ = window.set_effects(None);
        if let Some(cfg) = effects {
            if let Err(e) = window.set_effects(cfg) {
                eprintln!("[WindowMaterial] failed to apply {} on {}: {}", normalized, window.label(), e);
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    let _ = normalized;
}

fn apply_window_material_to_all(app: &tauri::AppHandle, material: &str, theme: &str) {
    for window in app.webview_windows().values() {
        apply_window_material(window, material, theme);
    }
}

#[tauri::command]
fn get_window_material() -> Result<String, String> {
    cstore::get_window_material().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_window_material(app: tauri::AppHandle, material: String) -> Result<String, String> {
    let normalized = cstore::normalize_window_material(&material);
    cstore::set_window_material(normalized.clone()).map_err(|e| e.to_string())?;
    let theme = cstore::get_theme().unwrap_or_else(|_| "gray".to_string());
    apply_window_material_to_all(&app, &normalized, &theme);
    {
        use tauri::Emitter;
        let _ = app.emit("window-material-changed", &normalized);
    }
    Ok(normalized)
}

#[tauri::command]
fn get_window_opacity() -> Result<u8, String> {
    cstore::get_window_opacity().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_window_opacity(app: tauri::AppHandle, opacity: u8) -> Result<u8, String> {
    let clamped = cstore::clamp_window_opacity(opacity);
    cstore::set_window_opacity(clamped).map_err(|e| e.to_string())?;
    {
        use tauri::Emitter;
        let _ = app.emit("window-opacity-changed", clamped);
    }
    Ok(clamped)
}

fn spawn_system_open_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    spawn_system_open_url(&url)
}

#[tauri::command]
fn get_autostart(app: tauri::AppHandle) -> Result<bool, String> {
    let autostart_manager = app.autolaunch();
    autostart_manager
        .is_enabled()
        .map_err(|e: tauri_plugin_autostart::Error| e.to_string())
}

#[tauri::command]
fn set_autostart(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let autostart_manager = app.autolaunch();
    if enabled {
        autostart_manager
            .enable()
            .map_err(|e: tauri_plugin_autostart::Error| e.to_string())?;
    } else {
        autostart_manager
            .disable()
            .map_err(|e: tauri_plugin_autostart::Error| e.to_string())?;
    }
    cstore::set_autostart_enabled(enabled).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn update_category(cat_id: String, name: String, desc: String) -> Result<Category, String> {
    cstore::update_category(cat_id, name, desc).map_err(|e| e.to_string())
}

#[tauri::command]
fn smart_classify() -> Result<(usize, usize), String> {
    cstore::smart_classify().map_err(|e| e.to_string())
}

#[tauri::command]
fn get_font_family() -> Result<String, String> {
    cstore::get_font_family().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_font_family(font: String) -> Result<(), String> {
    cstore::set_font_family(font).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_font_size() -> Result<String, String> {
    cstore::get_font_size().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_font_size(size: String) -> Result<(), String> {
    cstore::set_font_size(size).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_terminal_font_size() -> Result<String, String> {
    cstore::get_terminal_font_size().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_terminal_font_size(size: String) -> Result<(), String> {
    cstore::set_terminal_font_size(size).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_terminal_font_family() -> Result<String, String> {
    cstore::get_terminal_font_family().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_terminal_font_family(family: String) -> Result<(), String> {
    cstore::set_terminal_font_family(family).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_terminal_cjk_font_family() -> Result<String, String> {
    cstore::get_terminal_cjk_font_family().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_terminal_cjk_font_family(family: String) -> Result<(), String> {
    cstore::set_terminal_cjk_font_family(family).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_floating_sidebar_enabled() -> Result<bool, String> {
    cstore::get_floating_sidebar_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_floating_sidebar_enabled(enabled: bool) -> Result<(), String> {
    cstore::set_floating_sidebar_enabled(enabled).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_floating_sidebar_position() -> Result<String, String> {
    cstore::get_floating_sidebar_position().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_floating_sidebar_position(position: String) -> Result<(), String> {
    cstore::set_floating_sidebar_position(position).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_bottom_panel_mode() -> Result<String, String> {
    cstore::get_bottom_panel_mode().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_bottom_panel_mode(mode: String) -> Result<(), String> {
    cstore::set_bottom_panel_mode(mode).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_bottom_panel_height() -> Result<u32, String> {
    cstore::get_bottom_panel_height().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_bottom_panel_height(height: u32) -> Result<(), String> {
    cstore::set_bottom_panel_height(height).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_left_panel_enabled() -> Result<bool, String> {
    cstore::get_left_panel_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_left_panel_enabled(enabled: bool) -> Result<(), String> {
    cstore::set_left_panel_enabled(enabled).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_right_panel_enabled() -> Result<bool, String> {
    cstore::get_right_panel_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_right_panel_enabled(enabled: bool) -> Result<(), String> {
    cstore::set_right_panel_enabled(enabled).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_top_panel_enabled() -> Result<bool, String> {
    cstore::get_top_panel_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_top_panel_enabled(enabled: bool) -> Result<(), String> {
    cstore::set_top_panel_enabled(enabled).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_bottom_panel_enabled() -> Result<bool, String> {
    cstore::get_bottom_panel_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_bottom_panel_enabled(enabled: bool) -> Result<(), String> {
    cstore::set_bottom_panel_enabled(enabled).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_right_sidebar_width() -> Result<u32, String> {
    cstore::get_right_sidebar_width().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_right_sidebar_width(width: u32) -> Result<(), String> {
    cstore::set_right_sidebar_width(width).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_projects() -> Result<Vec<Project>, String> {
    cstore::get_projects().map_err(|e| e.to_string())
}

#[tauri::command]
fn create_project(app_handle: tauri::AppHandle, name: String, root_path: String) -> Result<Project, String> {
    let proj = cstore::create_project(name, root_path).map_err(|e| e.to_string())?;
    let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
    ui_plugins_watch::sync_data_root_watches(app_handle);
    Ok(proj)
}

#[tauri::command]
fn delete_project(app_handle: tauri::AppHandle, id: String) -> Result<(), String> {
    cstore::delete_project(id).map_err(|e| e.to_string())?;
    let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
    ui_plugins_watch::sync_data_root_watches(app_handle);
    Ok(())
}

#[tauri::command]
fn rename_project(id: String, new_name: String) -> Result<Project, String> {
    cstore::rename_project(id, new_name).map_err(|e| e.to_string())
}

#[tauri::command]
fn reorder_projects(ids: Vec<String>) -> Result<(), String> {
    cstore::reorder_projects(ids).map_err(|e| e.to_string())
}

#[tauri::command]
fn reorder_templates(ids: Vec<String>) -> Result<(), String> {
    cstore::reorder_templates(ids).map_err(|e| e.to_string())
}

#[tauri::command]
fn reorder_cli_tools(ids: Vec<String>) -> Result<(), String> {
    cstore::reorder_cli_tools(ids).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_project_agents(project_id: String) -> Result<Vec<AgentInstance>, String> {
    cstore::get_project_agents(project_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_agent_logs(instance_id: String) -> Result<Vec<String>, String> {
    cstore::read_agent_logs(instance_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn spawn_project_agent(
    app_handle: tauri::AppHandle,
    project_id: String,
    command: String,
    args: Vec<String>,
    env_mode: String,
    custom_envs: HashMap<String, String>,
    pwd: Option<String>,
) -> Result<String, String> {
    use tauri::Emitter;
    let on_event = std::sync::Arc::new(move |event_name: String, payload: serde_json::Value| {
        let _ = app_handle.emit(&event_name, payload);
    });
    cstore::spawn_project_agent(
        project_id,
        command,
        args,
        env_mode,
        custom_envs,
        pwd,
        Some(on_event),
    )
    .map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
mod win_util {
    use std::ffi::c_void;

    struct EnumData {
        pid: u32,
        hwnd: Option<*mut c_void>,
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowThreadProcessId(hwnd: *mut c_void, lpdwProcessId: *mut u32) -> u32;
        fn EnumWindows(
            lpEnumFunc: unsafe extern "system" fn(*mut c_void, isize) -> i32,
            lParam: isize,
        ) -> i32;
        fn SetForegroundWindow(hwnd: *mut c_void) -> i32;
        fn ShowWindow(hwnd: *mut c_void, nCmdShow: i32) -> i32;
        fn IsIconic(hwnd: *mut c_void) -> i32;
        fn IsWindowVisible(hwnd: *mut c_void) -> i32;
        fn GetWindow(hwnd: *mut c_void, uCmd: u32) -> *mut c_void;
        fn BringWindowToTop(hwnd: *mut c_void) -> i32;
    }

    #[allow(non_snake_case)]
    unsafe extern "system" fn enum_windows_callback_strict(
        hwnd: *mut c_void,
        lParam: isize,
    ) -> i32 {
        let data = &mut *(lParam as *mut EnumData);
        let mut process_id = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut process_id);
        }
        if process_id == data.pid {
            let has_no_owner = unsafe { GetWindow(hwnd, 4).is_null() }; // GW_OWNER = 4
            let is_visible_or_iconic = unsafe { IsWindowVisible(hwnd) != 0 || IsIconic(hwnd) != 0 };
            if has_no_owner && is_visible_or_iconic {
                data.hwnd = Some(hwnd);
                return 0; // stop enumeration
            }
        }
        1 // continue enumeration
    }

    #[allow(non_snake_case)]
    unsafe extern "system" fn enum_windows_callback_fallback(
        hwnd: *mut c_void,
        lParam: isize,
    ) -> i32 {
        let data = &mut *(lParam as *mut EnumData);
        let mut process_id = 0;
        unsafe {
            GetWindowThreadProcessId(hwnd, &mut process_id);
        }
        if process_id == data.pid {
            if data.hwnd.is_none() || unsafe { IsWindowVisible(hwnd) != 0 } {
                data.hwnd = Some(hwnd);
            }
            if unsafe { IsWindowVisible(hwnd) != 0 } {
                return 0; // stop enumeration
            }
        }
        1 // continue enumeration
    }

    pub fn bring_pid_to_foreground(pid: u32) -> bool {
        let mut data = EnumData { pid, hwnd: None };
        unsafe {
            // First try strict check to get the main window
            EnumWindows(
                enum_windows_callback_strict,
                &mut data as *mut EnumData as isize,
            );

            // If not found, try fallback check
            if data.hwnd.is_none() {
                EnumWindows(
                    enum_windows_callback_fallback,
                    &mut data as *mut EnumData as isize,
                );
            }

            if let Some(hwnd) = data.hwnd {
                if IsIconic(hwnd) != 0 {
                    ShowWindow(hwnd, 9); // SW_RESTORE = 9
                } else {
                    ShowWindow(hwnd, 5); // SW_SHOW = 5
                }
                BringWindowToTop(hwnd);
                SetForegroundWindow(hwnd);
                true
            } else {
                false
            }
        }
    }
}

#[tauri::command]
fn kill_agent_process(instance_id: String) -> Result<(), String> {
    cstore::kill_cli_instance(instance_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn bring_agent_to_foreground(instance_id: String) -> Result<bool, String> {
    // 1. Try to get pid from in-memory running child handle
    let pid_opt = {
        let active = cstore::get_active_instances().lock().unwrap();
        if let Some(child_arc) = active.get(&instance_id) {
            if let Ok(guard) = child_arc.lock() {
                Some(guard.id())
            } else {
                None
            }
        } else {
            None
        }
    };

    // 2. If not found in memory, look up the active instances list from JSON
    let pid = pid_opt.or_else(|| {
        let list = cstore::get_active_instances_list();
        list.iter()
            .find(|x| x.instance_id == instance_id)
            .map(|x| x.pid)
    });

    if let Some(pid) = pid {
        let success = win_util::bring_pid_to_foreground(pid);
        Ok(success)
    } else {
        Ok(false)
    }
}

#[tauri::command]
fn select_directory() -> Result<Option<String>, String> {
    #[cfg(target_os = "windows")]
    {
        std::thread::spawn(|| {
            unsafe {
                winapi::um::combaseapi::CoInitializeEx(
                    std::ptr::null_mut(),
                    winapi::um::objbase::COINIT_APARTMENTTHREADED
                        | winapi::um::objbase::COINIT_DISABLE_OLE1DDE,
                );
            }
            let result = rfd::FileDialog::new()
                .pick_folder()
                .map(|path| path.to_string_lossy().to_string());
            unsafe {
                winapi::um::combaseapi::CoUninitialize();
            }
            result
        })
        .join()
        .map_err(|e| {
            loom_core::i18n::msgf(
                "file.dialog_thread_panic",
                &[("detail", &format!("{:?}", e))],
            )
        })
        .map(Ok)?
    }
    #[cfg(not(target_os = "windows"))]
    {
        let result = rfd::FileDialog::new()
            .pick_folder()
            .map(|path| path.to_string_lossy().to_string());
        Ok(result)
    }
}

#[derive(serde::Serialize)]
struct FileEntry {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
}

#[tauri::command]
fn list_project_files(dir_path: String) -> Result<Vec<FileEntry>, String> {
    let raw_path = std::path::Path::new(&dir_path);
    let resolved_path = if raw_path.exists() {
        raw_path.to_path_buf()
    } else {
        // 若为相对路径，尝试在已知项目中寻找
        let mut found = None;
        if let Ok(projects) = cstore::get_projects() {
            for proj in projects {
                let candidate = proj.root_path.join(raw_path);
                if candidate.exists() {
                    found = Some(candidate);
                    break;
                }
            }
        }
        found.unwrap_or_else(|| raw_path.to_path_buf())
    };

    if !resolved_path.exists() {
        return Err(loom_core::i18n::msgf(
            "file.dir_not_exists",
            &[("path", &dir_path)],
        ));
    }
    if !resolved_path.is_dir() {
        return Err(loom_core::i18n::msgf(
            "file.not_a_directory",
            &[("path", &dir_path)],
        ));
    }

    let entries = std::fs::read_dir(&resolved_path)
        .map_err(|e| loom_core::i18n::msgf("file.read_dir_failed", &[("detail", &e.to_string())]))?;

    let mut file_entries = Vec::new();
    for entry in entries.flatten() {
        let file_path = entry.path();
        let name = file_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();

        if name.is_empty() || name == "." || name == ".." {
            continue;
        }

        let is_dir = file_path.is_dir();
        let size = if is_dir {
            0
        } else {
            entry.metadata().map(|m| m.len()).unwrap_or(0)
        };

        file_entries.push(FileEntry {
            name,
            path: file_path.to_string_lossy().to_string(),
            is_dir,
            size,
        });
    }

    file_entries.sort_by(|a, b| {
        if a.is_dir != b.is_dir {
            b.is_dir.cmp(&a.is_dir)
        } else {
            a.name.to_lowercase().cmp(&b.name.to_lowercase())
        }
    });

    Ok(file_entries)
}

#[tauri::command]
fn open_file_with_system(file_path: String) -> Result<(), String> {
    let path = std::path::Path::new(&file_path);
    let target = if path.exists() {
        path.to_path_buf()
    } else {
        let mut found = None;
        if let Ok(projects) = cstore::get_projects() {
            for proj in projects {
                let candidate = proj.root_path.join(path);
                if candidate.exists() {
                    found = Some(candidate);
                    break;
                }
            }
        }
        found.unwrap_or_else(|| path.to_path_buf())
    };

    if !target.exists() {
        return Err(loom_core::i18n::msgf(
            "file.item_not_exists",
            &[("path", &file_path)],
        ));
    }

    let target_str = target.to_string_lossy().to_string();

    #[cfg(target_os = "windows")]
    let res = std::process::Command::new("cmd")
        .args(["/C", "start", "", &target_str])
        .status();

    #[cfg(not(target_os = "windows"))]
    let res = std::process::Command::new("xdg-open")
        .arg(&target_str)
        .status();

    match res {
        Ok(status) if status.success() => Ok(()),
        Ok(status) => Err(loom_core::i18n::msgf(
            "file.open_command_status",
            &[("status", &status.to_string())],
        )),
        Err(e) => Err(loom_core::i18n::msgf(
            "file.open_command_failed",
            &[("detail", &e.to_string())],
        )),
    }
}

#[tauri::command]
fn open_in_manager(item_path: String) -> Result<(), String> {
    let path = std::path::Path::new(&item_path);
    let target = if path.exists() {
        path.to_path_buf()
    } else {
        let mut found = None;
        if let Ok(projects) = cstore::get_projects() {
            for proj in projects {
                let candidate = proj.root_path.join(path);
                if candidate.exists() {
                    found = Some(candidate);
                    break;
                }
            }
        }
        found.unwrap_or_else(|| path.to_path_buf())
    };

    if !target.exists() {
        return Err(loom_core::i18n::msgf(
            "file.target_not_exists",
            &[("path", &item_path)],
        ));
    }

    #[cfg(target_os = "windows")]
    {
        let win_path = target.to_string_lossy().replace("/", "\\");
        std::process::Command::new("explorer")
            .arg(format!("/select,{}", win_path))
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        let parent = target.parent().unwrap_or(&target);
        std::process::Command::new("xdg-open")
            .arg(parent)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

/// 文件读取失败的结构化错误。
///
/// `code` 是与语言无关的稳定错误码，供前端做程序化判断（例如「文件不存在」时
/// 回落为默认模板内容）；`message` 是已本地化的可展示文案。
#[derive(Debug, Clone, serde::Serialize)]
pub struct FileReadError {
    /// 稳定错误码：`file_not_found` / `is_directory` / `io_error`
    pub code: &'static str,
    /// 可直接展示给用户的本地化文案
    pub message: String,
}

#[tauri::command]
fn read_text_file(file_path: String) -> Result<String, FileReadError> {
    let path = std::path::Path::new(&file_path);
    let target_path = if path.exists() {
        path.to_path_buf()
    } else {
        let mut resolved = None;
        if let Ok(projects) = cstore::get_projects() {
            for proj in projects {
                let candidate = proj.root_path.join(path);
                if candidate.exists() {
                    resolved = Some(candidate);
                    break;
                }
            }
        }
        resolved.unwrap_or_else(|| path.to_path_buf())
    };

    if !target_path.exists() {
        return Err(FileReadError {
            code: "file_not_found",
            message: loom_core::i18n::msgf("file.not_exists", &[("path", &file_path)]),
        });
    }
    if target_path.is_dir() {
        return Err(FileReadError {
            code: "is_directory",
            message: loom_core::i18n::msgf("file.target_is_directory", &[("path", &file_path)]),
        });
    }

    let bytes = std::fs::read(&target_path).map_err(|e| FileReadError {
        code: "io_error",
        message: loom_core::i18n::msgf(
            "file.read_failed",
            &[("path", &target_path.display().to_string()), ("detail", &e.to_string())],
        ),
    })?;

    let content = match String::from_utf8(bytes.clone()) {
        Ok(s) => s,
        Err(_) => String::from_utf8_lossy(&bytes).to_string(),
    };

    let trimmed = content.strip_prefix('\u{feff}').unwrap_or(&content).to_string();
    Ok(trimmed)
}

#[tauri::command]
fn write_text_file(file_path: String, content: String) -> Result<(), String> {
    let path = std::path::Path::new(&file_path);
    let target_path = if path.is_absolute() || path.exists() {
        path.to_path_buf()
    } else {
        let mut resolved = None;
        if let Ok(projects) = cstore::get_projects() {
            for proj in projects {
                let candidate = proj.root_path.join(path);
                if candidate.parent().map(|p| p.exists()).unwrap_or(false) {
                    resolved = Some(candidate);
                    break;
                }
            }
        }
        resolved.unwrap_or_else(|| path.to_path_buf())
    };

    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent).map_err(|e| {
                loom_core::i18n::msgf(
                    "file.create_parent_failed",
                    &[
                        ("path", &parent.display().to_string()),
                        ("detail", &e.to_string()),
                    ],
                )
            })?;
        }
    }

    std::fs::write(&target_path, content).map_err(|e| {
        loom_core::i18n::msgf(
            "file.write_failed",
            &[
                ("path", &target_path.display().to_string()),
                ("detail", &e.to_string()),
            ],
        )
    })
}

#[tauri::command]
fn delete_file_entry(file_path: String, is_dir: bool) -> Result<(), String> {
    let path = std::path::Path::new(&file_path);
    if !path.exists() {
        return Err(loom_core::i18n::msg("file.path_not_exists"));
    }
    if is_dir {
        std::fs::remove_dir_all(path).map_err(|e| e.to_string())
    } else {
        std::fs::remove_file(path).map_err(|e| e.to_string())
    }
}

#[tauri::command]
async fn get_git_status(project_path: String, fetch: bool) -> Result<GitProjectStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&project_path);
        check_git_status(path, fetch)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn pull_git_project(project_path: String) -> Result<GitPullResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::path::Path::new(&project_path);
        core_pull_git_project(path)
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_project_skills(project_id: String) -> Result<Vec<ProjectSkill>, String> {
    cstore::get_project_skills(project_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_project_skill(
    project_id: String,
    skill_name: String,
    enabled: bool,
    scope: Option<String>,
) -> Result<(), String> {
    cstore::toggle_project_skill(project_id, skill_name, enabled, scope).map_err(|e| e.to_string())
}

#[tauri::command]
fn import_hub_skill_to_project(project_id: String, skill_name: String) -> Result<ProjectSkill, String> {
    cstore::import_hub_skill_to_project(project_id, skill_name).map_err(|e| e.to_string())
}

#[tauri::command]
fn promote_project_skill_to_hub(
    project_id: String,
    skill_name: String,
    scope: Option<String>,
) -> Result<String, String> {
    cstore::promote_project_skill_to_hub(project_id, skill_name, scope).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_project_skill(
    project_id: String,
    skill_name: String,
    scope: Option<String>,
) -> Result<(), String> {
    cstore::delete_project_skill(project_id, skill_name, scope).map_err(|e| e.to_string())
}

#[tauri::command]
fn scan_project_agent_docs(project_id: String) -> Result<Vec<AgentDoc>, String> {
    cstore::scan_project_agent_docs(project_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn create_project_agent_doc(
    project_id: String,
    relative_path: String,
    doc_type: String,
) -> Result<AgentDoc, String> {
    cstore::create_project_agent_doc(project_id, relative_path, doc_type).map_err(|e| e.to_string())
}

#[tauri::command]
fn scan_and_classify_agents() -> Result<Vec<ScanResult>, String> {
    cstore::scan_and_classify_agents()
}

#[tauri::command]
fn get_onboarded_status() -> Result<bool, String> {
    cstore::get_onboarded_status()
}

#[tauri::command]
async fn open_project_window(app: tauri::AppHandle, project_id: String, title: String) -> Result<(), String> {
    let label = format!("project-window-{}", project_id);
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        return Ok(());
    }

    let escaped_project_id = project_id.replace('\\', "\\\\").replace('"', "\\\"");
    let init_script = format!(
        r#"
        window.__LOOM_PROJECT_WINDOW__ = {{ projectId: "{escaped}", windowType: "project" }};
        try {{
            const u = new URL(window.location.href);
            u.searchParams.set("projectId", "{escaped}");
            u.searchParams.set("windowType", "project");
            window.history.replaceState(null, "", u.toString());
        }} catch (_e) {{}}
        "#,
        escaped = escaped_project_id
    );

    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::default(),
    )
    .title(format!("Loom - {}", title))
    .inner_size(1200.0, 780.0)
    .min_inner_size(MIN_WINDOW_WIDTH as f64, MIN_WINDOW_HEIGHT as f64)
    .decorations(false)
    .transparent(true)
    .drag_and_drop(false)
    .initialization_script(&init_script);

    println!("[open_project_window] building window for project {}", project_id);
    let win = builder.build().map_err(|e| {
        eprintln!("[open_project_window] failed to build window: {}", e);
        e.to_string()
    })?;
    let material = cstore::get_window_material().unwrap_or_else(|_| cstore::default_window_material());
    let theme = cstore::get_theme().unwrap_or_else(|_| "gray".to_string());
    apply_window_material(&win, &material, &theme);
    println!("[open_project_window] successfully built project window: {}", label);

    {
        use tauri::Emitter;
        let mut set = get_open_project_windows_set().lock().unwrap();
        set.insert(project_id.clone());
        let list: Vec<String> = set.iter().cloned().collect();
        let _ = app.emit("open-project-windows-changed", &list);
    }

    Ok(())
}

#[tauri::command]
fn get_open_project_windows() -> Result<Vec<String>, String> {
    let set = get_open_project_windows_set().lock().unwrap();
    Ok(set.iter().cloned().collect())
}

#[tauri::command]
async fn poll_agent_state(
    app: tauri::AppHandle,
    workspace_dir: String,
    pty_session_id: Option<String>,
    agent_type: Option<String>,
    project_name: Option<String>,
    terminal_title: Option<String>,
    is_window_focused: Option<bool>,
) -> Result<Option<agent_monitor::AgentStateInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let monitor = agent_monitor::AgentMonitor::new();
        let res = match pty_session_id.as_deref() {
            Some(pid) => monitor.poll_state_for_pty(&workspace_dir, pid, agent_type.as_deref()),
            None => monitor.poll_state(&workspace_dir, agent_type.as_deref()),
        };
        if let (Some(ref state_info), Some(ref pid)) = (&res, &pty_session_id) {
            agent_monitor::check_and_notify_agent_completion(
                &app,
                pid,
                &workspace_dir,
                project_name.as_deref().unwrap_or(""),
                terminal_title.as_deref().unwrap_or(""),
                state_info,
                is_window_focused,
            );
        }
        Ok(res)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn reset_agent_idle() {
    agent_monitor::AgentMonitor::new().reset_idle();
}

#[tauri::command]
fn set_onboarded_status(status: bool) -> Result<(), String> {
    cstore::set_onboarded_status(status)
}

#[tauri::command]
fn create_agent_templates(agents: Vec<(String, String)>) -> Result<Vec<Template>, String> {
    cstore::create_agent_templates(agents)
}

#[tauri::command]
fn get_agent_skill_map() -> Result<HashMap<String, String>, String> {
    cstore::get_agent_skill_map()
}

#[tauri::command]
fn set_agent_skill_map(skill_map: HashMap<String, String>) -> Result<(), String> {
    cstore::set_agent_skill_map(skill_map)
}

#[tauri::command]
fn get_selected_project_id() -> Result<Option<String>, String> {
    Ok(cstore::get_selected_project_id())
}

#[tauri::command]
fn save_selected_project_id(project_id: Option<String>) -> Result<(), String> {
    cstore::save_selected_project_id(project_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_project_terminals(project_id: String) -> Result<Vec<PersistedTerminal>, String> {
    Ok(cstore::get_project_terminals(&project_id))
}

#[tauri::command]
fn save_project_terminals(project_id: String, terminals: Vec<PersistedTerminal>) -> Result<(), String> {
    cstore::save_project_terminals(&project_id, terminals).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_project_layout(project_id: String) -> Result<Option<String>, String> {
    Ok(cstore::get_project_layout(&project_id))
}

#[tauri::command]
fn save_project_layout(project_id: String, layout: Option<String>) -> Result<(), String> {
    cstore::save_project_layout(&project_id, layout).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_project_terminal_slots(project_id: String) -> Result<Vec<Option<String>>, String> {
    Ok(cstore::get_project_terminal_slots(&project_id))
}

#[tauri::command]
fn save_project_terminal_slots(project_id: String, slots: Vec<Option<String>>) -> Result<(), String> {
    cstore::save_project_terminal_slots(&project_id, slots).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_project_split_weights(project_id: String) -> Result<std::collections::HashMap<String, SplitWeights>, String> {
    Ok(cstore::get_project_split_weights(&project_id))
}

#[tauri::command]
fn save_project_split_weights(project_id: String, weights: std::collections::HashMap<String, SplitWeights>) -> Result<(), String> {
    cstore::save_project_split_weights(&project_id, weights).map_err(|e| e.to_string())
}

#[tauri::command]
fn clear_project_terminals(project_id: String) -> Result<(), String> {
    cstore::clear_project_terminals(&project_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_project_agent_history(
    project_id: String,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<AgentHistoryPage, String> {
    let offset = offset.unwrap_or(0);
    let limit = limit.unwrap_or(20).clamp(1, cstore::MAX_PROJECT_AGENT_HISTORY);
    let mut page = cstore::get_project_agent_history_page(&project_id, offset, limit);
    for entry in &mut page.items {
        if entry.session_title.is_none() {
            entry.session_title = agent_monitor::get_session_title(&entry.agent_type, &entry.session_id);
        }
    }
    Ok(page)
}

#[tauri::command]
fn save_project_agent_history(project_id: String, mut entry: AgentHistoryEntry) -> Result<(), String> {
    if entry.session_title.is_none() {
        entry.session_title = agent_monitor::get_session_title(&entry.agent_type, &entry.session_id);
    }
    cstore::save_project_agent_history(&project_id, entry).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_project_agent_history(project_id: String, session_id: String) -> Result<(), String> {
    cstore::delete_project_agent_history(&project_id, &session_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_restore_terminals() -> Result<bool, String> {
    cstore::get_restore_terminals().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_restore_terminals(enabled: bool) -> Result<(), String> {
    cstore::set_restore_terminals(enabled).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_shell_border_enabled() -> Result<bool, String> {
    cstore::get_shell_border_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_shell_border_enabled(enabled: bool) -> Result<(), String> {
    cstore::set_shell_border_enabled(enabled).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_shell_border_color() -> Result<String, String> {
    cstore::get_shell_border_color().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_shell_border_color(color: String) -> Result<(), String> {
    cstore::set_shell_border_color(color).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_shell_border_width() -> Result<String, String> {
    cstore::get_shell_border_width().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_shell_border_width(width: String) -> Result<(), String> {
    cstore::set_shell_border_width(width).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_agent_notification_enabled() -> Result<bool, String> {
    cstore::get_agent_notification_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_agent_notification_enabled(enabled: bool) -> Result<(), String> {
    cstore::set_agent_notification_enabled(enabled).map_err(|e| e.to_string())
}

fn execute_test_command(cmd: &str, args_json: &str) -> Result<String, String> {
    let args: serde_json::Value = serde_json::from_str(args_json)
        .map_err(|e| format!("Failed to parse TAURI_TEST_ARGS: {}", e))?;

    match cmd {
        "get_cli_tools" => {
            let res = cstore::get_cli_tools().map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "import_cli_tool" => {
            let path = args["path"]
                .as_str()
                .ok_or_else(|| "Missing argument 'path'".to_string())?;
            let res = import_cli_tool(path.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "sync_known_agent_tools" => {
            let res = cstore::sync_known_agent_tools().map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "resolve_or_register_cli_tool" => {
            let command = args["command"]
                .as_str()
                .ok_or_else(|| "Missing argument 'command'".to_string())?;
            let res = cstore::resolve_or_register_cli_tool(command.to_string())
                .map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "scan_path_env" => {
            let res = cstore::scan_path_env().map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "scan_directory" => {
            let path = args["path"]
                .as_str()
                .ok_or_else(|| "Missing argument 'path'".to_string())?;
            let res = cstore::scan_directory(path.to_string()).map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "create_category" => {
            let name = args["name"]
                .as_str()
                .ok_or_else(|| "Missing argument 'name'".to_string())?;
            let desc = args["desc"].as_str().unwrap_or("");
            let res = create_category(name.to_string(), desc.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "assign_cli_category" => {
            let cli_id = args["cli_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cli_id'".to_string())?;
            let cat_id = args["cat_id"].as_str().map(|s| s.to_string());
            assign_cli_category(cli_id.to_string(), cat_id)?;
            Ok("null".to_string())
        }
        "set_template_color" => {
            let template_id = args["template_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'template_id'".to_string())?;
            let color = args["color"].as_str().map(|s| s.to_string());
            set_template_color(template_id.to_string(), color)?;
            Ok("null".to_string())
        }
        "update_cli_env" => {
            let cli_id = args["cli_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cli_id'".to_string())?;
            let env_obj = args["env"]
                .as_object()
                .ok_or_else(|| "Missing or invalid argument 'env'".to_string())?;
            let mut env = HashMap::new();
            for (k, v) in env_obj {
                let v_str = v
                    .as_str()
                    .ok_or_else(|| "Env value must be a string".to_string())?;
                env.insert(k.clone(), v_str.to_string());
            }
            update_cli_env(cli_id.to_string(), env)?;
            Ok("null".to_string())
        }
        "create_template" => {
            let cli_id = args["cli_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cli_id'".to_string())?;
            let name = args["name"]
                .as_str()
                .ok_or_else(|| "Missing argument 'name'".to_string())?;
            let args_arr = args["args"]
                .as_array()
                .ok_or_else(|| "Missing or invalid argument 'args'".to_string())?;
            let mut cmd_args = Vec::new();
            for a in args_arr {
                cmd_args.push(
                    a.as_str()
                        .ok_or_else(|| "Arg must be a string".to_string())?
                        .to_string(),
                );
            }
            let env_obj = args["env"]
                .as_object()
                .ok_or_else(|| "Missing or invalid argument 'env'".to_string())?;
            let mut env = HashMap::new();
            for (k, v) in env_obj {
                let v_str = v
                    .as_str()
                    .ok_or_else(|| "Env value must be a string".to_string())?;
                env.insert(k.clone(), v_str.to_string());
            }
            let mut env_var_ids = Vec::new();
            if let Some(arr) = args.get("env_var_ids").and_then(|a| a.as_array()) {
                for id in arr {
                    if let Some(s) = id.as_str() {
                        env_var_ids.push(s.to_string());
                    }
                }
            }
            let pwd = args["pwd"].as_str().map(|s| s.to_string());
            let env_mode = args
                .get("env_mode")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let res = cstore::create_template(
                cli_id.to_string(),
                name.to_string(),
                cmd_args,
                env,
                env_var_ids,
                pwd,
                env_mode,
            )
            .map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "get_templates" => {
            let res = get_templates()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "delete_template" => {
            let template_id = args["template_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'template_id'".to_string())?;
            delete_template(template_id.to_string())?;
            Ok("null".to_string())
        }
        "update_template" => {
            let template_id = args["template_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'template_id'".to_string())?;
            let name = args["name"]
                .as_str()
                .ok_or_else(|| "Missing argument 'name'".to_string())?;
            let args_arr = args["args"]
                .as_array()
                .ok_or_else(|| "Missing or invalid argument 'args'".to_string())?;
            let mut cmd_args = Vec::new();
            for a in args_arr {
                cmd_args.push(
                    a.as_str()
                        .ok_or_else(|| "Arg must be a string".to_string())?
                        .to_string(),
                );
            }
            let env_obj = args["env"]
                .as_object()
                .ok_or_else(|| "Missing or invalid argument 'env'".to_string())?;
            let mut env = HashMap::new();
            for (k, v) in env_obj {
                let v_str = v
                    .as_str()
                    .ok_or_else(|| "Env value must be a string".to_string())?;
                env.insert(k.clone(), v_str.to_string());
            }
            let mut env_var_ids = Vec::new();
            if let Some(arr) = args.get("env_var_ids").and_then(|a| a.as_array()) {
                for id in arr {
                    if let Some(s) = id.as_str() {
                        env_var_ids.push(s.to_string());
                    }
                }
            }
            let pwd = args["pwd"].as_str().map(|s| s.to_string());
            let env_mode = args
                .get("env_mode")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let res = cstore::update_template(
                template_id.to_string(),
                name.to_string(),
                cmd_args,
                env,
                env_var_ids,
                pwd,
                env_mode,
            )
            .map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "delete_cli_tool" => {
            let cli_id = args["cli_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cli_id'".to_string())?;
            delete_cli_tool(cli_id.to_string())?;
            Ok("null".to_string())
        }
        "toggle_cli_tool_agent" => {
            let cli_id = args["cli_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cli_id'".to_string())?;
            let res = toggle_cli_tool_agent(cli_id.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "delete_ai_agent" => {
            let cli_id = args["cli_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cli_id'".to_string())?;
            delete_ai_agent(cli_id.to_string())?;
            Ok("null".to_string())
        }
        "delete_category" => {
            let cat_id = args["cat_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cat_id'".to_string())?;
            delete_category(cat_id.to_string())?;
            Ok("null".to_string())
        }
        "run_cli_template" => {
            let template_id = args["template_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'template_id'".to_string())?;
            let instance_id =
                cstore::run_cli_template(template_id.to_string(), None).map_err(|e| e.to_string())?;
            println!("INSTANCE_ID: {}", instance_id);

            let child_arc_opt = cstore::get_active_instances()
                .lock()
                .unwrap()
                .get(&instance_id)
                .cloned();
            if let Some(child_arc) = child_arc_opt {
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(50));
                    if let Ok(mut guard) = child_arc.lock() {
                        match guard.try_wait() {
                            Ok(Some(_status)) => break,
                            Ok(None) => {}
                            Err(_) => break,
                        }
                    } else {
                        break;
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Ok("".to_string())
        }
        "kill_cli_instance" => {
            let instance_id = args["instance_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'instance_id'".to_string())?;
            kill_cli_instance(instance_id.to_string())?;
            Ok("null".to_string())
        }
        "get_language" => {
            let res = get_language()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_language" => {
            let lang = args["lang"]
                .as_str()
                .ok_or_else(|| "Missing argument 'lang'".to_string())?;
            cstore::set_language(lang.to_string()).map_err(|e| e.to_string())?;
            Ok("null".to_string())
        }
        "get_theme" => {
            let res = get_theme()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_theme" => {
            let theme = args["theme"]
                .as_str()
                .ok_or_else(|| "Missing argument 'theme'".to_string())?;
            cstore::set_theme(theme.to_string()).map_err(|e| e.to_string())?;
            Ok("null".to_string())
        }
        "update_category" => {
            let cat_id = args["cat_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cat_id'".to_string())?;
            let name = args["name"]
                .as_str()
                .ok_or_else(|| "Missing argument 'name'".to_string())?;
            let desc = args["desc"].as_str().unwrap_or("");
            let res = update_category(cat_id.to_string(), name.to_string(), desc.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "smart_classify" => {
            let res = smart_classify()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "get_font_family" => {
            let res = get_font_family()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_font_family" => {
            let font = args["font"]
                .as_str()
                .ok_or_else(|| "Missing argument 'font'".to_string())?;
            set_font_family(font.to_string())?;
            Ok("null".to_string())
        }
        "get_font_size" => {
            let res = get_font_size()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_font_size" => {
            let size = args["size"]
                .as_str()
                .ok_or_else(|| "Missing argument 'size'".to_string())?;
            set_font_size(size.to_string())?;
            Ok("null".to_string())
        }
        "get_terminal_font_size" => {
            let res = get_terminal_font_size()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_terminal_font_size" => {
            let size = args["size"]
                .as_str()
                .ok_or_else(|| "Missing argument 'size'".to_string())?;
            set_terminal_font_size(size.to_string())?;
            Ok("null".to_string())
        }
        "get_terminal_font_family" => {
            let res = get_terminal_font_family()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_terminal_font_family" => {
            let family = args["family"]
                .as_str()
                .ok_or_else(|| "Missing argument 'family'".to_string())?;
            set_terminal_font_family(family.to_string())?;
            Ok("null".to_string())
        }
        "get_terminal_cjk_font_family" => {
            let res = get_terminal_cjk_font_family()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_terminal_cjk_font_family" => {
            let family = args["family"]
                .as_str()
                .ok_or_else(|| "Missing argument 'family'".to_string())?;
            set_terminal_cjk_font_family(family.to_string())?;
            Ok("null".to_string())
        }
        "get_floating_sidebar_enabled" => {
            let res = get_floating_sidebar_enabled()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_floating_sidebar_enabled" => {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or_else(|| "Missing argument 'enabled'".to_string())?;
            set_floating_sidebar_enabled(enabled)?;
            Ok("null".to_string())
        }
        "get_floating_sidebar_position" => {
            let res = get_floating_sidebar_position()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_floating_sidebar_position" => {
            let position = args["position"]
                .as_str()
                .ok_or_else(|| "Missing argument 'position'".to_string())?;
            set_floating_sidebar_position(position.to_string())?;
            Ok("null".to_string())
        }
        "get_bottom_panel_mode" => {
            let res = get_bottom_panel_mode()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_bottom_panel_mode" => {
            let mode = args["mode"]
                .as_str()
                .ok_or_else(|| "Missing argument 'mode'".to_string())?;
            set_bottom_panel_mode(mode.to_string())?;
            Ok("null".to_string())
        }
        "get_bottom_panel_height" => {
            let res = get_bottom_panel_height()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_bottom_panel_height" => {
            let height = args["height"]
                .as_u64()
                .ok_or_else(|| "Missing argument 'height'".to_string())?;
            set_bottom_panel_height(height as u32)?;
            Ok("null".to_string())
        }
        "get_left_panel_enabled" => {
            let res = get_left_panel_enabled()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_left_panel_enabled" => {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or_else(|| "Missing argument 'enabled'".to_string())?;
            set_left_panel_enabled(enabled)?;
            Ok("null".to_string())
        }
        "get_right_panel_enabled" => {
            let res = get_right_panel_enabled()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_right_panel_enabled" => {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or_else(|| "Missing argument 'enabled'".to_string())?;
            set_right_panel_enabled(enabled)?;
            Ok("null".to_string())
        }
        "get_top_panel_enabled" => {
            let res = get_top_panel_enabled()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_top_panel_enabled" => {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or_else(|| "Missing argument 'enabled'".to_string())?;
            set_top_panel_enabled(enabled)?;
            Ok("null".to_string())
        }
        "get_bottom_panel_enabled" => {
            let res = get_bottom_panel_enabled()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_bottom_panel_enabled" => {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or_else(|| "Missing argument 'enabled'".to_string())?;
            set_bottom_panel_enabled(enabled)?;
            Ok("null".to_string())
        }
        "get_right_sidebar_width" => {
            let res = get_right_sidebar_width()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_right_sidebar_width" => {
            let width = args["width"]
                .as_u64()
                .ok_or_else(|| "Missing argument 'width'".to_string())?;
            set_right_sidebar_width(width as u32)?;
            Ok("null".to_string())
        }
        "get_global_env_vars" => {
            let res = get_global_env_vars()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "create_global_env_var" => {
            let key = args["key"]
                .as_str()
                .ok_or_else(|| "Missing argument 'key'".to_string())?;
            let value = args["value"]
                .as_str()
                .ok_or_else(|| "Missing argument 'value'".to_string())?;
            let description = args["description"].as_str().unwrap_or("");
            let res =
                create_global_env_var(key.to_string(), value.to_string(), description.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "update_global_env_var" => {
            let id = args["id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'id'".to_string())?;
            let key = args["key"]
                .as_str()
                .ok_or_else(|| "Missing argument 'key'".to_string())?;
            let value = args["value"]
                .as_str()
                .ok_or_else(|| "Missing argument 'value'".to_string())?;
            let description = args["description"].as_str().unwrap_or("");
            let res = update_global_env_var(
                id.to_string(),
                key.to_string(),
                value.to_string(),
                description.to_string(),
            )?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "delete_global_env_var" => {
            let id = args["id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'id'".to_string())?;
            delete_global_env_var(id.to_string())?;
            Ok("null".to_string())
        }
        "get_projects" => {
            let res = get_projects()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "create_project" => {
            let name = args["name"]
                .as_str()
                .ok_or_else(|| "Missing argument 'name'".to_string())?;
            let root_path = args["root_path"]
                .as_str()
                .ok_or_else(|| "Missing argument 'root_path'".to_string())?;
            let res = cstore::create_project(name.to_string(), root_path.to_string()).map_err(|e| e.to_string())?;
            let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "delete_project" => {
            let id = args["id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'id'".to_string())?;
            cstore::delete_project(id.to_string()).map_err(|e| e.to_string())?;
            let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
            Ok("null".to_string())
        }
        "get_project_agents" => {
            let project_id = args["project_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'project_id'".to_string())?;
            let res = get_project_agents(project_id.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "spawn_project_agent" => {
            let project_id = args["project_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'project_id'".to_string())?;
            let command = args["command"]
                .as_str()
                .ok_or_else(|| "Missing argument 'command'".to_string())?;
            let args_arr = args["args"]
                .as_array()
                .ok_or_else(|| "Missing or invalid argument 'args'".to_string())?;
            let mut cmd_args = Vec::new();
            for a in args_arr {
                cmd_args.push(
                    a.as_str()
                        .ok_or_else(|| "Arg must be a string".to_string())?
                        .to_string(),
                );
            }
            let env_mode = args["env_mode"].as_str().unwrap_or("inherit").to_string();
            let env_obj = args["custom_envs"].as_object();
            let mut custom_envs = HashMap::new();
            if let Some(obj) = env_obj {
                for (k, v) in obj {
                    let v_str = v
                        .as_str()
                        .ok_or_else(|| "Env value must be a string".to_string())?;
                    custom_envs.insert(k.clone(), v_str.to_string());
                }
            }
            let pwd = args
                .get("pwd")
                .and_then(|p| p.as_str())
                .map(|s| s.to_string());
            let instance_id = cstore::spawn_project_agent(
                project_id.to_string(),
                command.to_string(),
                cmd_args,
                env_mode,
                custom_envs,
                pwd,
                None,
            )
            .map_err(|e| e.to_string())?;
            Ok(serde_json::json!(instance_id).to_string())
        }
        "kill_agent_process" => {
            let instance_id = args["instance_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'instance_id'".to_string())?;
            kill_agent_process(instance_id.to_string())?;
            Ok("null".to_string())
        }
        "bring_agent_to_foreground" => {
            let instance_id = args["instance_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'instance_id'".to_string())?;
            let res = bring_agent_to_foreground(instance_id.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "update_cli_args" => {
            let cli_id = args["cli_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cli_id'".to_string())?;
            let args_arr = args["args"]
                .as_array()
                .ok_or_else(|| "Missing or invalid argument 'args'".to_string())?;
            let mut cmd_args = Vec::new();
            for a in args_arr {
                cmd_args.push(
                    a.as_str()
                        .ok_or_else(|| "Arg must be a string".to_string())?
                        .to_string(),
                );
            }
            update_cli_args(cli_id.to_string(), cmd_args)?;
            Ok("null".to_string())
        }
        "update_cli_alias" => {
            let cli_id = args["cli_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'cli_id'".to_string())?;
            let alias = args.get("alias").and_then(|v| v.as_str()).map(|s| s.to_string());
            update_cli_alias(cli_id.to_string(), alias)?;
            Ok("null".to_string())
        }
        "get_agent_logs" => {
            let instance_id = args["instance_id"]
                .as_str()
                .ok_or_else(|| "Missing argument 'instance_id'".to_string())?;
            let res = get_agent_logs(instance_id.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "select_directory" => {
            let path = args["path"].as_str().map(|s| s.to_string());
            serde_json::to_string(&path).map_err(|e| e.to_string())
        }
        "create_agent_templates" => {
            let agents_arr = args["agents"]
                .as_array()
                .ok_or_else(|| "Missing argument 'agents'".to_string())?;
            let mut agents = Vec::new();
            for item in agents_arr {
                let arr = item.as_array().ok_or_else(|| "Each agent must be a [tool_id, name] pair".to_string())?;
                let tool_id = arr[0].as_str().ok_or_else(|| "Missing tool_id".to_string())?.to_string();
                let name = arr[1].as_str().ok_or_else(|| "Missing name".to_string())?.to_string();
                agents.push((tool_id, name));
            }
            let res = cstore::create_agent_templates(agents).map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "fetch_provider_models" => {
            let base_url = args["base_url"]
                .as_str()
                .or_else(|| args["baseUrl"].as_str())
                .ok_or_else(|| "Missing argument 'baseUrl'".to_string())?;
            let api_key = args["api_key"]
                .as_str()
                .or_else(|| args["apiKey"].as_str())
                .unwrap_or("");
            let protocol = args.get("protocol").and_then(|v| v.as_str());
            let res = fetch_models(base_url, api_key, protocol).map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "configure_opencode_provider" => {
            let provider_id = args["provider_id"]
                .as_str()
                .or_else(|| args["providerId"].as_str())
                .ok_or_else(|| "Missing argument 'providerId'".to_string())?;
            let base_url = args["base_url"]
                .as_str()
                .or_else(|| args["baseUrl"].as_str())
                .ok_or_else(|| "Missing argument 'baseUrl'".to_string())?;
            let api_key = args["api_key"]
                .as_str()
                .or_else(|| args["apiKey"].as_str())
                .unwrap_or("");
            let protocol = args.get("protocol").and_then(|v| v.as_str()).unwrap_or("openai");
            let supports_image = args.get("supportsImage").or_else(|| args.get("supports_image")).and_then(|v| v.as_bool()).unwrap_or(false);
            let selected_models: Vec<String> = if let Some(arr) = args.get("selectedModels").or_else(|| args.get("selected_models")).and_then(|v| v.as_array()) {
                arr.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect()
            } else if let Some(s) = args.get("selectedModel").or_else(|| args.get("selected_model")).and_then(|v| v.as_str()) {
                vec![s.to_string()]
            } else {
                vec![]
            };
            let res = write_opencode_config(provider_id, protocol, base_url, api_key, &selected_models, supports_image).map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "configure_mcode_provider" => {
            let provider_id = args["provider_id"]
                .as_str()
                .or_else(|| args["providerId"].as_str())
                .ok_or_else(|| "Missing argument 'providerId'".to_string())?;
            let base_url = args["base_url"]
                .as_str()
                .or_else(|| args["baseUrl"].as_str())
                .ok_or_else(|| "Missing argument 'baseUrl'".to_string())?;
            let api_key = args["api_key"]
                .as_str()
                .or_else(|| args["apiKey"].as_str())
                .unwrap_or("");
            let protocol = args.get("protocol").and_then(|v| v.as_str()).unwrap_or("openai");
            let supports_image = args.get("supportsImage").or_else(|| args.get("supports_image")).and_then(|v| v.as_bool()).unwrap_or(false);
            let selected_models: Vec<String> = if let Some(arr) = args.get("selectedModels").or_else(|| args.get("selected_models")).and_then(|v| v.as_array()) {
                arr.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect()
            } else if let Some(s) = args.get("selectedModel").or_else(|| args.get("selected_model")).and_then(|v| v.as_str()) {
                vec![s.to_string()]
            } else {
                vec![]
            };
            let res = write_mcode_config(provider_id, protocol, base_url, api_key, &selected_models, supports_image).map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "configure_agy_provider" => {
            let selected_models: Vec<String> = if let Some(arr) = args.get("selectedModels").or_else(|| args.get("selected_models")).and_then(|v| v.as_array()) {
                arr.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect()
            } else if let Some(s) = args.get("selectedModel").or_else(|| args.get("selected_model")).and_then(|v| v.as_str()) {
                vec![s.to_string()]
            } else {
                vec![]
            };
            let default_model = selected_models.first().map(|s| s.as_str());
            let res = write_agy_config(&selected_models, default_model).map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "configure_zcode_provider" => {
            let provider_id = args["provider_id"]
                .as_str()
                .or_else(|| args["providerId"].as_str())
                .unwrap_or("custom");
            let base_url = args["base_url"]
                .as_str()
                .or_else(|| args["baseUrl"].as_str())
                .unwrap_or("");
            let api_key = args["api_key"]
                .as_str()
                .or_else(|| args["apiKey"].as_str())
                .unwrap_or("");
            let protocol = args.get("protocol").and_then(|v| v.as_str()).unwrap_or("openai");
            let supports_image = args.get("supportsImage").or_else(|| args.get("supports_image")).and_then(|v| v.as_bool()).unwrap_or(false);
            let selected_models: Vec<String> = if let Some(arr) = args.get("selectedModels").or_else(|| args.get("selected_models")).and_then(|v| v.as_array()) {
                arr.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect()
            } else if let Some(s) = args.get("selectedModel").or_else(|| args.get("selected_model")).and_then(|v| v.as_str()) {
                vec![s.to_string()]
            } else {
                vec![]
            };
            let res = write_zcode_config(provider_id, protocol, base_url, api_key, &selected_models, supports_image).map_err(|e| e.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "get_agent_config_path" => {
            let agent_name = args["agent_name"]
                .as_str()
                .or_else(|| args["agentName"].as_str())
                .ok_or_else(|| "Missing argument 'agentName'".to_string())?;
            let path = core_get_agent_config_path(agent_name)?;
            serde_json::to_string(&path.to_string_lossy().to_string()).map_err(|e| e.to_string())
        }
        "get_selected_project_id" => {
            let res = get_selected_project_id()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "save_selected_project_id" => {
            let project_id = args.get("projectId")
                .or_else(|| args.get("project_id"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            save_selected_project_id(project_id)?;
            Ok("null".to_string())
        }
        "get_project_terminals" => {
            let project_id = args["project_id"]
                .as_str()
                .or_else(|| args["projectId"].as_str())
                .ok_or_else(|| "Missing argument 'projectId'".to_string())?;
            let res = get_project_terminals(project_id.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "save_project_terminals" => {
            let project_id = args["project_id"]
                .as_str()
                .or_else(|| args["projectId"].as_str())
                .ok_or_else(|| "Missing argument 'projectId'".to_string())?;
            let terminals_val = &args["terminals"];
            let terminals: Vec<PersistedTerminal> = serde_json::from_value(terminals_val.clone())
                .map_err(|e| format!("Invalid terminals array: {}", e))?;
            save_project_terminals(project_id.to_string(), terminals)?;
            Ok("null".to_string())
        }
        "get_project_layout" => {
            let project_id = args["project_id"]
                .as_str()
                .or_else(|| args["projectId"].as_str())
                .ok_or_else(|| "Missing argument 'projectId'".to_string())?;
            let res = get_project_layout(project_id.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "save_project_layout" => {
            let project_id = args["project_id"]
                .as_str()
                .or_else(|| args["projectId"].as_str())
                .ok_or_else(|| "Missing argument 'projectId'".to_string())?;
            let layout = args.get("layout").and_then(|v| v.as_str()).map(|s| s.to_string());
            save_project_layout(project_id.to_string(), layout)?;
            Ok("null".to_string())
        }
        "get_project_terminal_slots" => {
            let project_id = args["project_id"]
                .as_str()
                .or_else(|| args["projectId"].as_str())
                .ok_or_else(|| "Missing argument 'projectId'".to_string())?;
            let res = get_project_terminal_slots(project_id.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "save_project_terminal_slots" => {
            let project_id = args["project_id"]
                .as_str()
                .or_else(|| args["projectId"].as_str())
                .ok_or_else(|| "Missing argument 'projectId'".to_string())?;
            let slots: Vec<Option<String>> = serde_json::from_value(args["slots"].clone())
                .map_err(|e| format!("Invalid slots array: {}", e))?;
            save_project_terminal_slots(project_id.to_string(), slots)?;
            Ok("null".to_string())
        }
        "get_project_split_weights" => {
            let project_id = args["project_id"]
                .as_str()
                .or_else(|| args["projectId"].as_str())
                .ok_or_else(|| "Missing argument 'projectId'".to_string())?;
            let res = get_project_split_weights(project_id.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "save_project_split_weights" => {
            let project_id = args["project_id"]
                .as_str()
                .or_else(|| args["projectId"].as_str())
                .ok_or_else(|| "Missing argument 'projectId'".to_string())?;
            let weights: std::collections::HashMap<String, SplitWeights> =
                serde_json::from_value(args["weights"].clone())
                    .map_err(|e| format!("Invalid weights map: {}", e))?;
            save_project_split_weights(project_id.to_string(), weights)?;
            Ok("null".to_string())
        }
        "clear_project_terminals" => {
            let project_id = args["project_id"]
                .as_str()
                .or_else(|| args["projectId"].as_str())
                .ok_or_else(|| "Missing argument 'projectId'".to_string())?;
            clear_project_terminals(project_id.to_string())?;
            Ok("null".to_string())
        }
        "get_restore_terminals" => {
            let res = get_restore_terminals()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_restore_terminals" => {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or_else(|| "Missing argument 'enabled'".to_string())?;
            set_restore_terminals(enabled)?;
            Ok("null".to_string())
        }
        "get_shell_border_enabled" => {
            let res = get_shell_border_enabled()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_shell_border_enabled" => {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or_else(|| "Missing argument 'enabled'".to_string())?;
            set_shell_border_enabled(enabled)?;
            Ok("null".to_string())
        }
        "get_shell_border_color" => {
            let res = get_shell_border_color()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_shell_border_color" => {
            let color = args["color"]
                .as_str()
                .ok_or_else(|| "Missing argument 'color'".to_string())?;
            set_shell_border_color(color.to_string())?;
            Ok("null".to_string())
        }
        "get_shell_border_width" => {
            let res = get_shell_border_width()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_shell_border_width" => {
            let width = args["width"]
                .as_str()
                .ok_or_else(|| "Missing argument 'width'".to_string())?;
            set_shell_border_width(width.to_string())?;
            Ok("null".to_string())
        }
        "open_project_window" => {
            Ok("null".to_string())
        }
        "get_open_project_windows" => {
            let res = get_open_project_windows()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "get_agent_notification_enabled" => {
            let res = get_agent_notification_enabled()?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "set_agent_notification_enabled" => {
            let enabled = args["enabled"]
                .as_bool()
                .ok_or_else(|| "Missing argument 'enabled'".to_string())?;
            set_agent_notification_enabled(enabled)?;
            Ok("null".to_string())
        }
        "list_project_files" => {
            let dir_path = args["dir_path"]
                .as_str()
                .or_else(|| args["dirPath"].as_str())
                .ok_or_else(|| "Missing argument 'dirPath'".to_string())?;
            let res = list_project_files(dir_path.to_string())?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "read_text_file" => {
            let file_path = args["file_path"]
                .as_str()
                .or_else(|| args["filePath"].as_str())
                .ok_or_else(|| "Missing argument 'filePath'".to_string())?;
            let res = read_text_file(file_path.to_string()).map_err(|e| e.message)?;
            serde_json::to_string(&res).map_err(|e| e.to_string())
        }
        "write_text_file" => {
            let file_path = args["file_path"]
                .as_str()
                .or_else(|| args["filePath"].as_str())
                .ok_or_else(|| "Missing argument 'filePath'".to_string())?;
            let content = args["content"]
                .as_str()
                .ok_or_else(|| "Missing argument 'content'".to_string())?;
            write_text_file(file_path.to_string(), content.to_string())?;
            Ok("null".to_string())
        }
        _ => Err(format!("Unknown command '{}'", cmd)),
    }
}

#[tauri::command]
fn log_frontend(level: String, message: String) {
    let elapsed = startup_elapsed_ms();
    if FRONTEND_CONTACT_LOGGED.get().is_none() {
        println!("[Startup] frontend JS first contact (webview page executing) t=+{}ms", elapsed);
        let _ = FRONTEND_CONTACT_LOGGED.set(());
    }
    println!("[Frontend-{}] {} (t=+{}ms)", level, message, elapsed);
}

mod pty;
mod agent_monitor;
mod notification;
mod crash_shield;
mod whats_new;
mod hermes;
mod automation_scheduler;
mod ui_plugins_watch;
mod ui_plugins_runtime;

fn get_window_state_path() -> std::path::PathBuf {
    let mut path = cstore::get_config_path();
    path.pop();
    path.join("window_state.json")
}

fn is_invalid_or_minimized_geometry(
    is_minimized: bool,
    pos_x: i32,
    pos_y: i32,
    width: u32,
    height: u32,
) -> bool {
    is_minimized || width == 0 || height == 0 || pos_x <= -30000 || pos_y <= -30000
}

fn save_window_state(window: &tauri::Window) {
    if window.is_minimized().unwrap_or(false) {
        return;
    }

    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);

    if maximized || fullscreen {
        // Keep original size/pos, only patch state flags.
        let path = get_window_state_path();
        if let Ok(content) = std::fs::read_to_string(&path) {
            if let Ok(mut v) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(obj) = v.as_object_mut() {
                    obj["maximized"] = serde_json::json!(maximized);
                    obj["fullscreen"] = serde_json::json!(fullscreen);
                    if let Ok(json) = serde_json::to_string_pretty(&v) {
                        let _ = std::fs::write(&path, json);
                    }
                }
            }
        }
    } else if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
        if is_invalid_or_minimized_geometry(false, pos.x, pos.y, size.width, size.height) {
            return;
        }
        #[derive(serde::Serialize)]
        struct WinState {
            x: i32,
            y: i32,
            width: u32,
            height: u32,
            maximized: bool,
            fullscreen: bool,
        }
        let width = std::cmp::max(size.width, MIN_WINDOW_WIDTH);
        let height = std::cmp::max(size.height, MIN_WINDOW_HEIGHT);
        if let Ok(json) = serde_json::to_string_pretty(&WinState {
            x: pos.x,
            y: pos.y,
            width,
            height,
            maximized: false,
            fullscreen: false,
        }) {
            let _ = std::fs::write(get_window_state_path(), json);
        }
    }
}

#[tauri::command]
fn get_skipped_version() -> Result<Option<String>, String> {
    cstore::get_skipped_version().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_skipped_version(version: Option<String>) -> Result<(), String> {
    cstore::set_skipped_version(version).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_last_version() -> Result<Option<String>, String> {
    cstore::get_last_version().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_last_version(version: Option<String>) -> Result<(), String> {
    cstore::set_last_version(version).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_whats_new_aggregate(app: tauri::AppHandle, last_version: Option<String>, current_version: String) -> Vec<(String, String)> {
    let dir = whats_new_dir(&app);
    whats_new::collect_entries(&dir, last_version.as_deref(), Some(&current_version))
}

#[tauri::command]
fn get_whats_new_all(app: tauri::AppHandle) -> Vec<(String, String)> {
    let dir = whats_new_dir(&app);
    whats_new::collect_entries(&dir, Some("0.0.0"), None)
}

fn whats_new_dir(app: &tauri::AppHandle) -> std::path::PathBuf {
    if cfg!(debug_assertions) {
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("whats-new")
    } else {
        match app.path().resource_dir() {
            Ok(dir) => dir.join("whats-new"),
            Err(_) => std::path::PathBuf::new(),
        }
    }
}

#[tauri::command]
fn is_whats_new_forced() -> bool {
    std::env::var("LOOM_FORCE_WHATS_NEW").map(|v| v == "1").unwrap_or(false)
}

#[tauri::command]
fn get_project_column_align() -> Result<String, String> {
    cstore::get_project_column_align().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_project_column_align(align: String) -> Result<(), String> {
    cstore::set_project_column_align(align).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_update_check_interval() -> Result<String, String> {
    cstore::get_update_check_interval().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_update_check_interval(interval: String) -> Result<(), String> {
    cstore::set_update_check_interval(interval).map_err(|e| e.to_string())
}

#[tauri::command]
fn trigger_inject_loom_skills() -> Result<usize, String> {
    inject_loom_skills()
}

#[tauri::command]
fn install_loom_cli() -> Result<CliInstallStatus, String> {
    cli_install::install_loom_cli(LOOM_CLI_BYTES, env!("CARGO_PKG_VERSION"))
}

#[tauri::command]
fn get_loom_cli_status() -> Result<CliInstallStatus, String> {
    Ok(cli_install::get_loom_cli_status())
}

#[tauri::command]
fn get_loom_home_dir() -> Result<String, String> {
    // 返回 ~/.loom（Loom CLI 存放目录）并确保存在，供控制台终端作为默认运行目录。
    let dir = cli_install::loom_home_dir().ok_or_else(|| loom_core::i18n::msg("agent.home_missing"))?;
    std::fs::create_dir_all(&dir).map_err(|e| {
        loom_core::i18n::msgf(
            "file.write_failed",
            &[("path", &dir.display().to_string()), ("detail", &e.to_string())],
        )
    })?;
    let _ = loom_core::skills::inject_loom_hub_workspace();
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
fn get_injected_skill_paths() -> Result<Vec<String>, String> {
    Ok(get_existing_skill_paths())
}

#[tauri::command]
fn get_loom_skill_version() -> Result<String, String> {
    Ok(LOOM_SKILL_VERSION.to_string())
}

#[tauri::command]
async fn get_agent_discovery_status() -> Result<DiscoveryOverview, String> {
    // PATH 目录遍历为阻塞 IO，放到阻塞线程池执行，避免阻塞 IPC 导致切页卡顿。
    tauri::async_runtime::spawn_blocking(discover_agents)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(non_snake_case)]
fn get_agent_config_path(agent_name: Option<String>, agentName: Option<String>) -> Result<String, String> {
    let name = agent_name.or(agentName).unwrap_or_default();
    let path = core_get_agent_config_path(&name)?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
#[allow(non_snake_case)]
async fn check_agent_latest_version(agent_name: Option<String>, agentName: Option<String>) -> Result<String, String> {
    let name = agent_name.or(agentName).unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        fetch_agent_latest_version(&name)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn check_agent_updates() -> Result<AgentUpdateCheckReport, String> {
    tauri::async_runtime::spawn_blocking(check_all_agent_updates)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_skipped_agent_versions() -> Result<HashMap<String, String>, String> {
    cstore::get_skipped_agent_versions().map_err(|e| e.to_string())
}

#[tauri::command]
fn skip_agent_versions(entries: HashMap<String, String>) -> Result<HashMap<String, String>, String> {
    cstore::skip_agent_versions(entries).map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(non_snake_case)]
async fn fetch_provider_models(
    base_url: Option<String>,
    baseUrl: Option<String>,
    api_key: Option<String>,
    apiKey: Option<String>,
    protocol: Option<String>,
) -> Result<Vec<FetchedModel>, String> {
    let url = base_url.or(baseUrl).unwrap_or_default();
    let key = api_key.or(apiKey).unwrap_or_default();
    let proto = protocol;
    let handle = std::thread::spawn(move || {
        fetch_models(&url, &key, proto.as_deref())
    });
    handle.join().map_err(|_| loom_core::i18n::msg("agent.fetch_thread_panic"))?
}

#[tauri::command]
#[allow(non_snake_case, clippy::too_many_arguments)]
async fn configure_opencode_provider(
    provider_id: Option<String>,
    providerId: Option<String>,
    protocol: Option<String>,
    base_url: Option<String>,
    baseUrl: Option<String>,
    api_key: Option<String>,
    apiKey: Option<String>,
    selected_models: Option<Vec<String>>,
    selectedModels: Option<Vec<String>>,
    supports_image: Option<bool>,
    supportsImage: Option<bool>,
) -> Result<String, String> {
    let p_id = provider_id.or(providerId).unwrap_or_else(|| "custom".to_string());
    let url = base_url.or(baseUrl).unwrap_or_default();
    let key = api_key.or(apiKey).unwrap_or_default();
    let models = selected_models.or(selectedModels).unwrap_or_default();
    let proto = protocol.unwrap_or_else(|| "openai".to_string());
    let img = supports_image.or(supportsImage).unwrap_or(false);
    let handle = std::thread::spawn(move || {
        write_opencode_config(&p_id, &proto, &url, &key, &models, img)
    });
    handle.join().map_err(|_| loom_core::i18n::msg("agent.write_thread_panic"))?
}

#[tauri::command]
#[allow(non_snake_case, clippy::too_many_arguments)]
async fn configure_mcode_provider(
    provider_id: Option<String>,
    providerId: Option<String>,
    protocol: Option<String>,
    base_url: Option<String>,
    baseUrl: Option<String>,
    api_key: Option<String>,
    apiKey: Option<String>,
    selected_models: Option<Vec<String>>,
    selectedModels: Option<Vec<String>>,
    supports_image: Option<bool>,
    supportsImage: Option<bool>,
) -> Result<String, String> {
    let p_id = provider_id.or(providerId).unwrap_or_else(|| "custom".to_string());
    let url = base_url.or(baseUrl).unwrap_or_default();
    let key = api_key.or(apiKey).unwrap_or_default();
    let models = selected_models.or(selectedModels).unwrap_or_default();
    let proto = protocol.unwrap_or_else(|| "openai".to_string());
    let img = supports_image.or(supportsImage).unwrap_or(false);
    let handle = std::thread::spawn(move || {
        write_mcode_config(&p_id, &proto, &url, &key, &models, img)
    });
    handle.join().map_err(|_| loom_core::i18n::msg("agent.write_thread_panic"))?
}

#[tauri::command]
#[allow(non_snake_case, clippy::too_many_arguments)]
async fn configure_agy_provider(
    provider_id: Option<String>,
    providerId: Option<String>,
    protocol: Option<String>,
    base_url: Option<String>,
    baseUrl: Option<String>,
    api_key: Option<String>,
    apiKey: Option<String>,
    selected_models: Option<Vec<String>>,
    selectedModels: Option<Vec<String>>,
) -> Result<String, String> {
    if protocol.as_deref().is_some_and(|p| p.trim().eq_ignore_ascii_case("anthropic")) {
        return Err(loom_core::i18n::msg("agent.anthropic_unsupported"));
    }
    let _ = (provider_id, providerId, base_url, baseUrl, api_key, apiKey);
    let models = selected_models.or(selectedModels).unwrap_or_default();
    let default_model = models.first().cloned();
    let handle = std::thread::spawn(move || {
        write_agy_config(&models, default_model.as_deref())
    });
    handle.join().map_err(|_| loom_core::i18n::msg("agent.write_thread_panic"))?
}

#[tauri::command]
#[allow(non_snake_case, clippy::too_many_arguments)]
async fn configure_zcode_provider(
    provider_id: Option<String>,
    providerId: Option<String>,
    protocol: Option<String>,
    base_url: Option<String>,
    baseUrl: Option<String>,
    api_key: Option<String>,
    apiKey: Option<String>,
    selected_models: Option<Vec<String>>,
    selectedModels: Option<Vec<String>>,
    supports_image: Option<bool>,
    supportsImage: Option<bool>,
) -> Result<String, String> {
    let p_id = provider_id.or(providerId).unwrap_or_else(|| "custom".to_string());
    let url = base_url.or(baseUrl).unwrap_or_default();
    let key = api_key.or(apiKey).unwrap_or_default();
    let models = selected_models.or(selectedModels).unwrap_or_default();
    let proto = protocol.unwrap_or_else(|| "openai".to_string());
    let img = supports_image.or(supportsImage).unwrap_or(false);
    let handle = std::thread::spawn(move || {
        write_zcode_config(&p_id, &proto, &url, &key, &models, img)
    });
    handle.join().map_err(|_| loom_core::i18n::msg("agent.write_thread_panic"))?
}

// ---- MCP 管理（spec 088-087a）----

#[tauri::command]
async fn mcp_overview() -> Result<Vec<loom_core::mcp::AgentMcpStatus>, String> {
    // 用户配置目录读取为阻塞 IO，放到阻塞线程池，避免阻塞 IPC。
    tauri::async_runtime::spawn_blocking(loom_core::mcp::mcp_overview)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(non_snake_case)]
async fn mcp_upsert_entry(
    agent: Option<String>,
    name: Option<String>,
    entry: Option<serde_json::Value>,
) -> Result<String, String> {
    let agent = agent.unwrap_or_default();
    let name = name.unwrap_or_default();
    let entry = entry.ok_or_else(|| loom_core::i18n::msg("mcp.entry_not_object"))?;
    tauri::async_runtime::spawn_blocking(move || loom_core::mcp::upsert_mcp_entry(&agent, &name, entry))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn mcp_delete_entry(agent: Option<String>, name: Option<String>) -> Result<Vec<String>, String> {
    let agent = agent.unwrap_or_default();
    let name = name.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || loom_core::mcp::delete_mcp_entry(&agent, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn mcp_set_enabled(agent: Option<String>, name: Option<String>, enabled: bool) -> Result<String, String> {
    let agent = agent.unwrap_or_default();
    let name = name.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || loom_core::mcp::set_mcp_enabled(&agent, &name, enabled))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn mcp_probe_entry(agent: Option<String>, name: Option<String>) -> Result<loom_core::mcp::McpProbeResult, String> {
    let agent = agent.unwrap_or_default();
    let name = name.unwrap_or_default();
    // 测活涉及子进程拉起与网络请求（用户点击触发），必须走阻塞线程池。
    tauri::async_runtime::spawn_blocking(move || loom_core::mcp::probe_mcp_entry(&agent, &name))
        .await
        .map_err(|e| e.to_string())?
}

// ---- MCP 中转站（hub）（spec 091-087d）----

#[tauri::command]
async fn hub_overview() -> Result<loom_core::mcp_hub::HubOverview, String> {
    tauri::async_runtime::spawn_blocking(loom_core::mcp_hub::hub_overview)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn hub_upsert(name: Option<String>, server: Option<loom_core::mcp_hub::HubServer>) -> Result<(), String> {
    let name = name.unwrap_or_default();
    let server = server.ok_or_else(|| loom_core::i18n::msg("mcp.entry_not_object"))?;
    tauri::async_runtime::spawn_blocking(move || loom_core::mcp_hub::hub_upsert_server(&name, server).map(|_| ()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn hub_get(name: Option<String>) -> Result<loom_core::mcp_hub::HubServer, String> {
    let name = name.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || loom_core::mcp_hub::hub_get_server(&name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn hub_delete(name: Option<String>) -> Result<bool, String> {
    let name = name.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || loom_core::mcp_hub::hub_delete_server(&name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn hub_diff() -> Result<Vec<loom_core::mcp_hub::HubServerDiff>, String> {
    tauri::async_runtime::spawn_blocking(loom_core::mcp_hub::hub_diff)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn hub_sync(
    agent: Option<String>,
    server: Option<String>,
    force: bool,
) -> Result<loom_core::mcp_hub::HubSyncReport, String> {
    // 扇出同步读写多个 Agent 配置文件，走阻塞线程池。
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::mcp_hub::hub_sync_filtered(agent.as_deref(), server.as_deref(), force)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn hub_probe_entry(name: Option<String>) -> Result<loom_core::mcp::McpProbeResult, String> {
    let name = name.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || loom_core::mcp_hub::hub_probe_server(&name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn hub_collect() -> Result<loom_core::mcp_hub::HubCollectReport, String> {
    // 收集扫描全部 Agent 配置并写 hub/台账（spec 093-087f），走阻塞线程池。
    tauri::async_runtime::spawn_blocking(loom_core::mcp_hub::hub_collect)
        .await
        .map_err(|e| e.to_string())?
}

// ---- MCP 商店 (registry, spec 106) ----

#[tauri::command]
async fn mcp_registry_get_settings() -> Result<loom_core::mcp_registry::RegistrySettings, String> {
    tauri::async_runtime::spawn_blocking(loom_core::mcp_registry::load_settings)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mcp_registry_save_settings(
    settings: loom_core::mcp_registry::RegistrySettings,
) -> Result<loom_core::mcp_registry::RegistrySettings, String> {
    tauri::async_runtime::spawn_blocking(move || loom_core::mcp_registry::save_settings(&settings))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn mcp_registry_search(
    source: String,
    query: Option<String>,
    cursor: Option<String>,
    limit: Option<u32>,
    custom_url: Option<String>,
) -> Result<loom_core::mcp_registry::RegistryPage, String> {
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::mcp_registry::search_registry(
            &source,
            query.as_deref(),
            cursor.as_deref(),
            limit,
            custom_url.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn mcp_registry_refresh_runtimes() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| loom_core::mcp_registry::get_or_detect_runtimes(true))
        .await
        .map_err(|e| e.to_string())
}

// ---- Skill 可视化（spec 090-087c）----

#[tauri::command]
async fn skills_overview() -> Result<Vec<loom_core::skill_console::AgentSkillStatus>, String> {
    tauri::async_runtime::spawn_blocking(loom_core::skill_console::skills_overview)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(non_snake_case)]
async fn skill_set_enabled(agent: Option<String>, name: Option<String>, enabled: bool) -> Result<String, String> {
    let agent = agent.unwrap_or_default();
    let name = name.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || loom_core::skill_console::set_skill_enabled(&agent, &name, enabled))
        .await
        .map_err(|e| e.to_string())?
}

// ---- Skill 中转站（hub）（spec 095-087h）----

#[tauri::command]
async fn skill_hub_overview() -> Result<loom_core::skill_hub::SkillHubOverview, String> {
    tauri::async_runtime::spawn_blocking(loom_core::skill_hub::skill_hub_overview)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn skill_hub_upsert(
    name: Option<String>,
    description: Option<String>,
    body: Option<String>,
    targets: Option<Vec<String>>,
    enabled: bool,
    from_dir: Option<String>,
) -> Result<String, String> {
    let name = name.unwrap_or_default();
    let targets = targets.unwrap_or_else(|| vec!["all".to_string()]);
    let cleaned_from = from_dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from);
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::skill_hub::skill_hub_upsert(
            &name,
            description.as_deref(),
            body.as_deref(),
            cleaned_from.as_deref(),
            targets,
            enabled,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn skill_inspect_dir(
    dir_path: String,
) -> Result<loom_core::skill_console::SkillInspectDetail, String> {
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::skill_console::inspect_skill_dir(std::path::Path::new(&dir_path))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn skill_hub_delete(name: Option<String>) -> Result<bool, String> {
    let name = name.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || loom_core::skill_hub::skill_hub_delete(&name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn skill_hub_diff() -> Result<Vec<loom_core::mcp_hub::HubServerDiff>, String> {
    tauri::async_runtime::spawn_blocking(loom_core::skill_hub::skill_hub_diff)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn skill_hub_sync(
    agent: Option<String>,
    skill: Option<String>,
    force: bool,
) -> Result<loom_core::mcp_hub::HubSyncReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::skill_hub::skill_hub_sync_filtered(agent.as_deref(), skill.as_deref(), force)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn skill_hub_collect() -> Result<loom_core::mcp_hub::HubCollectReport, String> {
    tauri::async_runtime::spawn_blocking(loom_core::skill_hub::skill_hub_collect)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn skill_hub_set_group(names: Vec<String>, group: Option<String>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::skill_hub::skill_hub_set_group(&names, group.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn skill_hub_rename_group(old_group: String, new_group: Option<String>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::skill_hub::skill_hub_rename_group(&old_group, new_group.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn skill_hub_set_enabled_batch(names: Vec<String>, enabled: bool) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::skill_hub::skill_hub_set_enabled_batch(&names, enabled)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ─── Plugin 中转站 (plugin_hub, spec 107) ──────────────────────────

#[tauri::command]
async fn plugin_hub_overview() -> Result<loom_core::plugin_hub::PluginHubOverview, String> {
    tauri::async_runtime::spawn_blocking(loom_core::plugin_hub::plugin_hub_overview)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn plugin_hub_get(name: Option<String>) -> Result<loom_core::plugin_hub::HubPlugin, String> {
    let name = name.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || loom_core::plugin_hub::plugin_hub_get(&name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn plugin_hub_upsert(
    name: Option<String>,
    plugin: Option<loom_core::plugin_hub::HubPlugin>,
) -> Result<(), String> {
    let name = name.unwrap_or_default();
    let plugin = plugin.ok_or_else(|| "missing plugin".to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::plugin_hub::plugin_hub_upsert(&name, plugin).map(|_| ())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn plugin_hub_delete(
    name: Option<String>,
    purgeExclusive: Option<bool>,
) -> Result<loom_core::plugin_hub::PluginDeleteReport, String> {
    let name = name.unwrap_or_default();
    let purge = purgeExclusive.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::plugin_hub::plugin_hub_delete(&name, purge)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn plugin_hub_import_dir(
    dir: Option<String>,
    name: Option<String>,
    targets: Option<Vec<String>>,
    enabled: Option<bool>,
) -> Result<loom_core::plugin_hub::PluginImportReport, String> {
    let dir = dir.ok_or_else(|| "missing directory path".to_string())?;
    let targets = targets.unwrap_or_else(|| vec!["all".to_string()]);
    let enabled = enabled.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::plugin_hub::plugin_hub_import_dir(
            std::path::Path::new(&dir),
            name.as_deref(),
            targets,
            enabled,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn plugin_hub_diff() -> Result<Vec<loom_core::mcp_hub::HubServerDiff>, String> {
    tauri::async_runtime::spawn_blocking(loom_core::plugin_hub::plugin_hub_diff)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn plugin_hub_sync(
    agent: Option<String>,
    plugin: Option<String>,
    force: bool,
) -> Result<loom_core::plugin_hub::PluginSyncReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::plugin_hub::plugin_hub_sync_filtered(
            agent.as_deref(),
            plugin.as_deref(),
            force,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------
// Automations 中转站与进程内调度（spec 086）
// ---------------------------------------------------------------------------

#[tauri::command]
async fn automation_hub_overview(
) -> Result<loom_core::automation_hub::AutomationHubOverview, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let running = automation_scheduler::running_rule_ids();
        loom_core::automation_hub::build_overview(&running)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn automation_upsert(
    app: tauri::AppHandle,
    input: loom_core::automation_hub::AutomationRuleInput,
) -> Result<loom_core::automation_hub::AutomationRule, String> {
    let is_create = input
        .id
        .as_deref()
        .map(|s| s.trim().is_empty())
        .unwrap_or(true);
    let saved = tauri::async_runtime::spawn_blocking(move || {
        if is_create {
            loom_core::automation_hub::create_rule(input)
        } else {
            loom_core::automation_hub::upsert_rule(input)
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    automation_scheduler::emit_changed(&app);
    Ok(saved)
}

#[tauri::command]
#[allow(non_snake_case)]
async fn automation_delete(
    app: tauri::AppHandle,
    id: String,
    purgeRuns: bool,
) -> Result<bool, String> {
    automation_scheduler::cancel_rule_run(&id);
    let removed = tauri::async_runtime::spawn_blocking(move || {
        loom_core::automation_hub::delete_rule(&id, purgeRuns)
    })
    .await
    .map_err(|e| e.to_string())??;
    automation_scheduler::emit_changed(&app);
    Ok(removed)
}

#[tauri::command]
async fn automation_set_enabled(
    app: tauri::AppHandle,
    id: String,
    enabled: bool,
) -> Result<loom_core::automation_hub::AutomationRule, String> {
    let saved = tauri::async_runtime::spawn_blocking(move || {
        loom_core::automation_hub::set_rule_enabled(&id, enabled)
    })
    .await
    .map_err(|e| e.to_string())??;
    automation_scheduler::emit_changed(&app);
    Ok(saved)
}

#[tauri::command]
async fn automation_reorder(app: tauri::AppHandle, ids: Vec<String>) -> Result<(), String> {
    let changed = tauri::async_runtime::spawn_blocking(move || loom_core::automation_hub::reorder_rules(ids))
        .await
        .map_err(|e| e.to_string())??;
    if changed {
        automation_scheduler::emit_changed(&app);
    }
    Ok(())
}

#[tauri::command]
async fn automation_set_global_paused(
    app: tauri::AppHandle,
    paused: bool,
) -> Result<bool, String> {
    let state = tauri::async_runtime::spawn_blocking(move || {
        loom_core::automation_hub::set_global_paused(paused)
    })
    .await
    .map_err(|e| e.to_string())??;
    automation_scheduler::emit_changed(&app);
    Ok(state)
}

#[tauri::command]
async fn automation_set_feature_enabled(
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<bool, String> {
    let state = tauri::async_runtime::spawn_blocking(move || {
        loom_core::automation_hub::set_feature_enabled(enabled)
    })
    .await
    .map_err(|e| e.to_string())??;
    automation_scheduler::emit_changed(&app);
    Ok(state)
}

#[tauri::command]
async fn automation_run_now(app: tauri::AppHandle, id: String) -> Result<bool, String> {
    let rule = tauri::async_runtime::spawn_blocking(move || {
        loom_core::automation_hub::get_rule(&id)
    })
    .await
    .map_err(|e| e.to_string())??;
    automation_scheduler::trigger_rule_async(app, rule, "manual")
}

#[tauri::command]
fn automation_cancel_run(app: tauri::AppHandle, id: String) -> bool {
    let cancelled = automation_scheduler::cancel_rule_run(&id);
    if cancelled {
        automation_scheduler::emit_changed(&app);
    }
    cancelled
}

#[tauri::command]
async fn automation_list_runs(
    id: String,
) -> Result<Vec<loom_core::automation_hub::AutomationRun>, String> {
    tauri::async_runtime::spawn_blocking(move || loom_core::automation_hub::load_runs(&id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
async fn automation_read_artifact(
    id: String,
    runId: Option<String>,
) -> Result<loom_core::automation_hub::AutomationArtifactView, String> {
    tauri::async_runtime::spawn_blocking(move || {
        loom_core::automation_hub::read_run_artifact(&id, runId.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn ui_plugin_list() -> Result<Vec<loom_core::ui_plugins::UiPluginView>, String> {
    loom_core::ui_plugins::list_ui_plugins()
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_create(
    app_handle: tauri::AppHandle,
    id: String,
    name: String,
    description: Option<String>,
    dataRoots: Option<Vec<String>>,
    projectIds: Option<Vec<String>>,
    permissions: Option<Vec<String>>,
    projectId: Option<String>,
) -> Result<loom_core::ui_plugins::UiPluginView, String> {
    let view = loom_core::ui_plugins::create_ui_plugin_for(
        &id,
        &name,
        description,
        dataRoots.unwrap_or_default(),
        projectIds.unwrap_or_default(),
        permissions.unwrap_or_default(),
        projectId.as_deref(),
    )?;
    let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
    ui_plugins_watch::sync_data_root_watches(app_handle);
    Ok(view)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_update(
    app_handle: tauri::AppHandle,
    id: String,
    name: String,
    description: Option<String>,
    entry: Option<String>,
    dataRoots: Option<Vec<String>>,
    projectIds: Option<Vec<String>>,
    permissions: Option<Vec<String>>,
    projectId: Option<String>,
) -> Result<loom_core::ui_plugins::UiPluginView, String> {
    let view = loom_core::ui_plugins::update_ui_plugin_for(
        &id,
        &name,
        description,
        entry,
        dataRoots.unwrap_or_default(),
        projectIds.unwrap_or_default(),
        permissions,
        projectId.as_deref(),
    )?;
    let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
    ui_plugins_watch::sync_data_root_watches(app_handle);
    Ok(view)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_delete(
    app_handle: tauri::AppHandle,
    id: String,
    projectId: Option<String>,
) -> Result<(), String> {
    ui_plugins_runtime::cleanup_plugin(&id, projectId.as_deref());
    loom_core::ui_plugins::delete_ui_plugin_for(&id, projectId.as_deref())?;
    let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
    ui_plugins_watch::sync_data_root_watches(app_handle);
    Ok(())
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_open_url(id: String, url: String, projectId: Option<String>) -> Result<(), String> {
    loom_core::ui_plugins::require_ui_plugin_permission_for(&id, projectId.as_deref(), "openUrl")?;
    let safe_url = loom_core::ui_plugins::validate_open_url(&url)?;
    spawn_system_open_url(&safe_url)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_kv_get(
    id: String,
    key: String,
    projectId: Option<String>,
) -> Result<Option<serde_json::Value>, String> {
    loom_core::ui_plugins::kv_get_for(&id, projectId.as_deref(), &key)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_kv_set(
    id: String,
    key: String,
    value: serde_json::Value,
    projectId: Option<String>,
) -> Result<(), String> {
    loom_core::ui_plugins::kv_set_for(&id, projectId.as_deref(), &key, value)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_kv_delete(
    id: String,
    key: String,
    projectId: Option<String>,
) -> Result<bool, String> {
    loom_core::ui_plugins::kv_delete_for(&id, projectId.as_deref(), &key)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_kv_keys(id: String, projectId: Option<String>) -> Result<Vec<String>, String> {
    loom_core::ui_plugins::kv_keys_for(&id, projectId.as_deref())
}

#[tauri::command]
#[allow(non_snake_case)]
async fn ui_plugin_http_request(
    id: String,
    options: ui_plugins_runtime::UiPluginHttpOptions,
    projectId: Option<String>,
) -> Result<ui_plugins_runtime::UiPluginHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ui_plugins_runtime::http_request(&id, projectId.as_deref(), options)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_http_stream(
    app_handle: tauri::AppHandle,
    id: String,
    options: ui_plugins_runtime::UiPluginHttpOptions,
    projectId: Option<String>,
) -> Result<ui_plugins_runtime::UiPluginHttpStreamStart, String> {
    ui_plugins_runtime::http_stream(app_handle, &id, projectId.as_deref(), options)
}

#[tauri::command]
#[allow(non_snake_case)]
async fn ui_plugin_download_to_file(
    app_handle: tauri::AppHandle,
    id: String,
    options: ui_plugins_runtime::UiPluginDownloadOptions,
    projectId: Option<String>,
) -> Result<ui_plugins_runtime::UiPluginDownloadResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ui_plugins_runtime::download_to_file(app_handle, &id, projectId.as_deref(), options)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_abort_request(
    id: String,
    requestId: String,
    projectId: Option<String>,
) -> Result<bool, String> {
    ui_plugins_runtime::abort_request(&id, projectId.as_deref(), &requestId)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_clear_cookies(
    id: String,
    domain: Option<String>,
    projectId: Option<String>,
) -> Result<usize, String> {
    loom_core::ui_plugins::clear_cookies_for(&id, projectId.as_deref(), domain.as_deref())
}

#[tauri::command]
#[allow(non_snake_case)]
async fn ui_plugin_exec(
    id: String,
    options: ui_plugins_runtime::UiPluginExecOptions,
    projectId: Option<String>,
) -> Result<ui_plugins_runtime::UiPluginExecResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        ui_plugins_runtime::exec_command(&id, projectId.as_deref(), options)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_spawn(
    app_handle: tauri::AppHandle,
    id: String,
    options: ui_plugins_runtime::UiPluginSpawnOptions,
    projectId: Option<String>,
) -> Result<ui_plugins_runtime::UiPluginProcessInfo, String> {
    ui_plugins_runtime::spawn_process(app_handle, &id, projectId.as_deref(), options)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_kill_process(
    id: String,
    procId: String,
    projectId: Option<String>,
) -> Result<bool, String> {
    ui_plugins_runtime::kill_process(&id, projectId.as_deref(), &procId)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_list_processes(
    id: String,
    projectId: Option<String>,
) -> Result<Vec<ui_plugins_runtime::UiPluginProcessInfo>, String> {
    Ok(ui_plugins_runtime::list_processes(&id, projectId.as_deref()))
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_cleanup(id: String, projectId: Option<String>) -> Result<(), String> {
    ui_plugins_runtime::cleanup_plugin(&id, projectId.as_deref());
    Ok(())
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_read_data(
    id: String,
    path: String,
    projectId: Option<String>,
) -> Result<loom_core::ui_plugins::UiPluginDataRead, String> {
    loom_core::ui_plugins::read_ui_plugin_data_for(&id, projectId.as_deref(), &path)
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_write_data(
    id: String,
    path: String,
    content: String,
    expectedMtimeMs: Option<u64>,
    projectId: Option<String>,
) -> Result<loom_core::ui_plugins::UiPluginDataWrite, String> {
    loom_core::ui_plugins::write_ui_plugin_data_for(
        &id,
        projectId.as_deref(),
        &path,
        &content,
        expectedMtimeMs,
    )
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_list_dir(
    id: String,
    path: Option<String>,
    projectId: Option<String>,
) -> Result<Vec<loom_core::ui_plugins::UiPluginDirEntry>, String> {
    loom_core::ui_plugins::list_ui_plugin_dir_for(&id, projectId.as_deref(), path.as_deref())
}

#[tauri::command]
fn ui_plugin_watch_sync(app_handle: tauri::AppHandle) -> Result<(), String> {
    ui_plugins_watch::sync_data_root_watches(app_handle);
    Ok(())
}

#[tauri::command]
#[allow(non_snake_case)]
fn ui_plugin_open_dir(id: String, projectId: Option<String>) -> Result<(), String> {
    let view = loom_core::ui_plugins::get_ui_plugin_for(&id, projectId.as_deref())?;
    let target = std::path::PathBuf::from(&view.dir_path);
    if !target.is_dir() {
        return Err("插件目录不存在".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn decode_percent_uri(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h1), Some(h2)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h1 << 4) | h2) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn handle_loom_plugin_protocol(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let raw_path = request.uri().path().trim_start_matches('/');
    let decoded = decode_percent_uri(raw_path);
    let asset_res = if let Some(rest) = decoded.strip_prefix("__project/") {
        let mut parts = rest.splitn(3, '/');
        let project_id = parts.next().unwrap_or("");
        let plugin_id = parts.next().unwrap_or("");
        let rel_path = parts.next().unwrap_or("");
        loom_core::ui_plugins::read_ui_plugin_asset_for(plugin_id, Some(project_id), rel_path)
    } else {
        let mut parts = decoded.splitn(2, '/');
        let plugin_id = parts.next().unwrap_or("");
        let rel_path = parts.next().unwrap_or("");
        loom_core::ui_plugins::read_ui_plugin_asset_for(plugin_id, None, rel_path)
    };

    match asset_res {
        Ok((body, mime)) => tauri::http::Response::builder()
            .status(200)
            .header("Content-Type", mime)
            .header("Cache-Control", "no-store")
            .header("Access-Control-Allow-Origin", "*")
            .body(body)
            .unwrap_or_else(|_| {
                tauri::http::Response::builder()
                    .status(500)
                    .body(b"Failed to build response".to_vec())
                    .unwrap()
            }),
        Err(err) => tauri::http::Response::builder()
            .status(404)
            .header("Content-Type", "text/plain; charset=utf-8")
            .header("Cache-Control", "no-store")
            .header("Access-Control-Allow-Origin", "*")
            .body(err.into_bytes())
            .unwrap_or_else(|_| {
                tauri::http::Response::builder()
                    .status(404)
                    .body(Vec::new())
                    .unwrap()
            }),
    }
}

#[tauri::command]
#[allow(non_snake_case)]
fn automation_open_run_dir(id: String, runId: Option<String>) -> Result<(), String> {
    let art = loom_core::automation_hub::read_run_artifact(&id, runId.as_deref())?;
    let target = std::path::PathBuf::from(&art.run_dir);
    let root = loom_core::automation_hub::runs_root_dir(&id)?;
    if !target.starts_with(&root) || !target.is_dir() {
        return Err("运行产物目录不存在或超出受控范围".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Watch loom.json for external changes (e.g. the `loom` CLI adding/removing
/// templates) and emit a `config-changed` event so the frontend can refresh
/// the derive panel in real time. Uses OS-level file events (notify), no polling.
fn spawn_config_watcher(app_handle: tauri::AppHandle) {
    use notify::{RecommendedWatcher, RecursiveMode, Watcher};

    let config_path = cstore::get_config_path();
    let (dir, file_name) = match (config_path.parent(), config_path.file_name()) {
        (Some(d), Some(n)) => (d.to_path_buf(), n.to_string_lossy().into_owned()),
        _ => return,
    };

    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut watcher = match RecommendedWatcher::new(tx, notify::Config::default()) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("[ConfigWatcher] failed to create watcher: {}", e);
                return;
            }
        };
        if let Err(e) = watcher.watch(&dir, RecursiveMode::NonRecursive) {
            eprintln!("[ConfigWatcher] failed to watch {:?}: {}", dir, e);
            return;
        }
        println!("[ConfigWatcher] watching {:?} for changes", dir);
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(10);
        while let Ok(ev) = rx.recv() {
            let is_target = match ev {
                Ok(event) => event.paths.iter().any(|p| {
                    p.file_name()
                        .map(|n| n.to_string_lossy() == file_name.as_str())
                        .unwrap_or(false)
                }),
                Err(_) => false,
            };
            if !is_target {
                continue;
            }
            // 排空 channel 中紧随而来的突发重复事件，防止写操作触发事件洪泛
            std::thread::sleep(std::time::Duration::from_millis(150));
            while rx.try_recv().is_ok() {}

            if last_emit.elapsed() >= std::time::Duration::from_millis(500) {
                last_emit = std::time::Instant::now();
                if let Ok(lang) = cstore::get_language() {
                    update_tray_menu_language(&app_handle, &lang);
                }
                use tauri::Emitter;
                if let Err(e) = app_handle.emit("config-changed", ()) {
                    eprintln!("[ConfigWatcher] failed to emit config-changed: {}", e);
                }
            }
        }
    });
}

/// 监听 `~/.loom` 目录中中转站台账、配置与 `skills/` 目录变更，推送 `hub-changed` 事件
/// 以便控制台右侧管理面板在左侧终端执行 `loom mcp-hub` / `loom skill-hub` 后无感实时刷新。
fn spawn_loom_hub_watcher(app_handle: tauri::AppHandle) {
    use notify::{RecommendedWatcher, RecursiveMode, Watcher};

    let Some(hub_dir) = cli_install::loom_home_dir() else {
        return;
    };
    let _ = std::fs::create_dir_all(&hub_dir);
    let skills_root = hub_dir.join("skills");
    let automations_root = hub_dir.join("automations");
    let ui_plugins_root = hub_dir.join(loom_core::ui_plugins::UI_PLUGINS_DIR_NAME);
    let _ = std::fs::create_dir_all(&ui_plugins_root);

    std::thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut watcher = match RecommendedWatcher::new(tx, notify::Config::default()) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("[HubWatcher] failed to create watcher: {}", e);
                return;
            }
        };
        if let Err(e) = watcher.watch(&hub_dir, RecursiveMode::Recursive) {
            eprintln!("[HubWatcher] failed to watch {:?}: {}", hub_dir, e);
            return;
        }
        let mut last_hub_emit = std::time::Instant::now() - std::time::Duration::from_secs(10);
        let mut last_auto_emit = std::time::Instant::now() - std::time::Duration::from_secs(10);
        let record_ui_plugin_event =
            |p: &std::path::Path,
             ids: &mut std::collections::BTreeSet<String>,
             manifest_hit: &mut bool,
             asset_hit: &mut bool,
             data_paths: &mut std::collections::BTreeSet<String>| {
                if !p.starts_with(&ui_plugins_root) {
                    return;
                }
                let Ok(rel) = p.strip_prefix(&ui_plugins_root) else {
                    return;
                };
                let mut comps = rel.components();
                let Some(std::path::Component::Normal(plugin_seg)) = comps.next() else {
                    *manifest_hit = true;
                    return;
                };
                let plugin_id = plugin_seg.to_string_lossy().to_string();
                if plugin_id.starts_with('.') {
                    return;
                }
                ids.insert(plugin_id);
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if comps.next().is_none()
                    || name == loom_core::ui_plugins::UI_PLUGIN_MANIFEST_FILE
                {
                    *manifest_hit = true;
                } else if ui_plugins_watch::is_plugin_data_file(p) {
                    let s = p.to_string_lossy().to_string();
                    #[cfg(target_os = "windows")]
                    let s = s.strip_prefix(r"\\?\").unwrap_or(&s).to_string();
                    data_paths.insert(s);
                } else {
                    *asset_hit = true;
                }
            };
        while let Ok(ev) = rx.recv() {
            let (mut hub_hit, mut auto_hit) = (false, false);
            let mut ui_plugin_ids: std::collections::BTreeSet<String> =
                std::collections::BTreeSet::new();
            let mut ui_manifest_hit = false;
            let mut ui_asset_hit = false;
            let mut ui_data_paths: std::collections::BTreeSet<String> =
                std::collections::BTreeSet::new();
            if let Ok(event) = ev {
                for p in &event.paths {
                    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    if name.ends_with(".tmp") || name.starts_with(".loom_tmp_") {
                        continue;
                    }
                    let is_hub_file = p.parent() == Some(hub_dir.as_path())
                        && matches!(
                            name,
                            "mcp.json" | "mcp-ledger.json" | "skill-hub.json" | "skill-ledger.json" | "plugins.json"
                        );
                    if is_hub_file || p.starts_with(&skills_root) {
                        hub_hit = true;
                    }
                    let is_auto_file = p.parent() == Some(hub_dir.as_path()) && name == "automations.json";
                    if is_auto_file || p.starts_with(&automations_root) {
                        auto_hit = true;
                    }
                    record_ui_plugin_event(
                        p,
                        &mut ui_plugin_ids,
                        &mut ui_manifest_hit,
                        &mut ui_asset_hit,
                        &mut ui_data_paths,
                    );
                }
            }
            let ui_hit = ui_manifest_hit || ui_asset_hit || !ui_data_paths.is_empty();
            if !hub_hit && !auto_hit && !ui_hit {
                continue;
            }
            std::thread::sleep(std::time::Duration::from_millis(200));
            while let Ok(extra) = rx.try_recv() {
                if let Ok(event) = extra {
                    for p in &event.paths {
                        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                        if name.ends_with(".tmp") || name.starts_with(".loom_tmp_") {
                            continue;
                        }
                        if (p.parent() == Some(hub_dir.as_path())
                            && matches!(
                                name,
                                "mcp.json" | "mcp-ledger.json" | "skill-hub.json" | "skill-ledger.json" | "plugins.json"
                            ))
                            || p.starts_with(&skills_root)
                        {
                            hub_hit = true;
                        }
                        if (p.parent() == Some(hub_dir.as_path()) && name == "automations.json")
                            || p.starts_with(&automations_root)
                        {
                            auto_hit = true;
                        }
                        record_ui_plugin_event(
                            p,
                            &mut ui_plugin_ids,
                            &mut ui_manifest_hit,
                            &mut ui_asset_hit,
                            &mut ui_data_paths,
                        );
                    }
                }
            }
            use tauri::Emitter;
            if hub_hit && last_hub_emit.elapsed() >= std::time::Duration::from_millis(400) {
                last_hub_emit = std::time::Instant::now();
                let _ = app_handle.emit("hub-changed", ());
            }
            if auto_hit && last_auto_emit.elapsed() >= std::time::Duration::from_millis(400) {
                last_auto_emit = std::time::Instant::now();
                let _ = app_handle.emit(automation_scheduler::AUTOMATIONS_CHANGED_EVENT, ());
            }
            if ui_manifest_hit || ui_asset_hit || !ui_data_paths.is_empty() {
                if ui_manifest_hit {
                    ui_plugins_watch::sync_data_root_watches(app_handle.clone());
                    let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
                }
                let payload = ui_plugins_watch::UiPluginsChangedPayload {
                    plugin_ids: ui_plugin_ids.into_iter().collect(),
                    project_id: None,
                    manifest_changed: ui_manifest_hit,
                    asset_changed: ui_asset_hit,
                    data_paths: ui_data_paths.into_iter().collect(),
                };
                let _ = app_handle.emit(ui_plugins_watch::UI_PLUGINS_CHANGED_EVENT, payload);
            }
        }
    });
}

fn normalize_path_for_compare(path: &std::path::Path) -> String {
    let raw = std::fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .to_string();
    #[cfg(target_os = "windows")]
    {
        raw.replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        raw.trim_end_matches('/').to_string()
    }
}

fn should_strip_dev_inherited_path(val: &std::ffi::OsStr, blocked: &[std::path::PathBuf]) -> bool {
    if val.is_empty() {
        return false;
    }
    let candidate = normalize_path_for_compare(std::path::Path::new(val));
    blocked
        .iter()
        .any(|p| normalize_path_for_compare(p) == candidate)
}

#[cfg(debug_assertions)]
fn sanitize_dev_inherited_env() {
    if std::env::var_os("TAURI_TEST_CMD").is_some() {
        return;
    }
    let release_configs = cstore::get_release_config_paths();
    if let Some(val) = std::env::var_os("LOOM_CONFIG_PATH") {
        if should_strip_dev_inherited_path(&val, &release_configs) {
            eprintln!(
                "[Startup] ignoring inherited Release LOOM_CONFIG_PATH in dev build: {}",
                val.to_string_lossy()
            );
            std::env::remove_var("LOOM_CONFIG_PATH");
        }
    }
    if let Some(release_home) = loom_core::cli_install::loom_release_home_dir() {
        if let Some(val) = std::env::var_os("LOOM_HOME_DIR") {
            if should_strip_dev_inherited_path(&val, &[release_home]) {
                eprintln!(
                    "[Startup] ignoring inherited Release LOOM_HOME_DIR in dev build: {}",
                    val.to_string_lossy()
                );
                std::env::remove_var("LOOM_HOME_DIR");
            }
        }
    }
}

fn main() {
    #[cfg(debug_assertions)]
    sanitize_dev_inherited_env();
    #[cfg(all(debug_assertions, target_os = "windows"))]
    {
        if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
            if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
                let dev_udd = std::path::PathBuf::from(local_app_data)
                    .join("com.loom.app.dev")
                    .join("EBWebView");
                let _ = std::fs::create_dir_all(&dev_udd);
                std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dev_udd);
            }
        }
    }

    crash_shield::install();

    // 必须在任何窗口与通知创建之前注册 AUMID，否则系统通知会挂到 PowerShell 名下，
    // 点击通知无法唤醒 Loom（开发环境下 tauri-plugin-notification 会刻意跳过 app_id）。
    notification::ensure_aumid_registered();
    PROCESS_START.get_or_init(std::time::Instant::now);
    eprintln!("[Startup] process created t=+0ms ({})", if cfg!(debug_assertions) { "debug build" } else { "release build" });

    #[cfg(target_os = "windows")]
    pty::init_process_session_job();
    eprintln!("[Startup] process session job ready t=+{}ms", startup_elapsed_ms());


    if let Ok(cmd) = std::env::var("TAURI_TEST_CMD") {
        let args_json = std::env::var("TAURI_TEST_ARGS").unwrap_or_else(|_| "{}".to_string());
        let res = execute_test_command(&cmd, &args_json);
        match res {
            Ok(output) => {
                println!("{}", output);
                std::process::exit(0);
            }
            Err(err) => {
                eprintln!("{}", err);
                std::process::exit(1);
            }
        }
    }

    let builder = tauri::Builder::default()
        .register_uri_scheme_protocol("loom-plugin", |_ctx, request| {
            handle_loom_plugin_protocol(request)
        })
        .on_page_load(|_webview, payload| {
            println!(
                "[Startup] webview page load {:?} t=+{}ms url={}",
                payload.event(),
                startup_elapsed_ms(),
                payload.url()
            );
        })
        .manage(pty::PtyState::default());

    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    #[cfg(target_os = "windows")]
    let builder = builder.plugin(
        tauri_plugin_global_shortcut::Builder::new()
            .with_handler(|app, _shortcut, event| {
                if event.state == ShortcutState::Pressed {
                    if let Some(window) = app.get_webview_window("main") {
                        let visible = window.is_visible().unwrap_or(false);
                        println!("[Hotkey] Alt+Space pressed, window visible={}", visible);
                        if visible {
                            let _ = window.hide();
                        } else {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    } else {
                        println!("[Hotkey] Alt+Space pressed but main window not found");
                    }
                }
            })
            .build(),
    );

    builder
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            println!("[Startup] setup begin (window state restore, tray, plugins) t=+{}ms", startup_elapsed_ms());
            if let Some(window) = app.get_webview_window("main") {
                if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
                    println!("[Startup] initial window: pos=({},{}), size=({}x{}), visible={}",
                        pos.x, pos.y, size.width, size.height,
                        window.is_visible().unwrap_or(false));
                }
                let state_path = get_window_state_path();
                let has_state = state_path.exists()
                    && std::fs::read_to_string(&state_path)
                        .ok()
                        .and_then(|c| serde_json::from_str::<serde_json::Value>(&c).ok())
                        .is_some();
                if has_state {
                    let content = std::fs::read_to_string(&state_path).unwrap();
                    #[derive(serde::Deserialize)]
                    struct WinState {
                        x: i32,
                        y: i32,
                        width: u32,
                        height: u32,
                        #[serde(default)]
                        maximized: bool,
                        #[serde(default)]
                        fullscreen: bool,
                    }
                    if let Ok(state) = serde_json::from_str::<WinState>(&content) {
                        let w = std::cmp::max(state.width, MIN_WINDOW_WIDTH);
                        let h = std::cmp::max(state.height, MIN_WINDOW_HEIGHT);
                        let _ =
                            window.set_size(tauri::PhysicalSize::new(w, h));
                        let sane_x = if state.x < -10000 || state.x > 10000 { 0 } else { state.x };
                        let sane_y = if state.y < -10000 || state.y > 10000 { 0 } else { state.y };
                        let _ = window.set_position(tauri::PhysicalPosition::new(sane_x, sane_y));

                        if state.fullscreen {
                            let _ = window.set_fullscreen(true);
                        } else if state.maximized {
                            let _ = window.maximize();
                        }
                    }
                } else {
                    if let Some(monitor) = window.current_monitor().unwrap_or(None) {
                        let size = monitor.size();
                        let w = (size.width as f64 * 0.625) as u32;
                        let h = (size.height as f64 * 0.764) as u32;
                        let _ = window.set_size(tauri::PhysicalSize::new(w, h));
                    }
                    let _ = window.center();
                }

                if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
                    println!("[Startup] window restored: pos=({},{}), size=({}x{}), maximized={}, fullscreen={}",
                        pos.x, pos.y, size.width, size.height,
                        window.is_maximized().unwrap_or(false),
                        window.is_fullscreen().unwrap_or(false));
                }

                let initial_material = cstore::get_window_material()
                    .unwrap_or_else(|_| cstore::default_window_material());
                let initial_theme = cstore::get_theme()
                    .unwrap_or_else(|_| "gray".to_string());
                apply_window_material(&window, &initial_material, &initial_theme);
            }

            #[cfg(target_os = "windows")]
            {
                let _ = app.global_shortcut().register("Alt+Space");
            }

            std::thread::spawn(|| {
                let _ = cstore::sync_running_processes();
                let _ = inject_loom_skills();
                let _ = loom_core::skill_hub::migrate_legacy_global_skills();
                // dev 环境不注入 CLI（未内嵌字节），仅发布版安装时自动注入并比对版本
                #[cfg(not(debug_assertions))]
                match cli_install::install_loom_cli(LOOM_CLI_BYTES, env!("CARGO_PKG_VERSION")) {
                    Ok(status) => {
                        println!("[CliInstall] loom CLI 已就绪: version={}, path={}", status.version, status.cli_path);
                    }
                    Err(e) => {
                        eprintln!("[CliInstall] 安装失败: {}", e);
                    }
                }
            });

            // Watch loom.json for external changes (e.g. the `loom` CLI adding or
            // removing templates) so the derive panel refreshes in real time.
            spawn_config_watcher(app.handle().clone());
            spawn_loom_hub_watcher(app.handle().clone());
            ui_plugins_watch::sync_data_root_watches(app.handle().clone());
            let _ = loom_core::ui_plugins::sync_project_ui_plugin_pointers();
            automation_scheduler::start_scheduler(app.handle().clone());

            // Restore autostart setting from config after version update
            // The OS registry entry may be cleared during app update, but our config preserves the user's preference.
            if let Ok(desired) = cstore::get_autostart_enabled() {
                if desired {
                    let autostart_manager = app.autolaunch();
                    let _ = autostart_manager.enable();
                }
            }

            let initial_lang = cstore::get_language().unwrap_or_else(|_| cstore::default_language());
            let normalized_lang = normalize_tray_language(&initial_lang);
            // 同步后端进程级语言，使后端错误文案与界面语言一致。
            loom_core::i18n::set_language(Some(loom_core::i18n::Language::parse(
                &initial_lang,
            )));
            let labels = tray_menu_labels(normalized_lang);

            let maximize_item =
                MenuItemBuilder::with_id("maximize", labels.maximize).build(app)?;
            let minimize_item =
                MenuItemBuilder::with_id("minimize", labels.minimize).build(app)?;
            let show_item =
                MenuItemBuilder::with_id("show", labels.show).build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", labels.quit).build(app)?;
            let menu = MenuBuilder::new(app)
                .items(&[&show_item, &maximize_item, &minimize_item, &quit_item])
                .build()?;

            app.manage(TrayMenuState {
                current_lang: Mutex::new(normalized_lang),
                show: show_item,
                maximize: maximize_item,
                minimize: minimize_item,
                quit: quit_item,
            });

            let _tray = TrayIconBuilder::new()
                .icon(
                    Image::from_bytes(include_bytes!("../icons/tray.png"))
                        .expect("Failed to load tray icon"),
                )
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "quit" => {
                        std::process::exit(0);
                    }
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            println!("[Tray] Show menu clicked");
                            let _ = window.show();
                            let _ = window.set_focus();
                        } else {
                            println!("[Tray] Show menu clicked but main window not found");
                        }
                    }
                    "maximize" => {
                        if let Some(window) = app.get_webview_window("main") {
                            if window.is_maximized().unwrap_or(false) {
                                let _ = window.unmaximize();
                            } else {
                                let _ = window.maximize();
                            }
                        }
                    }
                    "minimize" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.minimize();
                        }
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            println!("[Tray] Left click: showing window");
                            let _ = window.show();
                            let _ = window.set_focus();
                        } else {
                            println!("[Tray] Left click: main window not found");
                        }
                    }
                })
                .build(app)?;

            println!("[Startup] setup complete t=+{}ms", startup_elapsed_ms());

            // 若上次 Hermes 服务处于运行状态，自动拉起服务
            hermes::try_autostart_hermes_service(app.handle().clone());

            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Resized(size) => {
                if window.label() == "main" {
                    if window.is_minimized().unwrap_or(false)
                        || size.width == 0
                        || size.height == 0
                    {
                        return;
                    }
                    if let Ok(pos) = window.outer_position() {
                        if pos.x <= -30000 || pos.y <= -30000 {
                            return;
                        }
                    }
                    if !window.is_maximized().unwrap_or(false)
                        && !window.is_fullscreen().unwrap_or(false)
                        && (size.width < MIN_WINDOW_WIDTH || size.height < MIN_WINDOW_HEIGHT)
                    {
                        let new_w = std::cmp::max(size.width, MIN_WINDOW_WIDTH);
                        let new_h = std::cmp::max(size.height, MIN_WINDOW_HEIGHT);
                        let _ = window.set_size(tauri::PhysicalSize::new(new_w, new_h));
                    }
                    save_window_state(window);
                }
            }
            tauri::WindowEvent::Moved(pos) => {
                if window.label() == "main" {
                    if window.is_minimized().unwrap_or(false)
                        || pos.x <= -30000
                        || pos.y <= -30000
                    {
                        return;
                    }
                    save_window_state(window);
                }
            }
            tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "main" => {
                if !window.is_minimized().unwrap_or(false) {
                    if let (Ok(pos), Ok(sz)) = (window.outer_position(), window.outer_size()) {
                        println!("[WindowEvent] CloseRequested: hiding to tray, pos=({},{}), size=({}x{})",
                            pos.x, pos.y, sz.width, sz.height);
                    }
                    save_window_state(window);
                } else {
                    println!("[WindowEvent] CloseRequested while minimized: hiding to tray without overwriting window state");
                }
                api.prevent_close();
                let _ = window.hide();
            }
            tauri::WindowEvent::Destroyed => {
                let label = window.label();
                if let Some(project_id) = label.strip_prefix("project-window-") {
                    use tauri::Emitter;
                    let mut set = get_open_project_windows_set().lock().unwrap();
                    if set.remove(project_id) {
                        let list: Vec<String> = set.iter().cloned().collect();
                        let _ = window.app_handle().emit("open-project-windows-changed", &list);
                        println!("[open_project_window] window destroyed for project {}, remaining: {:?}", project_id, list);
                    }
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            update_ime_position,
            get_cli_tools,
            get_categories,
            import_cli_tool,
            sync_known_agent_tools,
            resolve_or_register_cli_tool,
            scan_path_env,
            scan_directory,
            create_category,
            assign_cli_category,
            set_template_color,
            update_cli_env,
            update_cli_args,
            update_cli_alias,
            create_template,
            get_templates,
            delete_template,
            update_template,
            delete_cli_tool,
            toggle_cli_tool_agent,
            delete_ai_agent,
            delete_category,
            run_cli_template,
            kill_cli_instance,
            get_language,
            set_language,
            get_theme,
            set_theme,
            get_window_material,
            set_window_material,
            get_window_opacity,
            set_window_opacity,
            open_url,
            get_autostart,
            set_autostart,
            get_global_env_vars,
            create_global_env_var,
            update_global_env_var,
            delete_global_env_var,
            update_category,
            smart_classify,
            get_font_family,
            set_font_family,
            get_font_size,
            set_font_size,
            get_terminal_font_size,
            set_terminal_font_size,
            get_terminal_font_family,
            set_terminal_font_family,
            get_terminal_cjk_font_family,
            set_terminal_cjk_font_family,
            get_floating_sidebar_enabled,
            set_floating_sidebar_enabled,
            get_floating_sidebar_position,
            set_floating_sidebar_position,
            get_bottom_panel_mode,
            set_bottom_panel_mode,
            get_bottom_panel_height,
            set_bottom_panel_height,
            get_left_panel_enabled,
            set_left_panel_enabled,
            get_right_panel_enabled,
            set_right_panel_enabled,
            get_top_panel_enabled,
            set_top_panel_enabled,
            get_bottom_panel_enabled,
            set_bottom_panel_enabled,
            get_right_sidebar_width,
            set_right_sidebar_width,
            log_frontend,
            get_projects,
            create_project,
            delete_project,
            rename_project,
            reorder_projects,
            reorder_templates,
            reorder_cli_tools,
            get_project_agents,
            spawn_project_agent,
            get_agent_logs,
            kill_agent_process,
            bring_agent_to_foreground,
            select_directory,
            list_project_files,
            open_file_with_system,
            open_in_manager,
            read_text_file,
            write_text_file,
            delete_file_entry,
            get_project_skills,
            toggle_project_skill,
            import_hub_skill_to_project,
            promote_project_skill_to_hub,
            delete_project_skill,
            scan_project_agent_docs,
            create_project_agent_doc,
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_history,
            pty::pty_close,
            get_skipped_version,
            set_skipped_version,
            get_last_version,
            set_last_version,
            get_whats_new_aggregate,
            get_whats_new_all,
            is_whats_new_forced,
            get_project_column_align,
            set_project_column_align,
            get_update_check_interval,
            set_update_check_interval,
            scan_and_classify_agents,
            get_onboarded_status,
            set_onboarded_status,
            create_agent_templates,
            get_agent_skill_map,
            set_agent_skill_map,
            poll_agent_state,
            reset_agent_idle,
            trigger_inject_loom_skills,
            install_loom_cli,
            get_loom_cli_status,
            get_loom_home_dir,
            get_injected_skill_paths,
            get_loom_skill_version,
            get_agent_discovery_status,
            get_agent_config_path,
            mcp_overview,
            mcp_upsert_entry,
            mcp_delete_entry,
            mcp_set_enabled,
            mcp_probe_entry,
            hub_overview,
            hub_upsert,
            hub_get,
            hub_delete,
            hub_diff,
            hub_sync,
            hub_probe_entry,
            hub_collect,
            mcp_registry_get_settings,
            mcp_registry_save_settings,
            mcp_registry_search,
            mcp_registry_refresh_runtimes,
            skills_overview,
            skill_set_enabled,
            skill_inspect_dir,
            skill_hub_overview,
            skill_hub_upsert,
            skill_hub_delete,
            skill_hub_diff,
            skill_hub_sync,
            skill_hub_collect,
            skill_hub_set_group,
            skill_hub_rename_group,
            skill_hub_set_enabled_batch,
            plugin_hub_overview,
            plugin_hub_get,
            plugin_hub_upsert,
            plugin_hub_delete,
            plugin_hub_import_dir,
            plugin_hub_diff,
            plugin_hub_sync,
            automation_hub_overview,
            automation_upsert,
            automation_delete,
            automation_set_enabled,
            automation_reorder,
            automation_set_global_paused,
            automation_set_feature_enabled,
            automation_run_now,
            automation_cancel_run,
            automation_list_runs,
            automation_read_artifact,
            automation_open_run_dir,
            ui_plugin_list,
            ui_plugin_create,
            ui_plugin_update,
            ui_plugin_delete,
            ui_plugin_read_data,
            ui_plugin_write_data,
            ui_plugin_list_dir,
            ui_plugin_watch_sync,
            ui_plugin_open_dir,
            ui_plugin_open_url,
            ui_plugin_kv_get,
            ui_plugin_kv_set,
            ui_plugin_kv_delete,
            ui_plugin_kv_keys,
            ui_plugin_http_request,
            ui_plugin_http_stream,
            ui_plugin_download_to_file,
            ui_plugin_abort_request,
            ui_plugin_clear_cookies,
            ui_plugin_exec,
            ui_plugin_spawn,
            ui_plugin_kill_process,
            ui_plugin_list_processes,
            ui_plugin_cleanup,
            check_agent_latest_version,
            check_agent_updates,
            get_skipped_agent_versions,
            skip_agent_versions,
            fetch_provider_models,
            configure_opencode_provider,
            configure_mcode_provider,
            configure_agy_provider,
            configure_zcode_provider,
            get_selected_project_id,
            save_selected_project_id,
            get_project_terminals,
            save_project_terminals,
            get_project_layout,
            save_project_layout,
            get_project_terminal_slots,
            save_project_terminal_slots,
            get_project_split_weights,
            save_project_split_weights,
            clear_project_terminals,
            get_project_agent_history,
            save_project_agent_history,
            delete_project_agent_history,
            get_restore_terminals,
            set_restore_terminals,
            get_shell_border_enabled,
            set_shell_border_enabled,
            get_shell_border_color,
            set_shell_border_color,
            get_shell_border_width,
            set_shell_border_width,
            open_project_window,
            get_open_project_windows,
            get_agent_notification_enabled,
            set_agent_notification_enabled,
            get_git_status,
            pull_git_project,
            hermes::get_hermes_config,
            hermes::save_hermes_config,
            hermes::start_hermes_service,
            hermes::stop_hermes_service,
            hermes::get_hermes_status,
            hermes::get_hermes_audit_dir,
            hermes::open_hermes_audit_dir,
            hermes::get_hermes_audit_records
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                ui_plugins_runtime::cleanup_all();
                automation_scheduler::shutdown_all_runs();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn create_test_temp_dir(prefix: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("{}_{}", prefix, std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_read_and_write_text_file() {
        let temp_dir = create_test_temp_dir("loom_file_rw");
        let file_path = temp_dir.join("test.txt");
        let path_str = file_path.to_string_lossy().to_string();

        // 写入文件
        write_text_file(path_str.clone(), "hello loom".to_string()).unwrap();

        // 读取文件
        let content = read_text_file(path_str.clone()).unwrap();
        assert_eq!(content, "hello loom");

        // 读取不存在的文件
        let missing = temp_dir.join("missing.txt").to_string_lossy().to_string();
        let err = read_text_file(missing).unwrap_err();
        assert_eq!(err.code, "file_not_found");
        assert!(err.message.contains("missing.txt"));

        // 写入带不存在父目录的新文件时自动创建父目录
        let nested_file = temp_dir.join("nested").join("dir").join("config.json");
        let nested_path = nested_file.to_string_lossy().to_string();
        write_text_file(nested_path.clone(), "{\"ok\":true}".to_string()).unwrap();
        assert_eq!(read_text_file(nested_path).unwrap(), "{\"ok\":true}");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_read_text_file_with_bom_and_lossy_encoding() {
        let temp_dir = create_test_temp_dir("loom_bom_test");
        let file_path = temp_dir.join("bom_test.txt");

        // 带 UTF-8 BOM 的内容
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice("bom content".as_bytes());
        std::fs::write(&file_path, bytes).unwrap();

        let content = read_text_file(file_path.to_string_lossy().to_string()).unwrap();
        assert_eq!(content, "bom content");

        // 包含无效 UTF-8 字节（如 GBK 字节 0xD6, 0xD0）
        let gbk_file = temp_dir.join("gbk_test.txt");
        std::fs::write(&gbk_file, [0xD6, 0xD0, 0xCE, 0xC4]).unwrap();
        let gbk_content = read_text_file(gbk_file.to_string_lossy().to_string()).unwrap();
        assert!(!gbk_content.is_empty());

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_list_project_files_basic() {
        let temp_dir = create_test_temp_dir("loom_list_test");
        let file1 = temp_dir.join("a.txt");
        let file2 = temp_dir.join("sub");
        std::fs::write(&file1, "file1").unwrap();
        std::fs::create_dir_all(&file2).unwrap();

        let entries = list_project_files(temp_dir.to_string_lossy().to_string()).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries.iter().any(|e| e.name == "a.txt" && !e.is_dir));
        assert!(entries.iter().any(|e| e.name == "sub" && e.is_dir));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_tray_menu_language_labels() {
        assert_eq!(normalize_tray_language("zh"), "zh");
        assert_eq!(normalize_tray_language("zh-CN"), "zh");
        assert_eq!(normalize_tray_language(""), "zh");
        assert_eq!(normalize_tray_language("en"), "en");
        assert_eq!(normalize_tray_language("EN-US"), "en");
        assert_eq!(normalize_tray_language("en_GB"), "en");

        let zh_labels = tray_menu_labels("zh");
        assert_eq!(zh_labels.show, "显示主窗口");
        assert_eq!(zh_labels.maximize, "最大化");
        assert_eq!(zh_labels.minimize, "最小化");
        assert_eq!(zh_labels.quit, "退出");

        let en_labels = tray_menu_labels("en");
        assert_eq!(en_labels.show, "Show Loom");
        assert_eq!(en_labels.maximize, "Maximize");
        assert_eq!(en_labels.minimize, "Minimize");
        assert_eq!(en_labels.quit, "Quit");
    }

    #[test]
    fn test_is_invalid_or_minimized_geometry() {
        assert!(is_invalid_or_minimized_geometry(true, 100, 100, 1200, 800));
        assert!(is_invalid_or_minimized_geometry(false, 100, 100, 0, 800));
        assert!(is_invalid_or_minimized_geometry(false, 100, 100, 1200, 0));
        assert!(is_invalid_or_minimized_geometry(false, -32000, -32000, 160, 28));
        assert!(is_invalid_or_minimized_geometry(false, -32000, 100, 800, 560));
        assert!(is_invalid_or_minimized_geometry(false, 100, -32000, 800, 560));
        assert!(!is_invalid_or_minimized_geometry(false, 583, 162, 1857, 1069));
        assert!(!is_invalid_or_minimized_geometry(false, -1920, 0, 1920, 1080));
    }

    #[test]
    fn test_should_strip_dev_inherited_path() {
        let release_cfg = std::path::PathBuf::from(r"C:\Users\demo\AppData\Roaming\loom\Loom\config\loom.json");
        let release_home = std::path::PathBuf::from(r"C:\Users\demo\.loom");

        assert!(should_strip_dev_inherited_path(
            std::ffi::OsStr::new(r"C:\Users\demo\AppData\Roaming\loom\Loom\config\loom.json"),
            std::slice::from_ref(&release_cfg),
        ));
        #[cfg(target_os = "windows")]
        assert!(should_strip_dev_inherited_path(
            std::ffi::OsStr::new("c:/users/demo/appdata/roaming/loom/loom/config/loom.json"),
            std::slice::from_ref(&release_cfg),
        ));
        assert!(!should_strip_dev_inherited_path(
            std::ffi::OsStr::new(r"C:\Users\demo\AppData\Roaming\loom\LoomDev\config\loom.json"),
            std::slice::from_ref(&release_cfg),
        ));
        assert!(!should_strip_dev_inherited_path(
            std::ffi::OsStr::new(r"C:\Temp\custom_loom.json"),
            std::slice::from_ref(&release_cfg),
        ));
        assert!(should_strip_dev_inherited_path(
            std::ffi::OsStr::new(r"C:\Users\demo\.loom\"),
            std::slice::from_ref(&release_home),
        ));
        assert!(!should_strip_dev_inherited_path(
            std::ffi::OsStr::new(r"C:\Users\demo\.loom-dev"),
            std::slice::from_ref(&release_home),
        ));
    }
}
