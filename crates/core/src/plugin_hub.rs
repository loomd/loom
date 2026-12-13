//! Plugin 中转站（Hub）编排层（spec 107-plugin-hub-fanout）。
//!
//! - `~/.loom/plugins.json` 记录由「MCP + Skill」组合而成的插件清单（`HubPlugin`），
//!   不另起独立的 Agent 写入引擎与台账文件，而是通过多插件并集目标协调机制
//!   复用 `mcp_hub`（`~/.loom/mcp.json`）与 `skill_hub`（`~/.loom/skill-hub.json`）
//!   的跨 Agent 降维扇出、冲突保护、`$LOOM:KEY` 密钥展开与台账精准回收。

use crate::cli_install;
use crate::i18n;
use crate::mcp;
use crate::mcp_hub::{
    self, AgentSyncState, HubServerDiff, HubServerView, HubSyncAction, HubSyncReport,
};
use crate::skill_hub::{self, HubSkillView};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

pub const PLUGIN_HUB_FILE_NAME: &str = "plugins.json";

fn default_true() -> bool {
    true
}

fn default_targets() -> Vec<String> {
    vec!["all".to_string()]
}

fn default_version() -> u32 {
    1
}

/// 插件中转站中的一条能力包定义（逻辑组合 `mcps` + `skills`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HubPlugin {
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub mcps: Vec<String>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_targets")]
    pub targets: Vec<String>,
}

