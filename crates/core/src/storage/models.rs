// DISTINCT COMMENT FOR MODELS
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;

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

pub fn default_language() -> String {
    "zh".to_string()
}

pub fn default_theme() -> String {
    "gray".to_string()
}

pub fn default_font_family() -> String {
    "HarmonyOS Sans SC".to_string()
}

pub fn default_font_size() -> String {
    "15px".to_string()
}

pub fn default_terminal_font_size() -> String {
    "13px".to_string()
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

pub fn default_loom_agent_worker_timeout_secs() -> u64 {
    300
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LoomAgentConfig {
    #[serde(default)]
    pub leader_ref: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_prompt: Option<String>,
    #[serde(default = "default_loom_agent_worker_timeout_secs")]
    pub worker_timeout_secs: u64,
}

impl Default for LoomAgentConfig {
    fn default() -> Self {
        Self {
            leader_ref: String::new(),
            system_prompt: None,
            worker_timeout_secs: default_loom_agent_worker_timeout_secs(),
        }
    }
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
pub struct GlobalDocTemplate {
    pub id: String,
    pub alias: String,
    pub default_filename: String,
    pub content: String,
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
    #[serde(default)]
    pub global_skills: Vec<GlobalSkillTemplate>,
    #[serde(default)]
    pub global_docs: Vec<GlobalDocTemplate>,
    #[serde(default)]
    pub autostart: bool,
    #[serde(default)]
    pub skipped_version: Option<String>,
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
    #[serde(default)]
    pub agent_skill_map: HashMap<String, String>,
    #[serde(default)]
    pub loom_agent_config: LoomAgentConfig,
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
            global_docs: Vec::new(),
            autostart: false,
            skipped_version: None,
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
            agent_skill_map: HashMap::new(),
            loom_agent_config: LoomAgentConfig::default(),
        }
    }
}

pub type AppConfig = LoomStorage;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProjectSkill {
    pub name: String,
    pub enabled: bool,
    pub source: String,
    pub skill_path: String,
    pub computed_hash: String,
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

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct CurrentState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_project_id: Option<String>,
    #[serde(default)]
    pub project_terminals: HashMap<String, Vec<PersistedTerminal>>,
    #[serde(default)]
    pub project_layouts: HashMap<String, String>,
    /// 每个项目最近 100 条 agent 历史会话
    #[serde(default)]
    pub project_agent_history: HashMap<String, Vec<AgentHistoryEntry>>,
}

