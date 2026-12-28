// DISTINCT COMMENT FOR MODELS
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::OnceLock;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CliTool {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub version: String,
    #[serde(default)]
    pub category_id: Option<String>,
    #[serde(default)]
    pub custom_env: HashMap<String, String>,
    #[serde(default)]
    pub custom_args: Vec<String>,
    #[serde(default)]
    pub is_agent: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alias: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Category {
    pub id: String,
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GlobalEnvVar {
    pub id: String,
    pub key: String,
    pub value: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Template {
    pub id: String,
    pub cli_id: String,
    pub name: String,
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    #[serde(default)]
    pub env_var_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pwd: Option<PathBuf>,
    #[serde(default)]
    pub last_run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

fn is_zh_country_or_geoid(code: &str) -> bool {
    let normalized = code.trim().to_ascii_uppercase();
    matches!(
        normalized.as_str(),
        "CN" | "TW" | "HK" | "MO" | "CHN" | "TWN" | "HKG" | "MAC" | "45" | "237" | "104" | "151"
    )
}

fn is_zh_locale(locale: &str) -> bool {
    let base = locale
        .trim()
        .split(['.', '@'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .replace('_', "-");
    if base.is_empty() || base == "c" || base == "posix" {
        return false;
    }
    if base == "zh" || base.starts_with("zh-") {
        return true;
    }
    base.split('-')
        .skip(1)
        .any(|sub| matches!(sub, "cn" | "tw" | "hk" | "mo"))
}

/// 根据国家/地区代码与系统 Locale 解析默认界面语言（`"zh"` 或 `"en"`）。
/// 优先判断安装国家/地区（CN/TW/HK/MO 或对应 Windows GeoID），其次判断 Locale 语言。
pub fn resolve_default_language(country_code: Option<&str>, locale: Option<&str>) -> String {
    if let Some(country) = country_code.map(str::trim).filter(|s| !s.is_empty()) {
        if is_zh_country_or_geoid(country) {
            return "zh".to_string();
        }
    }
    if let Some(loc) = locale.map(str::trim).filter(|s| !s.is_empty()) {
        if is_zh_locale(loc) {
            return "zh".to_string();
        }
    }
    "en".to_string()
}

#[cfg(windows)]
fn detect_os_country_and_locale() -> (Option<String>, Option<String>) {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let country = hkcu
        .open_subkey("Control Panel\\International\\Geo")
        .ok()
        .and_then(|geo| read_windows_country_code(&geo));
    let locale = hkcu
        .open_subkey("Control Panel\\International")
        .ok()
        .and_then(|intl| {
            intl.get_value::<String, _>("LocaleName")
                .ok()
                .filter(|s| !s.trim().is_empty())
        });
    (country, locale)
}

/// 读取 Windows 地区标识：`Geo\Name`（如 `"CN"`）优先；
/// 缺失时依次回退到 `Geo\Nation` 的字符串形式与 DWORD 形式的 GeoID
/// （中国大陆 45、台湾 237、香港 104、澳门 151）。
#[cfg(windows)]
fn read_windows_country_code(geo: &winreg::RegKey) -> Option<String> {
    if let Some(name) = geo
        .get_value::<String, _>("Name")
        .ok()
        .filter(|s| !s.trim().is_empty())
    {
        return Some(name);
    }
    if let Some(nation) = geo
        .get_value::<String, _>("Nation")
        .ok()
        .filter(|s| !s.trim().is_empty())
    {
        return Some(nation);
    }
    geo.get_value::<u32, _>("Nation")
        .ok()
        .map(|geoid| geoid.to_string())
}

#[cfg(not(windows))]
fn detect_os_country_and_locale() -> (Option<String>, Option<String>) {
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("defaults")
            .args(["read", "-g", "AppleLocale"])
            .output()
        {
            if out.status.success() {
                let val = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !val.is_empty() {
                    return (None, Some(val));
                }
            }
        }
    }

    for var in ["LC_ALL", "LC_MESSAGES", "LANG", "LANGUAGE"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() && trimmed != "C" && trimmed != "POSIX" {
                return (None, Some(trimmed.to_string()));
            }
        }
    }
    (None, None)
}

/// 操作系统地区标识 / Locale 的检测结果缓存。
///
/// 该检测会读取系统注册表（非 Windows 下会拉起外部命令），代价不低；
/// 而 [`default_language`] 同时充当 `language` 字段的 serde 默认值，
/// 会在每次反序列化配置时被调用，因此这里只缓存真正昂贵的那一次检测。
static OS_REGION_CACHE: OnceLock<(Option<String>, Option<String>)> = OnceLock::new();

/// 首次运行时依据系统地区/地区设置推导默认界面语言（`"zh"` 或 `"en"`）。
///
/// 检测顺序：
/// 1. 环境变量 `LOOM_COUNTRY_CODE`（国家/地区代码或 GeoID，如 `CN`、`45`）——用于测试与强制覆盖；
/// 2. 操作系统地区标识（Windows 读取 `Control Panel\International\Geo`）；
/// 3. 系统 Locale（如 `zh-CN`）。
///
/// 环境变量每次调用都会重新读取（便于测试与运行时切换），
/// 而耗时的系统检测结果在进程内缓存。
pub fn default_language() -> String {
    if let Ok(override_country) = std::env::var("LOOM_COUNTRY_CODE") {
        let trimmed = override_country.trim();
        if !trimmed.is_empty() {
            return resolve_default_language(Some(trimmed), None);
        }
    }
    let (country, locale) = OS_REGION_CACHE.get_or_init(detect_os_country_and_locale);
    resolve_default_language(country.as_deref(), locale.as_deref())
}

pub fn default_theme() -> String {
    "gray".to_string()
}

pub fn default_font_family() -> String {
    "HarmonyOS Sans SC".to_string()
}

pub fn default_font_size() -> String {
    "16px".to_string()
}

pub fn default_terminal_font_size() -> String {
    "15px".to_string()
}

pub fn default_terminal_font_family() -> String {
    "Consolas, \"Courier New\", monospace".to_string()
}

pub fn default_terminal_cjk_font_family() -> String {
    "Sarasa Term SC".to_string()
}

pub fn default_project_column_align() -> String {
    "top".to_string()
}

pub fn default_update_check_interval() -> String {
    "30min".to_string()
}

pub fn default_has_onboarded() -> bool {
    false
}

pub fn default_floating_sidebar_enabled() -> bool {
    false
}

pub fn default_floating_sidebar_position() -> String {
    "right".to_string()
}

pub fn default_left_panel_enabled() -> bool {
    true
}

pub fn default_right_panel_enabled() -> bool {
    false
}

pub fn default_top_panel_enabled() -> bool {
    false
}

pub fn default_bottom_panel_enabled() -> bool {
    false
}

pub fn default_right_sidebar_width() -> u32 {
    170
}

pub fn default_sidebar_width() -> u32 {
    170
}

pub fn default_bottom_panel_mode() -> String {
    "embedded".to_string()
}

pub fn default_bottom_panel_height() -> u32 {
    0
}

pub fn default_restore_terminals() -> bool {
    true
}

pub fn default_shell_border_enabled() -> bool {
    false
}

pub fn default_shell_border_color() -> String {
    "#8b5cf6".to_string()
}

pub fn default_shell_border_width() -> String {
    "1px".to_string()
}

pub fn default_agent_notification_enabled() -> bool {
    true
}

pub fn default_window_material() -> String {
    "acrylic".to_string()
}

pub fn default_window_opacity() -> u8 {
    88
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub root_path: PathBuf,
    #[serde(default)]
    pub env_profiles: HashMap<String, HashMap<String, String>>,
    #[serde(default)]
    pub quick_commands: Vec<Template>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentInstance {
    pub id: String,
    pub project_id: String,
    pub command: String,
    pub arguments: Vec<String>,
    pub status: String,   // "running", "success", "failed", "interrupted"
    pub env_mode: String, // "inherit" or "isolated"
    #[serde(default)]
    pub custom_envs: HashMap<String, String>,
    pub start_time: String,
    #[serde(default)]
    pub end_time: Option<String>,
    #[serde(default)]
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GlobalSkillTemplate {
    pub id: String,
    pub name: String,
    pub description: String,
    pub content: String,
    #[serde(default)]
    pub files: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LoomStorage {
    #[serde(default)]
    pub cli_tools: Vec<CliTool>,
    #[serde(default)]
    pub categories: Vec<Category>,
    #[serde(default)]
    pub templates: Vec<Template>,
    #[serde(default)]
    pub env_vars: Vec<GlobalEnvVar>,
    #[serde(default = "default_language")]
    pub language: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_font_family")]
    pub font_family: String,
    #[serde(default = "default_font_size")]
    pub font_size: String,
    #[serde(default = "default_terminal_font_size")]
    pub terminal_font_size: String,
    #[serde(default = "default_terminal_font_family")]
    pub terminal_font_family: String,
    #[serde(default = "default_terminal_cjk_font_family")]
    pub terminal_cjk_font_family: String,
    #[serde(default = "default_project_column_align")]
    pub project_column_align: String,
    #[serde(default)]
    pub projects: Vec<Project>,
    #[serde(default)]
    pub agent_instances: Vec<AgentInstance>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub global_skills: Vec<GlobalSkillTemplate>,
    #[serde(default)]
    pub autostart: bool,
    #[serde(default)]
    pub skipped_version: Option<String>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub skipped_agent_versions: HashMap<String, String>,
    #[serde(default)]
    pub last_version: Option<String>,
    #[serde(default = "default_update_check_interval")]
    pub update_check_interval: String,
    #[serde(default = "default_has_onboarded")]
    pub has_onboarded: bool,
    #[serde(default = "default_floating_sidebar_enabled")]
    pub floating_sidebar_enabled: bool,
    #[serde(default = "default_floating_sidebar_position")]
    pub floating_sidebar_position: String,
    #[serde(default = "default_left_panel_enabled")]
    pub left_panel_enabled: bool,
    #[serde(default = "default_right_panel_enabled")]
    pub right_panel_enabled: bool,
    #[serde(default = "default_top_panel_enabled")]
    pub top_panel_enabled: bool,
    #[serde(default = "default_bottom_panel_enabled")]
    pub bottom_panel_enabled: bool,
    #[serde(default = "default_sidebar_width")]
    pub sidebar_width: u32,
    #[serde(default = "default_right_sidebar_width")]
    pub right_sidebar_width: u32,
    #[serde(default = "default_bottom_panel_mode")]
    pub bottom_panel_mode: String,
    #[serde(default = "default_bottom_panel_height")]
    pub bottom_panel_height: u32,
    #[serde(default = "default_restore_terminals")]
    pub restore_terminals: bool,
    #[serde(default = "default_shell_border_enabled")]
    pub shell_border_enabled: bool,
    #[serde(default = "default_shell_border_color")]
    pub shell_border_color: String,
    #[serde(default = "default_shell_border_width")]
    pub shell_border_width: String,
    #[serde(default = "default_agent_notification_enabled")]
    pub agent_notification_enabled: bool,
    #[serde(default = "default_window_material")]
    pub window_material: String,
    #[serde(default = "default_window_opacity")]
    pub window_opacity: u8,
    #[serde(default)]
    pub agent_skill_map: HashMap<String, String>,
}

impl Default for LoomStorage {
    fn default() -> Self {
        Self {
            cli_tools: Vec::new(),
            categories: Vec::new(),
            templates: Vec::new(),
            env_vars: Vec::new(),
            language: default_language(),
            theme: default_theme(),
            font_family: default_font_family(),
            font_size: default_font_size(),
            terminal_font_size: default_terminal_font_size(),
            terminal_font_family: default_terminal_font_family(),
            terminal_cjk_font_family: default_terminal_cjk_font_family(),
            project_column_align: default_project_column_align(),
            projects: Vec::new(),
            agent_instances: Vec::new(),
            global_skills: Vec::new(),
            autostart: false,
            skipped_version: None,
            skipped_agent_versions: HashMap::new(),
            last_version: None,
            update_check_interval: default_update_check_interval(),
            has_onboarded: default_has_onboarded(),
            floating_sidebar_enabled: default_floating_sidebar_enabled(),
            floating_sidebar_position: default_floating_sidebar_position(),
            left_panel_enabled: default_left_panel_enabled(),
            right_panel_enabled: default_right_panel_enabled(),
            top_panel_enabled: default_top_panel_enabled(),
            bottom_panel_enabled: default_bottom_panel_enabled(),
            sidebar_width: default_sidebar_width(),
            right_sidebar_width: default_right_sidebar_width(),
            bottom_panel_mode: default_bottom_panel_mode(),
            bottom_panel_height: default_bottom_panel_height(),
            restore_terminals: default_restore_terminals(),
            shell_border_enabled: default_shell_border_enabled(),
            shell_border_color: default_shell_border_color(),
            shell_border_width: default_shell_border_width(),
            agent_notification_enabled: default_agent_notification_enabled(),
            window_material: default_window_material(),
            window_opacity: default_window_opacity(),
            agent_skill_map: HashMap::new(),
        }
    }
}

pub type AppConfig = LoomStorage;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProjectSkill {
    pub name: String,
    pub enabled: bool,
    pub scope: String,
    pub dir_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_md_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    pub file_count: usize,
    pub in_hub: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentDoc {
    pub relative_path: String,
    pub absolute_path: PathBuf,
    pub file_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PersistedTerminal {
    pub id: String,
    pub title: String,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<HashMap<String, String>>,
    #[serde(default)]
    pub is_opencode: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opencode_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_scope: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plugin_project_id: Option<String>,
}

/// 单条 Agent 历史会话记录（仅 AI agent 终端）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentHistoryEntry {
    /// Agent session ID（mvs_xxx 或 ses_xxx）
    pub session_id: String,
    /// 会话标题（对应终端的 title）
    pub title: String,
    /// Agent 会话真实标题（可选，来自 mcode/opencode 数据库）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_title: Option<String>,
    /// agent 类型："mcode" | "opencode"
    pub agent_type: String,
    /// 恢复时使用的 cwd
    pub cwd: String,
    /// 恢复时使用的 command（可选）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// 恢复时使用的 args（可选）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<String>>,
    /// 恢复时使用的环境变量（可选，确保 agy/mcode 恢复会话时携带必要的 API_KEY/BASE_URL）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env: Option<HashMap<String, String>>,
    /// 最后活跃时间戳（Unix 秒）
    pub last_seen: u64,
}

/// Agent 历史会话分页结果
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AgentHistoryPage {
    pub items: Vec<AgentHistoryEntry>,
    pub total: usize,
    pub has_more: bool,
}

/// 分屏布局的列/行权重比例（按 fr 归一化/相对权重存储）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SplitWeights {
    #[serde(default)]
    pub col: Vec<f64>,
    #[serde(default)]
    pub row: Vec<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct CurrentState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_project_id: Option<String>,
    #[serde(default)]
    pub project_terminals: HashMap<String, Vec<PersistedTerminal>>,
    #[serde(default)]
    pub project_layouts: HashMap<String, String>,
    /// 每个项目当前分屏布局的槽位映射（保存 PersistedTerminal.id，空槽位为 None）
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub project_terminal_slots: HashMap<String, Vec<Option<String>>>,
    /// 每个项目各分屏布局的列/行权重比例（project_id -> layout_key -> SplitWeights）
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub project_split_weights: HashMap<String, HashMap<String, SplitWeights>>,
    /// 每个项目最近 100 条 agent 历史会话
    #[serde(default)]
    pub project_agent_history: HashMap<String, Vec<AgentHistoryEntry>>,
}


#[cfg(test)]
mod region_tests {
    use super::*;

    #[test]
    fn chinese_regions_default_to_zh() {
        for code in ["CN", "cn", " TW ", "HK", "MO", "CHN", "TWN", "HKG", "MAC"] {
            assert_eq!(
                resolve_default_language(Some(code), None),
                "zh",
                "地区 {} 应解析为中文",
                code
            );
        }
    }

    #[test]
    fn windows_geoid_numbers_map_to_zh() {
        // 中国大陆 45 / 台湾 237 / 香港 104 / 澳门 151
        for geoid in ["45", "237", "104", "151"] {
            assert_eq!(
                resolve_default_language(Some(geoid), None),
                "zh",
                "GeoID {} 应解析为中文",
                geoid
            );
        }
    }

    #[test]
    fn other_regions_default_to_en() {
        for code in ["US", "JP", "DE", "SG", "GB"] {
            assert_eq!(
                resolve_default_language(Some(code), None),
                "en",
                "地区 {} 应解析为英文",
                code
            );
        }
    }

    #[test]
    fn chinese_locale_falls_back_to_zh() {
        for locale in ["zh-CN", "zh_TW", "zh-HK", "zh_CN.UTF-8", "zh"] {
            assert_eq!(
                resolve_default_language(None, Some(locale)),
                "zh",
                "Locale {} 应解析为中文",
                locale
            );
        }
    }

    #[test]
    fn non_chinese_locale_resolves_to_en() {
        for locale in ["en-US", "ja-JP", "de-DE", "C", "POSIX", ""] {
            assert_eq!(
                resolve_default_language(None, Some(locale)),
                "en",
                "Locale {} 应解析为英文",
                locale
            );
        }
    }

    #[test]
    fn chinese_region_short_circuits_locale() {
        // 国家/地区判定为中文地区时直接判定为中文，不再看 Locale
        assert_eq!(resolve_default_language(Some("CN"), Some("en-US")), "zh");
    }

    #[test]
    fn non_chinese_region_falls_back_to_locale() {
        // 国家/地区不是中文地区时，才用 Locale 判定
        assert_eq!(resolve_default_language(Some("US"), Some("zh-CN")), "zh");
        assert_eq!(resolve_default_language(Some("US"), Some("en-US")), "en");
    }

    #[test]
    fn no_signal_defaults_to_en() {
        assert_eq!(resolve_default_language(None, None), "en");
        assert_eq!(resolve_default_language(Some("  "), Some("  ")), "en");
    }

    #[test]
    fn default_language_returns_a_valid_tag() {
        let lang = default_language();
        assert!(lang == "zh" || lang == "en", "非法默认语言: {}", lang);
    }
}