impl Default for HubPlugin {
    fn default() -> Self {
        Self {
            description: None,
            version: None,
            mcps: Vec::new(),
            skills: Vec::new(),
            enabled: true,
            targets: default_targets(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PluginHubFile {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub plugins: BTreeMap<String, HubPlugin>,
}

/// 对外视图：附带缺失依赖检测与聚合跨 Agent 扇出状态。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct HubPluginView {
    pub name: String,
    pub description: Option<String>,
    pub version: Option<String>,
    pub mcps: Vec<String>,
    pub skills: Vec<String>,
    pub missing_mcps: Vec<String>,
    pub missing_skills: Vec<String>,
    pub enabled: bool,
    pub targets: Vec<String>,
    pub states: Vec<AgentSyncState>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct PluginHubOverview {
    pub hub_file: String,
    pub plugins: Vec<HubPluginView>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct PluginDeleteReport {
    pub removed: bool,
    pub purged_mcps: Vec<String>,
    pub purged_skills: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct PluginImportReport {
    pub name: String,
    pub imported_mcps: Vec<String>,
    pub imported_skills: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct PluginSyncReport {
    pub mcp: HubSyncReport,
    pub skill: HubSyncReport,
    pub written: usize,
    pub removed: usize,
    pub skipped: usize,
    pub failed: usize,
}

// ---------------------------------------------------------------------------
// 路径、名称校验与原子读写
// ---------------------------------------------------------------------------

/// Plugin Hub 目录：`LOOM_PLUGIN_HUB_DIR` > `LOOM_MCP_HUB_DIR` > `~/.loom`。
pub fn plugin_hub_dir() -> Result<PathBuf, String> {
    for key in ["LOOM_PLUGIN_HUB_DIR", "LOOM_MCP_HUB_DIR"] {
        if let Ok(dir) = std::env::var(key) {
            if !dir.trim().is_empty() {
                return Ok(PathBuf::from(dir.trim()));
            }
        }
    }
    cli_install::loom_home_dir().ok_or_else(|| i18n::msg("hub.dir_unresolved"))
}

pub fn plugin_hub_path() -> Result<PathBuf, String> {
    Ok(plugin_hub_dir()?.join(PLUGIN_HUB_FILE_NAME))
}

pub fn validate_plugin_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.starts_with('.')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(i18n::msg("plugin.name_invalid"));
    }
    Ok(trimmed.to_string())
}

fn dedup_non_empty(items: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for item in items {
        let trimmed = item.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !out.iter().any(|existing: &String| existing == trimmed) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn normalize_targets(targets: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for t in targets {
        let trimmed = t.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.eq_ignore_ascii_case("all") {
            return vec!["all".to_string()];
        }
        let norm = mcp::normalize_agent_name(trimmed);
        if !norm.is_empty() && !out.contains(&norm) {
            out.push(norm);
        }
    }
    out
}

fn normalize_plugin(mut plugin: HubPlugin) -> Result<HubPlugin, String> {
    plugin.mcps = dedup_non_empty(&plugin.mcps);
    plugin.skills = dedup_non_empty(&plugin.skills);
    if plugin.mcps.is_empty() && plugin.skills.is_empty() {
        return Err(i18n::msg("plugin.empty_components"));
    }
    plugin.description = plugin
        .description
        .map(|d| d.trim().to_string())
        .filter(|d| !d.is_empty());
    plugin.version = plugin
        .version
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty());
    plugin.targets = normalize_targets(&plugin.targets);
    Ok(plugin)
}

pub fn load_plugin_hub() -> Result<PluginHubFile, String> {
    let path = plugin_hub_path()?;
    if !path.is_file() {
        return Ok(PluginHubFile::default());
    }
    let content = fs::read_to_string(&path)
        .map_err(|e| i18n::msgf("mcp.read_failed", &[("detail", &e.to_string())]))?;
    serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .map_err(|e| i18n::msgf("mcp.source_parse_error", &[("detail", &e.to_string())]))
}

pub fn save_plugin_hub(file: &PluginHubFile) -> Result<(), String> {
    let path = plugin_hub_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }
    let root = serde_json::to_value(file).map_err(|e| e.to_string())?;
    mcp::write_atomic(&path, &root)
}

// ---------------------------------------------------------------------------
// 多插件并集目标协调（共享组件保护）
// ---------------------------------------------------------------------------

/// 计算各组件被插件引用的最终启用态与 targets 并集。
/// - 只要有任意启用中的插件引用该组件：`enabled = true`，`targets` 取所有启用引用者的并集。
/// - 若引用该组件的插件全部处于停用状态：`enabled = false`，`targets` 保留引用者并集以便展示，sync 时自动回收。
fn compute_component_directives(
    plugins: &BTreeMap<String, HubPlugin>,
    is_mcp: bool,
) -> BTreeMap<String, (bool, Vec<String>)> {
    let mut active_targets: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut all_targets: BTreeMap<String, Vec<String>> = BTreeMap::new();

    for plugin in plugins.values() {
        let names = if is_mcp { &plugin.mcps } else { &plugin.skills };
        for name in names {
            let trimmed = name.trim();
            if trimmed.is_empty() {
                continue;
            }
            all_targets
                .entry(trimmed.to_string())
                .or_default()
                .extend(plugin.targets.iter().cloned());
            if plugin.enabled {
                active_targets
                    .entry(trimmed.to_string())
                    .or_default()
                    .extend(plugin.targets.iter().cloned());
            }
        }
    }

    let mut out = BTreeMap::new();
    for (name, raw_all) in all_targets {
        if let Some(raw_active) = active_targets.get(&name) {
            out.insert(name, (true, normalize_targets(raw_active)));
        } else {
            out.insert(name, (false, normalize_targets(&raw_all)));
        }
    }
    out
}

/// 将 `plugins.json` 中所有托管的 MCP / Skill 目标与启停状态协调写入 `mcp.json` 与 `skill-hub.json`。
/// 未被任何插件引用的独立 MCP / Skill 保持原样不受影响。
pub fn reconcile_plugins_to_hubs(hub: &PluginHubFile) -> Result<(), String> {
    let mcp_directives = compute_component_directives(&hub.plugins, true);
    if !mcp_directives.is_empty() {
        let mut mcp_file = mcp_hub::load_hub()?;
        let mut dirty = false;
        for (name, (enabled, targets)) in &mcp_directives {
            if let Some(srv) = mcp_file.servers.get_mut(name) {
                let norm_current = normalize_targets(&srv.targets);
                if srv.enabled != *enabled || norm_current != *targets {
                    srv.enabled = *enabled;
                    srv.targets = targets.clone();
                    dirty = true;
                }
            }
        }
        if dirty {
            mcp_hub::save_hub(&mcp_file)?;
        }
    }

    let skill_directives = compute_component_directives(&hub.plugins, false);
    if !skill_directives.is_empty() {
        let mut skill_file = skill_hub::load_skill_hub()?;
        let mut dirty = false;
        for (name, (enabled, targets)) in &skill_directives {
            if let Some(entry) = skill_file.skills.get_mut(name) {
                let norm_current = normalize_targets(&entry.targets);
                if entry.enabled != *enabled || norm_current != *targets {
                    entry.enabled = *enabled;
                    entry.targets = targets.clone();
                    dirty = true;
                }
            }
        }
        if dirty {
            skill_hub::save_skill_hub(&skill_file)?;
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 聚合状态与 Overview / Diff
// ---------------------------------------------------------------------------

fn state_severity(state: &str) -> u8 {
    match state {
        "invalid" => 7,
        "conflict" => 6,
        "env_missing" => 5,
        "pending_remove" => 4,
        "pending_update" => 3,
        "pending" => 2,
        "synced" => 1,
        _ => 0, // clean
    }
}

fn aggregate_plugin_states(
    plugin: &HubPlugin,
    missing_mcps: &[String],
    missing_skills: &[String],
    mcp_map: &BTreeMap<String, &HubServerView>,
    skill_map: &BTreeMap<String, &HubSkillView>,
    other_enabled_mcp_agents: &BTreeMap<String, BTreeSet<String>>,
    other_enabled_skill_agents: &BTreeMap<String, BTreeSet<String>>,
) -> Vec<AgentSyncState> {
    let target_agents = mcp_hub::resolve_targets(&plugin.targets);
    let mut agents: Vec<String> = if plugin.enabled {
        target_agents.clone()
    } else {
        Vec::new()
    };

    // 若存在停用/摘除目标后仍残留待回收或冲突的独占组件，也将其 Agent 纳入展示。
    for m in &plugin.mcps {
        if let Some(view) = mcp_map.get(m) {
            for st in &view.states {
                if st.state != "clean" && !agents.contains(&st.agent) {
                    let wanted_elsewhere = other_enabled_mcp_agents
                        .get(m)
                        .map(|set| set.contains(&st.agent))
                        .unwrap_or(false);
                    if (plugin.enabled && target_agents.contains(&st.agent)) || !wanted_elsewhere {
                        agents.push(st.agent.clone());
                    }
                }
            }
        }
    }
    for s in &plugin.skills {
        if let Some(view) = skill_map.get(s) {
            for st in &view.states {
                if st.state != "clean" && !agents.contains(&st.agent) {
                    let wanted_elsewhere = other_enabled_skill_agents
                        .get(s)
                        .map(|set| set.contains(&st.agent))
                        .unwrap_or(false);
                    if (plugin.enabled && target_agents.contains(&st.agent)) || !wanted_elsewhere {
                        agents.push(st.agent.clone());
                    }
                }
            }
        }
    }

    if agents.is_empty() && !plugin.enabled {
        // 停用且已全部清理干净时，仍按目标展示 clean 状态以便界面感知目标范围。
        agents = target_agents.clone();
    }

    let missing_reason = {
        let mut parts = Vec::new();
        if !missing_mcps.is_empty() {
            parts.push(i18n::msgf(
                "plugin.missing_mcp",
                &[("names", &missing_mcps.join(", "))],
            ));
        }
        if !missing_skills.is_empty() {
            parts.push(i18n::msgf(
                "plugin.missing_skill",
                &[("names", &missing_skills.join(", "))],
            ));
        }
        parts.join("; ")
    };

    agents
        .into_iter()
        .map(|agent| {
            if !missing_reason.is_empty() && plugin.enabled && target_agents.contains(&agent) {
                return AgentSyncState {
                    agent,
                    state: "invalid".to_string(),
                    detail: missing_reason.clone(),
                };
            }

            let mut best_state = "clean".to_string();
            let mut best_rank = 0u8;
            let mut details: Vec<String> = Vec::new();
            let expect_deliver = plugin.enabled && target_agents.contains(&agent);

            let mut consider = |comp_label: &str, st_opt: Option<&AgentSyncState>, wanted_elsewhere: bool| {
                let (state_str, detail_str) = match st_opt {
                    Some(st) => {
                        if !expect_deliver && wanted_elsewhere && matches!(st.state.as_str(), "synced" | "pending" | "pending_update") {
                            // 该组件在本插件已停用/摘除，但仍由其他启用插件投递给该 Agent，对本插件视作 clean。
                            ("clean", String::new())
                        } else {
                            (st.state.as_str(), st.detail.clone())
                        }
                    }
                    None => {
                        if expect_deliver {
                            ("pending", String::new())
                        } else {
                            ("clean", String::new())
                        }
                    }
                };
                let rank = state_severity(state_str);
                if rank > best_rank {
                    best_rank = rank;
                    best_state = state_str.to_string();
                }
                if rank >= 2 {
                    if detail_str.is_empty() {
                        details.push(format!("{comp_label}: {state_str}"));
                    } else {
                        details.push(format!("{comp_label}: {detail_str}"));
                    }
                }
            };

            for m in &plugin.mcps {
                if missing_mcps.contains(m) {
                    continue;
                }
                let st_opt = mcp_map
                    .get(m)
                    .and_then(|v| v.states.iter().find(|s| s.agent == agent));
                let wanted_elsewhere = other_enabled_mcp_agents
                    .get(m)
                    .map(|set| set.contains(&agent))
                    .unwrap_or(false);
                consider(&format!("MCP {m}"), st_opt, wanted_elsewhere);
            }
            for s in &plugin.skills {
                if missing_skills.contains(s) {
                    continue;
                }
                let st_opt = skill_map
                    .get(s)
                    .and_then(|v| v.states.iter().find(|st| st.agent == agent));
                let wanted_elsewhere = other_enabled_skill_agents
                    .get(s)
                    .map(|set| set.contains(&agent))
                    .unwrap_or(false);
                consider(&format!("Skill {s}"), st_opt, wanted_elsewhere);
            }

            AgentSyncState {
                agent,
                state: best_state,
                detail: details.join(" | "),
            }
        })
        .collect()
}

fn build_other_enabled_map(
    plugins: &BTreeMap<String, HubPlugin>,
    exclude_name: &str,
    is_mcp: bool,
) -> BTreeMap<String, BTreeSet<String>> {
    let mut map: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for (name, plugin) in plugins {
        if name == exclude_name || !plugin.enabled {
            continue;
        }
        let resolved = mcp_hub::resolve_targets(&plugin.targets);
        let comps = if is_mcp { &plugin.mcps } else { &plugin.skills };
        for comp in comps {
            let entry = map.entry(comp.clone()).or_default();
            for agent in &resolved {
                entry.insert(agent.clone());
            }
        }
    }
    map
}

pub fn plugin_hub_overview() -> Result<PluginHubOverview, String> {
    let hub = load_plugin_hub()?;
    let mcp_ov = mcp_hub::hub_overview()?;
    let skill_ov = skill_hub::skill_hub_overview()?;

    let mcp_map: BTreeMap<String, &HubServerView> = mcp_ov
        .servers
        .iter()
        .filter(|s| !s.transport.is_empty())
        .map(|s| (s.name.clone(), s))
        .collect();
    let skill_map: BTreeMap<String, &HubSkillView> = skill_ov
        .skills
        .iter()
        .filter(|s| !s.dir_path.is_empty())
        .map(|s| (s.name.clone(), s))
        .collect();

    let plugins = hub
        .plugins
        .iter()
        .map(|(name, plugin)| {
            let missing_mcps: Vec<String> = plugin
                .mcps
                .iter()
                .filter(|m| !mcp_map.contains_key(m.as_str()))
                .cloned()
                .collect();
            let missing_skills: Vec<String> = plugin
                .skills
                .iter()
                .filter(|s| !skill_map.contains_key(s.as_str()))
                .cloned()
                .collect();
            let other_mcp = build_other_enabled_map(&hub.plugins, name, true);
            let other_skill = build_other_enabled_map(&hub.plugins, name, false);
            let states = aggregate_plugin_states(
                plugin,
                &missing_mcps,
                &missing_skills,
                &mcp_map,
                &skill_map,
                &other_mcp,
                &other_skill,
            );
            HubPluginView {
                name: name.clone(),
                description: plugin.description.clone(),
                version: plugin.version.clone(),
                mcps: plugin.mcps.clone(),
                skills: plugin.skills.clone(),
                missing_mcps,
                missing_skills,
                enabled: plugin.enabled,
                targets: plugin.targets.clone(),
                states,
            }
        })
        .collect();

    Ok(PluginHubOverview {
        hub_file: plugin_hub_path()?.to_string_lossy().to_string(),
        plugins,
    })
}

pub fn plugin_hub_diff() -> Result<Vec<HubServerDiff>, String> {
    let ov = plugin_hub_overview()?;
    Ok(ov
        .plugins
        .into_iter()
        .map(|p| HubServerDiff {
            name: p.name,
            states: p.states,
        })
        .collect())
}

// ---------------------------------------------------------------------------
// CRUD、目录导入与扇出同步
// ---------------------------------------------------------------------------

pub fn plugin_hub_upsert(name: &str, plugin: HubPlugin) -> Result<PluginHubFile, String> {
    let name = validate_plugin_name(name)?;
    let plugin = normalize_plugin(plugin)?;
    let mut hub = load_plugin_hub()?;
    hub.plugins.insert(name, plugin);
    save_plugin_hub(&hub)?;
    reconcile_plugins_to_hubs(&hub)?;
    Ok(hub)
}

pub fn plugin_hub_get(name: &str) -> Result<HubPlugin, String> {
    let trimmed = name.trim();
    load_plugin_hub()?
        .plugins
        .get(trimmed)
        .cloned()
        .ok_or_else(|| i18n::msgf("plugin.not_found", &[("name", trimmed)]))
}

/// 从中转站移除插件：
/// - `purge_exclusive == false`：仅解散插件分组，底层 MCP 与 Skill 保留在中转站中。
/// - `purge_exclusive == true`：同时移除不再被任何其他剩余插件引用的独占 MCP 与 Skill（待下次 sync 从各 Agent 回收）。
pub fn plugin_hub_delete(name: &str, purge_exclusive: bool) -> Result<PluginDeleteReport, String> {
    let trimmed = name.trim();
    let mut hub = load_plugin_hub()?;
    let Some(removed_plugin) = hub.plugins.remove(trimmed) else {
        return Ok(PluginDeleteReport::default());
    };
    save_plugin_hub(&hub)?;

    let mut report = PluginDeleteReport {
        removed: true,
        purged_mcps: Vec::new(),
        purged_skills: Vec::new(),
    };

    if purge_exclusive {
        let mut still_used_mcps = BTreeSet::new();
        let mut still_used_skills = BTreeSet::new();
        for other in hub.plugins.values() {
            for m in &other.mcps {
                still_used_mcps.insert(m.clone());
            }
            for s in &other.skills {
                still_used_skills.insert(s.clone());
            }
        }
        for m in removed_plugin.mcps {
            if !still_used_mcps.contains(&m) && mcp_hub::hub_delete_server(&m)? {
                report.purged_mcps.push(m);
            }
        }
        for s in removed_plugin.skills {
            if !still_used_skills.contains(&s) && skill_hub::skill_hub_delete(&s)? {
                report.purged_skills.push(s);
            }
        }
    }

    reconcile_plugins_to_hubs(&hub)?;
    Ok(report)
}

fn merge_sync_reports(dst: &mut HubSyncReport, part: HubSyncReport) {
    dst.written += part.written;
    dst.removed += part.removed;
    dst.skipped += part.skipped;
    dst.failed += part.failed;
    dst.actions.extend(part.actions);
}

/// 执行插件扇出同步：
/// 1. 先按 `plugins.json` 重新协调 `mcp.json` 与 `skill-hub.json` 的并集 targets 与启停态；
/// 2. 对选定插件（或全部插件）关联的 MCP / Skill 分别调用既有扇出内核。
///    当 `plugin_filter` 为 None 时，顺带回收台账中的孤儿条目，确保彻底卸载后一键同步生效。
pub fn plugin_hub_sync_filtered(
    agent_filter: Option<&str>,
    plugin_filter: Option<&str>,
    force: bool,
) -> Result<PluginSyncReport, String> {
    let hub = load_plugin_hub()?;
    reconcile_plugins_to_hubs(&hub)?;

    let target_plugin = plugin_filter.map(str::trim).filter(|s| !s.is_empty());
    let mut mcps: BTreeSet<String> = BTreeSet::new();
    let mut skills: BTreeSet<String> = BTreeSet::new();
    let mut missing_mcps: Vec<String> = Vec::new();
    let mut missing_skills: Vec<String> = Vec::new();

    if let Some(wanted) = target_plugin {
        let plugin = hub
            .plugins
            .get(wanted)
            .ok_or_else(|| i18n::msgf("plugin.not_found", &[("name", wanted)]))?;
        for m in &plugin.mcps {
            mcps.insert(m.clone());
        }
        for s in &plugin.skills {
            skills.insert(s.clone());
        }
    } else {
        for plugin in hub.plugins.values() {
            for m in &plugin.mcps {
                mcps.insert(m.clone());
            }
            for s in &plugin.skills {
                skills.insert(s.clone());
            }
        }
        // 全量同步时连同台账中已删除待回收的孤儿一起处理。
        let mcp_hub_file = mcp_hub::load_hub()?;
        let mcp_ledger = mcp_hub::load_ledger()?;
        for orphan in mcp_ledger.snapshots.keys() {
            if !mcp_hub_file.servers.contains_key(orphan) {
                mcps.insert(orphan.clone());
            }
        }
        let skill_hub_file = skill_hub::load_skill_hub()?;
        let skill_ledger = skill_hub::load_skill_ledger()?;
        for orphan in skill_ledger.snapshots.keys() {
            if !skill_hub_file.skills.contains_key(orphan) {
                skills.insert(orphan.clone());
            }
        }
    }

    let mcp_hub_file = mcp_hub::load_hub()?;
    let mcp_ledger = mcp_hub::load_ledger()?;
    let skill_hub_file = skill_hub::load_skill_hub()?;
    let skill_ledger = skill_hub::load_skill_ledger()?;

    let mut report = PluginSyncReport::default();

    for m in mcps {
        if !mcp_hub_file.servers.contains_key(&m) && !mcp_ledger.snapshots.contains_key(&m) {
            missing_mcps.push(m);
            continue;
        }
        let part = mcp_hub::hub_sync_filtered(agent_filter, Some(&m), force)?;
        merge_sync_reports(&mut report.mcp, part);
    }

    for s in skills {
        if !skill_hub_file.skills.contains_key(&s) && !skill_ledger.snapshots.contains_key(&s) {
            missing_skills.push(s);
            continue;
        }
        let part = skill_hub::skill_hub_sync_filtered(agent_filter, Some(&s), force)?;
        merge_sync_reports(&mut report.skill, part);
    }

    for m in missing_mcps {
        report.mcp.failed += 1;
        report.mcp.actions.push(HubSyncAction {
            server: m.clone(),
            agent: agent_filter.unwrap_or("hub").to_string(),
            action: "failed".to_string(),
            state: "invalid".to_string(),
            detail: i18n::msgf("plugin.missing_mcp", &[("names", &m)]),
        });
    }
    for s in missing_skills {
        report.skill.failed += 1;
        report.skill.actions.push(HubSyncAction {
            server: s.clone(),
            agent: agent_filter.unwrap_or("hub").to_string(),
            action: "failed".to_string(),
            state: "invalid".to_string(),
            detail: i18n::msgf("plugin.missing_skill", &[("names", &s)]),
        });
    }

    report.written = report.mcp.written + report.skill.written;
    report.removed = report.mcp.removed + report.skill.removed;
    report.skipped = report.mcp.skipped + report.skill.skipped;
    report.failed = report.mcp.failed + report.skill.failed;

    Ok(report)
}

pub fn plugin_hub_sync(agent_filter: Option<&str>, force: bool) -> Result<PluginSyncReport, String> {
    plugin_hub_sync_filtered(agent_filter, None, force)
}

// ---------------------------------------------------------------------------
// 本地 Plugin 文件夹导入（兼容 plugin.json / .claude-plugin/plugin.json / skills/ / .mcp.json）
// ---------------------------------------------------------------------------

#[derive(Debug, Default, Deserialize)]
struct PluginManifestJson {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default, alias = "mcpServers")]
    mcp_servers: Option<Value>,
    #[serde(default)]
    mcps: Vec<String>,
    #[serde(default)]
    skills: Vec<String>,
}

fn find_manifest_path(dir: &Path) -> Option<PathBuf> {
    let candidates = [
        dir.join(".claude-plugin").join("plugin.json"),
        dir.join("plugin.json"),
    ];
    candidates.into_iter().find(|p| p.is_file())
}

fn extract_mcp_map_from_value(val: &Value) -> Vec<(String, Value)> {
    let obj = if let Some(m) = val.get("mcpServers").and_then(Value::as_object) {
        Some(m)
    } else if let Some(m) = val.get("servers").and_then(Value::as_object) {
        Some(m)
    } else if let Some(m) = val.get("mcp").and_then(Value::as_object) {
        if let Some(nested) = m.get("servers").and_then(Value::as_object) {
            Some(nested)
        } else {
            Some(m)
        }
    } else {
        val.as_object()
    };

    let Some(map) = obj else {
        return Vec::new();
    };
    map.iter()
        .filter(|(_, v)| v.is_object())
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn parse_hub_server_from_json(raw: &Value) -> Option<mcp_hub::HubServer> {
    if let Some(srv) = mcp_hub::from_agent_entry(raw) {
        return Some(srv);
    }
    // 兼容 Loom HubServer 自身字段（transport: "sse" / "http" / "stdio"）
    if let Some(t) = raw.get("transport").and_then(Value::as_str) {
        if let Some(obj) = raw.as_object() {
            let mut patched = obj.clone();
            patched.insert("type".to_string(), Value::String(t.to_string()));
            return mcp_hub::from_agent_entry(&Value::Object(patched));
        }
    }
    None
}

fn has_skill_md(dir: &Path) -> bool {
    let Ok(rd) = fs::read_dir(dir) else {
        return false;
    };
    rd.flatten()
        .any(|e| e.path().is_file() && e.file_name().to_string_lossy().eq_ignore_ascii_case("SKILL.md"))
}

pub fn plugin_hub_import_dir(
    dir: &Path,
    name_override: Option<&str>,
    targets: Vec<String>,
    enabled: bool,
) -> Result<PluginImportReport, String> {
    if !dir.is_dir() {
        return Err(i18n::msgf(
            "file.dir_not_exists",
            &[("path", &dir.display().to_string())],
        ));
    }

    let manifest: Option<PluginManifestJson> = if let Some(mpath) = find_manifest_path(dir) {
        let text = fs::read_to_string(&mpath)
            .map_err(|e| i18n::msgf("mcp.read_failed", &[("detail", &e.to_string())]))?;
        Some(
            serde_json::from_str(text.trim_start_matches('\u{feff}'))
                .map_err(|e| i18n::msgf("mcp.source_parse_error", &[("detail", &e.to_string())]))?,
        )
    } else {
        None
    };

    let raw_name = name_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            manifest
                .as_ref()
                .and_then(|m| m.name.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .or_else(|| dir.file_name().map(|n| n.to_string_lossy().to_string()))
        .unwrap_or_default();
    let plugin_name = validate_plugin_name(&raw_name)?;
    let norm_targets = normalize_targets(&targets);

    let mut imported_mcps: Vec<String> = Vec::new();
    let mut imported_skills: Vec<String> = Vec::new();
    let mut plugin_mcps: Vec<String> = manifest.as_ref().map(|m| m.mcps.clone()).unwrap_or_default();
    let mut plugin_skills: Vec<String> = manifest.as_ref().map(|m| m.skills.clone()).unwrap_or_default();

    // 1) 从 manifest.mcpServers 以及目录内 .mcp.json / mcp.json 解析并导入 MCP
    let mut mcp_entries: Vec<(String, Value)> = Vec::new();
    if let Some(val) = manifest.as_ref().and_then(|m| m.mcp_servers.as_ref()) {
        mcp_entries.extend(extract_mcp_map_from_value(val));
    }
    for mcp_file_name in [".mcp.json", "mcp.json"] {
        let p = dir.join(mcp_file_name);
        if p.is_file() {
            let text = fs::read_to_string(&p)
                .map_err(|e| i18n::msgf("mcp.read_failed", &[("detail", &e.to_string())]))?;
            let val: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
                .map_err(|e| i18n::msgf("mcp.source_parse_error", &[("detail", &e.to_string())]))?;
            mcp_entries.extend(extract_mcp_map_from_value(&val));
        }
    }
    for (srv_name, srv_val) in mcp_entries {
        if let Some(mut server) = parse_hub_server_from_json(&srv_val) {
            server.enabled = enabled;
            server.targets = norm_targets.clone();
            mcp_hub::hub_upsert_server(&srv_name, server)?;
            if !imported_mcps.contains(&srv_name) {
                imported_mcps.push(srv_name.clone());
            }
            if !plugin_mcps.contains(&srv_name) {
                plugin_mcps.push(srv_name);
            }
        }
    }

    // 2) 从 <dir>/skills/* 导入 Skill（或若根目录本身有 SKILL.md 则作为同名 Skill 导入）
    let skills_sub = dir.join("skills");
    if skills_sub.is_dir() {
        let mut entries: Vec<_> = fs::read_dir(&skills_sub)
            .map_err(|e| i18n::msgf("file.read_dir_failed", &[("detail", &e.to_string())]))?
            .flatten()
            .collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let p = entry.path();
            if p.is_dir() && has_skill_md(&p) {
                let sname = entry.file_name().to_string_lossy().to_string();
                skill_hub::skill_hub_upsert(
                    &sname,
                    None,
                    None,
                    Some(&p),
                    norm_targets.clone(),
                    enabled,
                )?;
                if !imported_skills.contains(&sname) {
                    imported_skills.push(sname.clone());
                }
                if !plugin_skills.contains(&sname) {
                    plugin_skills.push(sname);
                }
            }
        }
    } else if has_skill_md(dir) {
        skill_hub::skill_hub_upsert(
            &plugin_name,
            None,
            None,
            Some(dir),
            norm_targets.clone(),
            enabled,
        )?;
        imported_skills.push(plugin_name.clone());
        if !plugin_skills.contains(&plugin_name) {
            plugin_skills.push(plugin_name.clone());
        }
    }

    if plugin_mcps.is_empty() && plugin_skills.is_empty() {
        return Err(i18n::msgf(
            "plugin.import_empty",
            &[("path", &dir.display().to_string())],
        ));
    }

    let plugin = HubPlugin {
        description: manifest.as_ref().and_then(|m| m.description.clone()),
        version: manifest.as_ref().and_then(|m| m.version.clone()),
        mcps: plugin_mcps,
        skills: plugin_skills,
        enabled,
        targets: norm_targets,
    };
    plugin_hub_upsert(&plugin_name, plugin)?;

    Ok(PluginImportReport {
        name: plugin_name,
        imported_mcps,
        imported_skills,
    })
}

// ---------------------------------------------------------------------------
// 单元测试
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TempEnv {
        root: PathBuf,
        saved: Vec<(&'static str, Option<String>)>,
    }

    impl TempEnv {
        fn new(tag: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root = std::env::temp_dir().join(format!("loom_plugin_hub_test_{tag}_{nanos}"));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("hub")).unwrap();
            fs::create_dir_all(root.join("zcode")).unwrap();
            fs::create_dir_all(root.join("opencode")).unwrap();
            fs::create_dir_all(root.join("mcode")).unwrap();
            fs::create_dir_all(root.join("agy")).unwrap();
            fs::create_dir_all(root.join("agents_skills")).unwrap();
            fs::create_dir_all(root.join("opencode_skills")).unwrap();
            fs::create_dir_all(root.join("mcode_skills")).unwrap();
            fs::create_dir_all(root.join("agy_skills")).unwrap();

            let hub_dir = root.join("hub");
            let zcode_dir = root.join("zcode");
            let mcode_dir = root.join("mcode");
            let agy_skills = root.join("agy_skills");
            let oc_skills = root.join("opencode_skills");
            let mc_skills = root.join("mcode_skills");
            let zc_skills = root.join("agents_skills");
            let cfg_path = root.join("loom.json");
            let vars: Vec<(&'static str, PathBuf)> = vec![
                ("LOOM_MCP_HUB_DIR", hub_dir.clone()),
                ("LOOM_SKILL_HUB_DIR", hub_dir.clone()),
                ("LOOM_PLUGIN_HUB_DIR", hub_dir),
                ("LOOM_CONFIG_PATH", cfg_path),
                ("ZCODE_DATA_BASE_DIR", zcode_dir),
                ("MINIMAX_DATA_DIR", mcode_dir),
                ("LOOM_AGENTS_SKILLS_DIR", zc_skills),
                ("LOOM_OPENCODE_SKILLS_DIR", oc_skills),
                ("LOOM_MCODE_SKILLS_DIR", mc_skills),
                ("LOOM_AGY_SKILLS_DIR", agy_skills),
            ];
            let mut saved = Vec::new();
            for (k, v) in vars {
                saved.push((k, std::env::var(k).ok()));
                std::env::set_var(k, v);
            }
            Self { root, saved }
        }
    }

    impl Drop for TempEnv {
        fn drop(&mut self) {
            for (k, prev) in &self.saved {
                match prev {
                    Some(v) => std::env::set_var(k, v),
                    None => std::env::remove_var(k),
                }
            }
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn sample_mcp(cmd: &str) -> mcp_hub::HubServer {
        mcp_hub::HubServer {
            transport: "stdio".to_string(),
            command: Some(cmd.to_string()),
            args: vec!["-y".to_string(), format!("{cmd}-pkg")],
            enabled: true,
            targets: vec!["all".to_string()],
            ..Default::default()
        }
    }

    #[test]
    fn test_plugin_fanout_and_shared_component_union() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap();
        let env = TempEnv::new("shared_union");

        mcp_hub::hub_upsert_server("loom-dispatch", sample_mcp("npx")).unwrap();
        skill_hub::skill_hub_upsert(
            "zcode-flash",
            Some("Async zcode dispatch"),
            Some("# Body"),
            None,
            vec!["all".to_string()],
            true,
        )
        .unwrap();
        skill_hub::skill_hub_upsert(
            "mcode-helper",
            Some("Mcode helper"),
            Some("# Helper"),
            None,
            vec!["all".to_string()],
            true,
        )
        .unwrap();

        // Plugin A 只扇出到 zcode；Plugin B 共享 loom-dispatch，扇出到 mcode
        plugin_hub_upsert(
            "pack-a",
            HubPlugin {
                description: Some("Pack A".into()),
                version: Some("1.0.0".into()),
                mcps: vec!["loom-dispatch".into()],
                skills: vec!["zcode-flash".into()],
                enabled: true,
                targets: vec!["zcode".into()],
            },
        )
        .unwrap();

        plugin_hub_upsert(
            "pack-b",
            HubPlugin {
                description: Some("Pack B".into()),
                version: Some("1.0.0".into()),
                mcps: vec!["loom-dispatch".into()],
                skills: vec!["mcode-helper".into()],
                enabled: true,
                targets: vec!["mcode".into()],
            },
        )
        .unwrap();

        // loom-dispatch 的 targets 应自动协调为 ["zcode", "mcode"]
        let shared_srv = mcp_hub::hub_get_server("loom-dispatch").unwrap();
        assert_eq!(shared_srv.targets, vec!["zcode", "mcode"]);
        assert!(shared_srv.enabled);

        let sync_rep = plugin_hub_sync(None, false).unwrap();
        assert_eq!(sync_rep.failed, 0);
        assert_eq!(sync_rep.written, 4); // loom-dispatch -> 2 agents, 2 skills -> 1 each

        assert!(env.root.join("zcode").join("cli").join("setting.json").is_file());
        assert!(env.root.join("mcode").join("mcp.json").is_file());
        assert!(env.root.join("agents_skills").join("zcode-flash").join("SKILL.md").is_file());
        assert!(env.root.join("mcode_skills").join("mcode-helper").join("SKILL.md").is_file());

        // 停用 pack-a 后重新同步：zcode-flash 与 zcode 侧 loom-dispatch 被精准回收，mcode 侧完好保留
        let mut pack_a = plugin_hub_get("pack-a").unwrap();
        pack_a.enabled = false;
        plugin_hub_upsert("pack-a", pack_a).unwrap();

        let shared_after = mcp_hub::hub_get_server("loom-dispatch").unwrap();
        assert_eq!(shared_after.targets, vec!["mcode"]);
        assert!(shared_after.enabled);

        let rep2 = plugin_hub_sync(None, false).unwrap();
        assert_eq!(rep2.failed, 0);
        assert_eq!(rep2.removed, 2); // loom-dispatch@zcode + zcode-flash@zcode
        assert!(!env.root.join("agents_skills").join("zcode-flash").exists());
        assert!(env.root.join("mcode_skills").join("mcode-helper").join("SKILL.md").is_file());

        let zcode_json: Value = serde_json::from_str(
            &fs::read_to_string(env.root.join("zcode").join("cli").join("setting.json")).unwrap(),
        )
        .unwrap();
        assert!(zcode_json["mcp"]["servers"].get("loom-dispatch").is_none());
        let mc_json: Value = serde_json::from_str(
            &fs::read_to_string(env.root.join("mcode").join("mcp.json")).unwrap(),
        )
        .unwrap();
        assert!(mc_json["mcpServers"].get("loom-dispatch").is_some());
    }

    #[test]
    fn test_plugin_import_dir_and_delete_modes() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap();
        let env = TempEnv::new("import_delete");

        // 构造一个包含 .claude-plugin/plugin.json、.mcp.json 与 skills/ 的本地插件目录
        let bundle = env.root.join("zcode-dispatch-bundle");
        fs::create_dir_all(bundle.join(".claude-plugin")).unwrap();
        fs::create_dir_all(bundle.join("skills").join("dispatch-skill")).unwrap();
        fs::write(
            bundle.join(".claude-plugin").join("plugin.json"),
            r#"{"name":"zcode-dispatch","version":"0.2.0","description":"Bundle test"}"#,
        )
        .unwrap();
        fs::write(
            bundle.join(".mcp.json"),
            r#"{"mcpServers":{"dispatch-mcp":{"command":"node","args":["server.js"]}}}"#,
        )
        .unwrap();
        fs::write(
            bundle.join("skills").join("dispatch-skill").join("SKILL.md"),
            "---\nname: dispatch-skill\ndescription: demo\n---\n# Hi",
        )
        .unwrap();

        let imp = plugin_hub_import_dir(&bundle, None, vec!["mcode".into()], true).unwrap();
        assert_eq!(imp.name, "zcode-dispatch");
        assert_eq!(imp.imported_mcps, vec!["dispatch-mcp"]);
        assert_eq!(imp.imported_skills, vec!["dispatch-skill"]);

        let ov = plugin_hub_overview().unwrap();
        assert_eq!(ov.plugins.len(), 1);
        assert_eq!(ov.plugins[0].states[0].state, "pending");

        let srep = plugin_hub_sync_filtered(None, Some("zcode-dispatch"), false).unwrap();
        assert_eq!(srep.written, 2);
        assert_eq!(srep.failed, 0);

        let ov_after = plugin_hub_overview().unwrap();
        assert_eq!(ov_after.plugins[0].states[0].state, "synced");

        // 彻底删除插件并清理独占组件，随后全量 sync 回收
        let del = plugin_hub_delete("zcode-dispatch", true).unwrap();
        assert!(del.removed);
        assert_eq!(del.purged_mcps, vec!["dispatch-mcp"]);
        assert_eq!(del.purged_skills, vec!["dispatch-skill"]);

        let reclaim_rep = plugin_hub_sync(None, false).unwrap();
        assert_eq!(reclaim_rep.removed, 2);
        assert!(!env.root.join("mcode_skills").join("dispatch-skill").exists());
    }

    #[test]
    fn test_plugin_missing_component_detection() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap();
        let _env = TempEnv::new("missing_dep");

        plugin_hub_upsert(
            "broken-pack",
            HubPlugin {
                mcps: vec!["ghost-mcp".into()],
                skills: vec!["ghost-skill".into()],
                enabled: true,
                targets: vec!["mcode".into()],
                ..Default::default()
            },
        )
        .unwrap();

        let ov = plugin_hub_overview().unwrap();
        assert_eq!(ov.plugins[0].missing_mcps, vec!["ghost-mcp"]);
        assert_eq!(ov.plugins[0].missing_skills, vec!["ghost-skill"]);
        assert_eq!(ov.plugins[0].states[0].state, "invalid");

        let rep = plugin_hub_sync_filtered(None, Some("broken-pack"), false).unwrap();
        assert_eq!(rep.failed, 2);
    }

    #[test]
    fn test_plugin_delete_dissolve_and_shared_purge_protection() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap();
        let _env = TempEnv::new("purge_protect");

        mcp_hub::hub_upsert_server("shared-mcp", sample_mcp("npx")).unwrap();
        skill_hub::skill_hub_upsert("skill-a", Some("A"), Some("# A"), None, vec!["all".into()], true).unwrap();
        skill_hub::skill_hub_upsert("skill-b", Some("B"), Some("# B"), None, vec!["all".into()], true).unwrap();

        plugin_hub_upsert(
            "plug-a",
            HubPlugin {
                mcps: vec!["shared-mcp".into()],
                skills: vec!["skill-a".into()],
                enabled: true,
                targets: vec!["zcode".into()],
                ..Default::default()
            },
        )
        .unwrap();
        plugin_hub_upsert(
            "plug-b",
            HubPlugin {
                mcps: vec!["shared-mcp".into()],
                skills: vec!["skill-b".into()],
                enabled: true,
                targets: vec!["mcode".into()],
                ..Default::default()
            },
        )
        .unwrap();

        // 1) 仅解散 plug-a：skill-a 与 shared-mcp 均保留在 hub 中
        let del_dissolve = plugin_hub_delete("plug-a", false).unwrap();
        assert!(del_dissolve.removed);
        assert!(del_dissolve.purged_mcps.is_empty());
        assert!(del_dissolve.purged_skills.is_empty());
        assert!(mcp_hub::hub_get_server("shared-mcp").is_ok());
        assert!(skill_hub::skill_hub_overview().unwrap().skills.iter().any(|s| s.name == "skill-a"));

        // 重新加回 plug-a，再彻底卸载 plug-a（purge_exclusive = true）：
        // 独占的 skill-a 被移除，而 plug-b 仍在用的 shared-mcp 必须受到保护且 targets 收敛为 ["mcode"]
        plugin_hub_upsert(
            "plug-a",
            HubPlugin {
                mcps: vec!["shared-mcp".into()],
                skills: vec!["skill-a".into()],
                enabled: true,
                targets: vec!["zcode".into()],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(mcp_hub::hub_get_server("shared-mcp").unwrap().targets, vec!["zcode", "mcode"]);

        let del_purge = plugin_hub_delete("plug-a", true).unwrap();
        assert!(del_purge.removed);
        assert!(del_purge.purged_mcps.is_empty());
        assert_eq!(del_purge.purged_skills, vec!["skill-a"]);
        assert!(mcp_hub::hub_get_server("shared-mcp").is_ok());
        assert_eq!(mcp_hub::hub_get_server("shared-mcp").unwrap().targets, vec!["mcode"]);
        assert!(!skill_hub::skill_hub_overview().unwrap().skills.iter().any(|s| s.name == "skill-a"));
    }
}
