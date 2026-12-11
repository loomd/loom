//! Skill 中转站（Hub）同步内核（spec 095-087h）。
//!
//! - `~/.loom/skills/<name>/` 为 Skill 文件夹真身（含 `SKILL.md` 及 `references/`、`scripts/` 等附属文件），
//!   `~/.loom/skill-hub.json` 存放分发元数据（`enabled` / `targets`），
//!   `~/.loom/skill-ledger.json` 记录每个 `(skill, agent)` 上次写入时的目录内容指纹。
//! - 支持目录指纹三方对比（hub / Agent / 台账）、原子目录替换拷贝、外部修改冲突保护、
//!   删除精准回收、磁盘直接写入的自动纳管，以及从各 Agent 一键收集存量 Skill。

use crate::cli_install;
use crate::i18n;
use crate::mcp;
use crate::mcp_hub::{
    compare_state, AgentSyncState, HubCollectReport, HubServerDiff, HubSyncAction, HubSyncReport,
};
use crate::skill_console;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

pub const SKILL_HUB_FILE_NAME: &str = "skill-hub.json";
pub const SKILL_LEDGER_FILE_NAME: &str = "skill-ledger.json";
pub const SKILL_DIR_NAME: &str = "skills";
const RESERVED_NAMES: &[&str] = &["loom", "loom-hub"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HubSkillEntry {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_targets")]
    pub targets: Vec<String>,
}

fn default_true() -> bool {
    true
}

fn default_targets() -> Vec<String> {
    vec!["all".to_string()]
}

impl Default for HubSkillEntry {
    fn default() -> Self {
        Self {
            enabled: true,
            targets: default_targets(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SkillHubFile {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub skills: BTreeMap<String, HubSkillEntry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SkillHubLedger {
    #[serde(default = "default_version")]
    pub version: u32,
    /// skill_name -> agent -> 写入时的目录内容指纹
    #[serde(default)]
    pub snapshots: BTreeMap<String, BTreeMap<String, String>>,
}

fn default_version() -> u32 {
    1
}

// ---------------------------------------------------------------------------
// 路径、名称校验与读写
// ---------------------------------------------------------------------------

/// Skill 中转站目录：`LOOM_SKILL_HUB_DIR` > `LOOM_MCP_HUB_DIR` > `~/.loom`。
pub fn skill_hub_dir() -> Result<PathBuf, String> {
    for key in ["LOOM_SKILL_HUB_DIR", "LOOM_MCP_HUB_DIR"] {
        if let Ok(dir) = std::env::var(key) {
            if !dir.trim().is_empty() {
                return Ok(PathBuf::from(dir.trim()));
            }
        }
    }
    cli_install::loom_home_dir().ok_or_else(|| i18n::msg("hub.dir_unresolved"))
}

pub fn skill_hub_file_path() -> Result<PathBuf, String> {
    Ok(skill_hub_dir()?.join(SKILL_HUB_FILE_NAME))
}

pub fn skill_ledger_file_path() -> Result<PathBuf, String> {
    Ok(skill_hub_dir()?.join(SKILL_LEDGER_FILE_NAME))
}

pub fn skill_hub_skills_dir() -> Result<PathBuf, String> {
    Ok(skill_hub_dir()?.join(SKILL_DIR_NAME))
}

fn is_reserved_name(name: &str) -> bool {
    RESERVED_NAMES.iter().any(|r| r.eq_ignore_ascii_case(name))
}

pub fn validate_skill_name(raw: &str) -> Result<String, String> {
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
        return Err(i18n::msg("skill.name_invalid"));
    }
    if is_reserved_name(trimmed) {
        return Err(i18n::msgf("skill.name_reserved", &[("name", trimmed)]));
    }
    Ok(trimmed.to_string())
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path, default: fn() -> T) -> Result<T, String> {
    if !path.is_file() {
        return Ok(default());
    }
    let content =
        fs::read_to_string(path).map_err(|e| i18n::msgf("mcp.read_failed", &[("detail", &e.to_string())]))?;
    serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .map_err(|e| i18n::msgf("mcp.source_parse_error", &[("detail", &e.to_string())]))
}

pub fn load_skill_hub() -> Result<SkillHubFile, String> {
    read_json(&skill_hub_file_path()?, SkillHubFile::default)
}

pub fn save_skill_hub(file: &SkillHubFile) -> Result<(), String> {
    let path = skill_hub_file_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }
    let root = serde_json::to_value(file).map_err(|e| e.to_string())?;
    mcp::write_atomic(&path, &root)
}

pub fn load_skill_ledger() -> Result<SkillHubLedger, String> {
    read_json(&skill_ledger_file_path()?, SkillHubLedger::default)
}

pub fn save_skill_ledger(ledger: &SkillHubLedger) -> Result<(), String> {
    let path = skill_ledger_file_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }
    let root = serde_json::to_value(ledger).map_err(|e| e.to_string())?;
    mcp::write_atomic(&path, &root)
}

/// 扫描 `~/.loom/skills/` 磁盘目录：自动纳管 Agent 或用户在磁盘新创建且尚不在 `skill-hub.json` 中的 Skill。
fn reconcile_disk_skills(hub: &mut SkillHubFile) -> Result<bool, String> {
    let root = skill_hub_skills_dir()?;
    if !root.is_dir() {
        return Ok(false);
    }
    let mut changed = false;
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let raw_name = entry.file_name().to_string_lossy().to_string();
            let Ok(name) = validate_skill_name(&raw_name) else {
                continue;
            };
            if !path.join("SKILL.md").is_file() {
                continue;
            }
            if let std::collections::btree_map::Entry::Vacant(e) = hub.skills.entry(name) {
                e.insert(HubSkillEntry::default());
                changed = true;
            }
        }
    }
    if changed {
        save_skill_hub(hub)?;
    }
    Ok(changed)
}

// ---------------------------------------------------------------------------
// 目录内容指纹与原子拷贝
// ---------------------------------------------------------------------------

fn fnv1a_64_update(mut hash: u64, bytes: &[u8]) -> u64 {
    const FNV_PRIME: u64 = 0x1000_0000_01b3;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

fn collect_files_sorted(root: &Path, cur: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(rd) = fs::read_dir(cur) else {
        return;
    };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with(".loom_tmp_") || name.ends_with(".tmp") {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_files_sorted(root, &path, out);
        } else if path.is_file() {
            if let Ok(rel) = path.strip_prefix(root) {
                let rel_norm = rel
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy().to_string())
                    .collect::<Vec<_>>()
                    .join("/");
                out.push((rel_norm, path));
            }
        }
    }
}

/// 计算 Skill 目录的确定性内容指纹（包含所有子文件的相对路径与字节内容）。
/// 目录不存在或无任何文件时返回 `None`。
pub fn dir_fingerprint(dir: &Path) -> Option<String> {
    if !dir.is_dir() {
        return None;
    }
    let mut files = Vec::new();
    collect_files_sorted(dir, dir, &mut files);
    if files.is_empty() {
        return None;
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let mut h1: u64 = 0xcbf2_9ce4_8422_2325;
    let mut h2: u64 = 0xaf63_bd4c_8601_b7df;
    let mut total_bytes: u64 = 0;

    for (rel, path) in &files {
        let bytes = fs::read(path).ok()?;
        total_bytes = total_bytes.saturating_add(bytes.len() as u64);
        h1 = fnv1a_64_update(h1, rel.as_bytes());
        h1 = fnv1a_64_update(h1, &[0]);
        h1 = fnv1a_64_update(h1, &bytes);
        h1 = fnv1a_64_update(h1, &[0xff]);

        h2 = fnv1a_64_update(h2, &(bytes.len() as u64).to_le_bytes());
        h2 = fnv1a_64_update(h2, rel.as_bytes());
        h2 = fnv1a_64_update(h2, &bytes);
    }

    Some(format!("{:016x}{:016x}:{}:{}", h1, h2, files.len(), total_bytes))
}

fn count_dir_files(dir: &Path) -> usize {
    if !dir.is_dir() {
        return 0;
    }
    let mut files = Vec::new();
    collect_files_sorted(dir, dir, &mut files);
    files.len()
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| {
        i18n::msgf("file.write_failed", &[("path", &dst.display().to_string()), ("detail", &e.to_string())])
    })?;
    let rd = fs::read_dir(src).map_err(|e| i18n::msgf("mcp.read_failed", &[("detail", &e.to_string())]))?;
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with(".loom_tmp_") || name.ends_with(".tmp") {
            continue;
        }
        let s = entry.path();
        let d = dst.join(&name);
        if s.is_dir() {
            copy_dir_recursive(&s, &d)?;
        } else if s.is_file() {
            fs::copy(&s, &d).map_err(|e| {
                i18n::msgf("file.write_failed", &[("path", &d.display().to_string()), ("detail", &e.to_string())])
            })?;
        }
    }
    Ok(())
}

/// 将 `src` 目录完整原子拷贝到 `dest_root/<name>`（先拷入 `.loom_tmp_<name>`，成功后再替换目标目录）。
fn copy_skill_dir_atomic(src: &Path, dest_root: &Path, name: &str) -> Result<(), String> {
    fs::create_dir_all(dest_root).map_err(|e| {
        i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())])
    })?;
    let tmp = dest_root.join(format!(".loom_tmp_{}", name));
    if tmp.exists() {
        let _ = fs::remove_dir_all(&tmp);
    }
    if let Err(e) = copy_dir_recursive(src, &tmp) {
        let _ = fs::remove_dir_all(&tmp);
        return Err(e);
    }
    let dest = dest_root.join(name);
    if dest.exists() {
        fs::remove_dir_all(&dest).map_err(|e| {
            let _ = fs::remove_dir_all(&tmp);
            i18n::msgf("file.write_failed", &[("path", &dest.display().to_string()), ("detail", &e.to_string())])
        })?;
    }
    fs::rename(&tmp, &dest).map_err(|e| {
        let _ = fs::remove_dir_all(&tmp);
        i18n::msgf("agent.rename_failed", &[("file", &dest.display().to_string()), ("detail", &e.to_string())])
    })?;
    Ok(())
}

/// 将用户输入的 targets 解析为可写 Skill Agent 列表（`"all"` 展开为全部可写 Agent）。
pub fn resolve_skill_targets(targets: &[String]) -> Vec<String> {
    let editable = skill_console::editable_skill_agents();
    if targets.iter().any(|t| t.trim().eq_ignore_ascii_case("all")) {
        return editable.into_iter().map(str::to_string).collect();
    }
    let mut out = Vec::new();
    for t in targets {
        let name = mcp::normalize_agent_name(t);
        if editable.contains(&name.as_str()) && !out.contains(&name) {
            out.push(name);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// 三方状态判定
// ---------------------------------------------------------------------------

fn skill_states(
    name: &str,
    entry: Option<&HubSkillEntry>,
    hub_fp: Option<&str>,
    ledger: &SkillHubLedger,
) -> Vec<AgentSyncState> {
    let snapshots = ledger.snapshots.get(name).cloned().unwrap_or_default();
    let targets = entry.map(|e| resolve_skill_targets(&e.targets)).unwrap_or_default();
    let mut agents = targets.clone();
    for agent in snapshots.keys() {
        if !agents.contains(agent) {
            agents.push(agent.clone());
        }
    }

    let editable = skill_console::editable_skill_agents();
    agents
        .into_iter()
        .map(|agent| {
            let make_state = |state: &str, detail: String| AgentSyncState {
                agent: agent.clone(),
                state: state.to_string(),
                detail,
            };
            if !editable.contains(&agent.as_str()) {
                return make_state("invalid", i18n::msgf("agent.unsupported", &[("name", &agent)]));
            }
            let Ok(agent_root) = skill_console::editable_skill_root(&agent) else {
                return make_state("invalid", i18n::msgf("agent.unsupported", &[("name", &agent)]));
            };
            let current_fp = dir_fingerprint(&agent_root.join(name)).map(Value::String);
            let snap_val = snapshots.get(&agent).cloned().map(Value::String);

            let Some(ent) = entry else {
                // hub 中已删除：台账有快照即待回收。
                return match (current_fp.as_ref(), snap_val.as_ref()) {
                    (Some(cur), Some(snap)) if cur == snap => make_state("pending_remove", String::new()),
                    (Some(_), Some(_)) => make_state("conflict", i18n::msg("skill.drift_detail")),
                    _ => make_state("clean", String::new()),
                };
            };

            let Some(fp) = hub_fp else {
                return make_state(
                    "invalid",
                    i18n::msgf("skill.dir_not_found", &[("name", name)]),
                );
            };
            let target_val = Value::String(fp.to_string());
            let deliver = ent.enabled && targets.contains(&agent);
            let (raw_state, raw_detail) = compare_state(&target_val, current_fp.as_ref(), snap_val.as_ref(), deliver);
            // 将 mcp_hub 的通用冲突提示翻译为贴合 Skill 的本地化提示。
            let detail = match (raw_state, current_fp.is_some(), snap_val.is_some()) {
                ("conflict", true, true) => i18n::msg("skill.drift_detail"),
                ("conflict", true, false) => i18n::msg("skill.shadow_detail"),
                ("synced", true, false) => i18n::msg("skill.adopt_detail"),
                _ => raw_detail,
            };
            make_state(raw_state, detail)
        })
        .collect()
}

// ---------------------------------------------------------------------------
// CRUD、总览与 diff
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct HubSkillView {
    pub name: String,
    pub dir_path: String,
    pub skill_md_path: Option<String>,
    pub description: Option<String>,
    pub version: Option<String>,
    pub enabled: bool,
    pub targets: Vec<String>,
    pub file_count: usize,
    pub states: Vec<AgentSyncState>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SkillHubOverview {
    pub hub_file: String,
    pub ledger_file: String,
    pub skills_dir: String,
    pub skills: Vec<HubSkillView>,
}

pub fn skill_hub_overview() -> Result<SkillHubOverview, String> {
    let mut hub = load_skill_hub()?;
    reconcile_disk_skills(&mut hub)?;
    let ledger = load_skill_ledger()?;
    let skills_root = skill_hub_skills_dir()?;

    let mut names: Vec<String> = hub.skills.keys().cloned().collect();
    for name in ledger.snapshots.keys() {
        if !hub.skills.contains_key(name) {
            names.push(name.clone());
        }
    }

    let skills = names
        .into_iter()
        .map(|name| {
            let entry = hub.skills.get(&name);
            let dir = skills_root.join(&name);
            let hub_fp = entry.and_then(|_| dir_fingerprint(&dir));
            let states = skill_states(&name, entry, hub_fp.as_deref(), &ledger);
            match entry {
                Some(ent) => {
                    let md_path = dir.join("SKILL.md");
                    let content = fs::read_to_string(&md_path).ok();
                    let description = content
                        .as_deref()
                        .and_then(|c| skill_console::parse_frontmatter_field(c, "description"));
                    let version = content
                        .as_deref()
                        .and_then(|c| skill_console::parse_frontmatter_field(c, "version"));
                    HubSkillView {
                        name,
                        dir_path: dir.to_string_lossy().to_string(),
                        skill_md_path: md_path.is_file().then(|| md_path.to_string_lossy().to_string()),
                        description,
                        version,
                        enabled: ent.enabled,
                        targets: ent.targets.clone(),
                        file_count: count_dir_files(&dir),
                        states,
                    }
                }
                None => HubSkillView {
                    name,
                    dir_path: String::new(),
                    skill_md_path: None,
                    description: None,
                    version: None,
                    enabled: false,
                    targets: Vec::new(),
                    file_count: 0,
                    states,
                },
            }
        })
        .collect();

    Ok(SkillHubOverview {
        hub_file: skill_hub_file_path()?.to_string_lossy().to_string(),
        ledger_file: skill_ledger_file_path()?.to_string_lossy().to_string(),
        skills_dir: skills_root.to_string_lossy().to_string(),
        skills,
    })
}

fn render_skill_md(name: &str, description: Option<&str>, body: Option<&str>) -> String {
    let desc = description
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Custom skill managed by Loom Skill Hub");
    let escaped_desc = desc.replace('"', "\\\"");
    let content = body
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("# {}\n\nDescribe when and how agents should use this skill.\n", name));
    format!(
        "---\nname: {}\nversion: 0.1.0\ndescription: \"{}\"\n---\n\n{}\n",
        name, escaped_desc, content
    )
}

/// 新增或更新 Skill 中转站条目。
/// - `from_dir` 存在时复制整个目录作为中转站真身；
/// - 若仅更新配置（`description` 与 `body` 均为 None 且 `SKILL.md` 已存在），保留原有文件不动；
/// - 否则按模板写出/更新 `SKILL.md`。返回中转站 `SKILL.md` 路径。
pub fn skill_hub_upsert(
    name: &str,
    description: Option<&str>,
    body: Option<&str>,
    from_dir: Option<&Path>,
    targets: Vec<String>,
    enabled: bool,
) -> Result<String, String> {
    let name = validate_skill_name(name)?;
    let skills_root = skill_hub_skills_dir()?;
    let target_dir = skills_root.join(&name);
    let md_path = target_dir.join("SKILL.md");

    if let Some(src) = from_dir {
        if !src.is_dir() || !src.join("SKILL.md").is_file() {
            return Err(i18n::msgf(
                "skill.md_missing",
                &[("path", &src.display().to_string())],
            ));
        }
        // 若传入的源目录本身就是中转站目录，直接跳过复制。
        if src != target_dir.as_path() {
            copy_skill_dir_atomic(src, &skills_root, &name)?;
        }
    } else if !md_path.is_file() || description.is_some() || body.is_some() {
        fs::create_dir_all(&target_dir).map_err(|e| {
            i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())])
        })?;
        let rendered = render_skill_md(&name, description, body);
        fs::write(&md_path, rendered).map_err(|e| {
            i18n::msgf("file.write_failed", &[("path", &md_path.display().to_string()), ("detail", &e.to_string())])
        })?;
    }

    let mut hub = load_skill_hub()?;
    hub.skills.insert(name, HubSkillEntry { enabled, targets });
    save_skill_hub(&hub)?;
    Ok(md_path.to_string_lossy().to_string())
}

/// 从中转站删除 Skill（同步删掉 `~/.loom/skills/<name>` 与 metadata，台账快照保留待下次 sync 回收）。
pub fn skill_hub_delete(name: &str) -> Result<bool, String> {
    let name = validate_skill_name(name)?;
    let mut hub = load_skill_hub()?;
    let mut removed = hub.skills.remove(&name).is_some();
    let dir = skill_hub_skills_dir()?.join(&name);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| {
            i18n::msgf("file.write_failed", &[("path", &dir.display().to_string()), ("detail", &e.to_string())])
        })?;
        removed = true;
    }
    if removed {
        save_skill_hub(&hub)?;
    }
    Ok(removed)
}

pub fn skill_hub_diff() -> Result<Vec<HubServerDiff>, String> {
    let mut hub = load_skill_hub()?;
    reconcile_disk_skills(&mut hub)?;
    let ledger = load_skill_ledger()?;
    let skills_root = skill_hub_skills_dir()?;

    let mut names: Vec<String> = hub.skills.keys().cloned().collect();
    for name in ledger.snapshots.keys() {
        if !hub.skills.contains_key(name) {
            names.push(name.clone());
        }
    }

    Ok(names
        .into_iter()
        .map(|name| {
            let entry = hub.skills.get(&name);
            let fp = entry.and_then(|_| dir_fingerprint(&skills_root.join(&name)));
            HubServerDiff {
                states: skill_states(&name, entry, fp.as_deref(), &ledger),
                name,
            }
        })
        .collect())
}

// ---------------------------------------------------------------------------
// 同步执行与回收
// ---------------------------------------------------------------------------

pub fn skill_hub_sync(agent_filter: Option<&str>, force: bool) -> Result<HubSyncReport, String> {
    skill_hub_sync_filtered(agent_filter, None, force)
}

pub fn skill_hub_sync_filtered(
    agent_filter: Option<&str>,
    skill_filter: Option<&str>,
    force: bool,
) -> Result<HubSyncReport, String> {
    let mut hub = load_skill_hub()?;
    reconcile_disk_skills(&mut hub)?;
    let mut ledger = load_skill_ledger()?;
    let skills_root = skill_hub_skills_dir()?;
    let filter_agent = agent_filter.map(mcp::normalize_agent_name);
    let filter_skill = skill_filter.map(str::trim).filter(|s| !s.is_empty());
    let mut report = HubSyncReport::default();

    // 1) hub 内条目（含停用/目标摘除的回收判定）。
    for (name, entry) in &hub.skills {
        if let Some(wanted) = filter_skill {
            if name != wanted {
                continue;
            }
        }
        let src_dir = skills_root.join(name);
        let hub_fp = dir_fingerprint(&src_dir);
        let mut states = skill_states(name, Some(entry), hub_fp.as_deref(), &ledger);
        states.retain(|st| filter_agent.as_ref().map(|f| f == &st.agent).unwrap_or(true));
        let targets = resolve_skill_targets(&entry.targets);
        let deliver = entry.enabled;

        for st in states {
            let should_deliver = deliver && targets.iter().any(|t| t == &st.agent);
            let res = apply_skill_state(
                name,
                &src_dir,
                hub_fp.as_deref(),
                &st,
                should_deliver,
                force,
                &mut ledger,
                &mut report,
            );
            if let Err(e) = res {
                report.failed += 1;
                report.actions.push(HubSyncAction {
                    server: name.clone(),
                    agent: st.agent.clone(),
                    action: "failed".into(),
                    state: st.state.clone(),
                    detail: e,
                });
            }
        }
    }

    // 2) 台账孤儿（hub 已删除的 skill）。
    let orphan_skills: Vec<String> = ledger
        .snapshots
        .keys()
        .filter(|name| !hub.skills.contains_key(*name) && filter_skill.map(|w| w == name.as_str()).unwrap_or(true))
        .cloned()
        .collect();
    for name in orphan_skills {
        let agents: Vec<String> = ledger
            .snapshots
            .get(&name)
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        let mut dirty = false;
        for agent in agents {
            if let Some(f) = &filter_agent {
                if f != &agent {
                    continue;
                }
            }
            let Some(st) = skill_states(&name, None, None, &ledger)
                .into_iter()
                .find(|s| s.agent == agent)
            else {
                continue;
            };
            match st.state.as_str() {
                "pending_remove" => match reclaim_skill(&name, &agent) {
                    Ok(true) => {
                        if let Some(m) = ledger.snapshots.get_mut(&name) {
                            m.remove(&agent);
                        }
                        dirty = true;
                        report.removed += 1;
                        report.actions.push(HubSyncAction {
                            server: name.clone(),
                            agent,
                            action: "removed".into(),
                            state: st.state,
                            detail: String::new(),
                        });
                    }
                    Ok(false) => {
                        report.skipped += 1;
                        report.actions.push(HubSyncAction {
                            server: name.clone(),
                            agent,
                            action: "skipped".into(),
                            state: st.state,
                            detail: i18n::msg("skill.skip_unmanaged"),
                        });
                    }
                    Err(e) => {
                        report.failed += 1;
                        report.actions.push(HubSyncAction {
                            server: name.clone(),
                            agent,
                            action: "failed".into(),
                            state: st.state,
                            detail: e,
                        });
                    }
                },
                "conflict" if force => match reclaim_skill(&name, &agent) {
                    Ok(_) => {
                        if let Some(m) = ledger.snapshots.get_mut(&name) {
                            m.remove(&agent);
                        }
                        dirty = true;
                        report.removed += 1;
                        report.actions.push(HubSyncAction {
                            server: name.clone(),
                            agent,
                            action: "forced".into(),
                            state: st.state,
                            detail: String::new(),
                        });
                    }
                    Err(e) => {
                        report.failed += 1;
                        report.actions.push(HubSyncAction {
                            server: name.clone(),
                            agent,
                            action: "failed".into(),
                            state: st.state,
                            detail: e,
                        });
                    }
                },
                "clean" => {
                    if let Some(m) = ledger.snapshots.get_mut(&name) {
                        m.remove(&agent);
                    }
                    dirty = true;
                }
                _ => {
                    report.skipped += 1;
                    report.actions.push(HubSyncAction {
                        server: name.clone(),
                        agent,
                        action: "skipped".into(),
                        state: st.state,
                        detail: i18n::msg("skill.drift_detail"),
                    });
                }
            }
        }
        if dirty && ledger.snapshots.get(&name).map(|m| m.is_empty()).unwrap_or(true) {
            ledger.snapshots.remove(&name);
        }
    }

    let empties: Vec<String> = ledger
        .snapshots
        .iter()
        .filter(|(_, m)| m.is_empty())
        .map(|(k, _)| k.clone())
        .collect();
    for k in empties {
        ledger.snapshots.remove(&k);
    }
    save_skill_ledger(&ledger)?;
    Ok(report)
}

#[allow(clippy::too_many_arguments)]
fn apply_skill_state(
    name: &str,
    src_dir: &Path,
    hub_fp: Option<&str>,
    st: &AgentSyncState,
    should_deliver: bool,
    force: bool,
    ledger: &mut SkillHubLedger,
    report: &mut HubSyncReport,
) -> Result<(), String> {
    match st.state.as_str() {
        "synced" | "clean" => Ok(()),
        "pending" | "pending_update" if should_deliver => {
            commit_skill(name, src_dir, hub_fp, st, ledger, report, "written")
        }
        "pending" | "pending_update" | "pending_remove" if !should_deliver => {
            reclaim_or_skip_skill(name, st, force, ledger, report)
        }
        "conflict" => {
            if !force {
                report.skipped += 1;
                report.actions.push(HubSyncAction {
                    server: name.to_string(),
                    agent: st.agent.clone(),
                    action: "skipped".into(),
                    state: st.state.clone(),
                    detail: if st.detail.is_empty() {
                        i18n::msg("skill.drift_detail")
                    } else {
                        st.detail.clone()
                    },
                });
                return Ok(());
            }
            if should_deliver {
                commit_skill(name, src_dir, hub_fp, st, ledger, report, "forced")
            } else {
                reclaim_or_skip_skill(name, st, true, ledger, report)
            }
        }
        "invalid" => {
            report.skipped += 1;
            report.actions.push(HubSyncAction {
                server: name.to_string(),
                agent: st.agent.clone(),
                action: "skipped".into(),
                state: st.state.clone(),
                detail: st.detail.clone(),
            });
            Ok(())
        }
        _ if !should_deliver => reclaim_or_skip_skill(name, st, force, ledger, report),
        _ => Ok(()),
    }
}

fn commit_skill(
    name: &str,
    src_dir: &Path,
    hub_fp: Option<&str>,
    st: &AgentSyncState,
    ledger: &mut SkillHubLedger,
    report: &mut HubSyncReport,
    action_kind: &str,
) -> Result<(), String> {
    let fp = hub_fp.ok_or_else(|| i18n::msgf("skill.dir_not_found", &[("name", name)]))?;
    let agent_root = skill_console::editable_skill_root(&st.agent)?;
    copy_skill_dir_atomic(src_dir, &agent_root, name)?;
    ledger
        .snapshots
        .entry(name.to_string())
        .or_default()
        .insert(st.agent.clone(), fp.to_string());
    if action_kind == "written" {
        report.written += 1;
    }
    report.actions.push(HubSyncAction {
        server: name.to_string(),
        agent: st.agent.clone(),
        action: action_kind.into(),
        state: st.state.clone(),
        detail: String::new(),
    });
    Ok(())
}

fn reclaim_skill(name: &str, agent: &str) -> Result<bool, String> {
    if is_reserved_name(name) {
        return Err(i18n::msgf("skill.name_reserved", &[("name", name)]));
    }
    let root = skill_console::editable_skill_root(agent)?;
    let dir = root.join(name);
    if !dir.exists() {
        return Ok(false);
    }
    fs::remove_dir_all(&dir).map_err(|e| {
        i18n::msgf("file.write_failed", &[("path", &dir.display().to_string()), ("detail", &e.to_string())])
    })?;
    Ok(true)
}

fn reclaim_or_skip_skill(
    name: &str,
    st: &AgentSyncState,
    force: bool,
    ledger: &mut SkillHubLedger,
    report: &mut HubSyncReport,
) -> Result<(), String> {
    match reclaim_skill(name, &st.agent) {
        Ok(true) => {
            if let Some(m) = ledger.snapshots.get_mut(name) {
                m.remove(&st.agent);
            }
            if ledger.snapshots.get(name).map(|m| m.is_empty()).unwrap_or(false) {
                ledger.snapshots.remove(name);
            }
            report.removed += 1;
            report.actions.push(HubSyncAction {
                server: name.to_string(),
                agent: st.agent.clone(),
                action: if force && st.state == "conflict" {
                    "forced".into()
                } else {
                    "removed".into()
                },
                state: st.state.clone(),
                detail: String::new(),
            });
            Ok(())
        }
        Ok(false) => {
            report.skipped += 1;
            report.actions.push(HubSyncAction {
                server: name.to_string(),
                agent: st.agent.clone(),
                action: "skipped".into(),
                state: st.state.clone(),
                detail: i18n::msg("skill.skip_unmanaged"),
            });
            Ok(())
        }
        Err(e) => Err(e),
    }
}

// ---------------------------------------------------------------------------
// 存量收集导入
// ---------------------------------------------------------------------------

/// 一键收集各可写 Agent 全局目录下的存量 Skill 到 `~/.loom/skills/` 并登记台账快照（零反写 Agent）。
/// 跳过保留名（`loom` / `loom-hub`）、已停用（`SKILL.md.disabled`）及缺 `SKILL.md` 目录。
pub fn skill_hub_collect() -> Result<HubCollectReport, String> {
    let mut hub = load_skill_hub()?;
    reconcile_disk_skills(&mut hub)?;
    let mut ledger = load_skill_ledger()?;
    let skills_root = skill_hub_skills_dir()?;
    let mut report = HubCollectReport::default();

    type CollectCandidate = (String, PathBuf, Vec<(String, String)>);
    // name -> (指纹, 源目录, [(agent, fp)])
    let mut pending: BTreeMap<String, CollectCandidate> = BTreeMap::new();

    for row in skill_console::skills_overview() {
        if !row.editable {
            continue;
        }
        for skill in &row.skills {
            if is_reserved_name(&skill.name) || validate_skill_name(&skill.name).is_err() {
                continue;
            }
            if skill.state == "disabled" {
                report.skipped_disabled += 1;
                continue;
            }
            if skill.state != "enabled" {
                report.failed += 1;
                continue;
            }
            if hub.skills.contains_key(&skill.name) {
                report.skipped_existing += 1;
                continue;
            }
            let src_dir = PathBuf::from(&skill.dir_path);
            let Some(fp) = dir_fingerprint(&src_dir) else {
                report.failed += 1;
                continue;
            };
            match pending.get_mut(&skill.name) {
                None => {
                    pending.insert(
                        skill.name.clone(),
                        (fp.clone(), src_dir, vec![(row.agent.clone(), fp)]),
                    );
                }
                Some((exist_fp, _, agents)) => {
                    if exist_fp == &fp {
                        if !agents.iter().any(|(a, _)| a == &row.agent) {
                            agents.push((row.agent.clone(), fp));
                        }
                    } else {
                        report.conflicts += 1;
                    }
                }
            }
        }
    }

    for (name, (_, src_dir, origin)) in pending {
        copy_skill_dir_atomic(&src_dir, &skills_root, &name)?;
        let targets = origin.iter().map(|(a, _)| a.clone()).collect();
        hub.skills.insert(name.clone(), HubSkillEntry { enabled: true, targets });
        let snaps = ledger.snapshots.entry(name.clone()).or_default();
        for (agent, fp) in origin {
            snaps.insert(agent, fp);
        }
        report.imported += 1;
        report.names.push(name);
    }

    if report.imported > 0 {
        save_skill_hub(&hub)?;
        save_skill_ledger(&ledger)?;
    }
    Ok(report)
}

// ---------------------------------------------------------------------------
// 单元测试
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    struct SkillSandbox {
        root: PathBuf,
    }

    impl SkillSandbox {
        fn new(tag: &str) -> Self {
            let root = std::env::temp_dir().join(format!("loom-skill-hub-{}-{}", tag, std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).expect("create skill sandbox");
            std::env::set_var("LOOM_SKILL_HUB_DIR", root.join("hub"));
            std::env::set_var("LOOM_OPENCODE_SKILLS_DIR", root.join("opencode"));
            std::env::set_var("LOOM_MCODE_SKILLS_DIR", root.join("mcode"));
            std::env::set_var("LOOM_AGENTS_SKILLS_DIR", root.join("zcode"));
            std::env::set_var("LOOM_AGY_SKILLS_DIR", root.join("agy"));
            std::env::set_var("LOOM_CLAUDE_SKILLS_DIR", root.join("claude"));
            Self { root }
        }
    }

    impl Drop for SkillSandbox {
        fn drop(&mut self) {
            for key in [
                "LOOM_SKILL_HUB_DIR",
                "LOOM_OPENCODE_SKILLS_DIR",
                "LOOM_MCODE_SKILLS_DIR",
                "LOOM_AGENTS_SKILLS_DIR",
                "LOOM_AGY_SKILLS_DIR",
                "LOOM_CLAUDE_SKILLS_DIR",
            ] {
                std::env::remove_var(key);
            }
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn test_name_validation_and_reserved() {
        assert!(validate_skill_name("").is_err());
        assert!(validate_skill_name("../evil").is_err());
        assert!(validate_skill_name("a/b").is_err());
        assert!(validate_skill_name(".hidden").is_err());
        assert!(validate_skill_name("has space").is_err());
        assert!(validate_skill_name("loom").is_err());
        assert!(validate_skill_name("loom-hub").is_err());
        assert_eq!(validate_skill_name("my-skill").unwrap(), "my-skill");
    }

    #[test]
    fn test_multifile_sync_conflict_filter_and_reclaim() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let sb = SkillSandbox::new("sync");

        // 创建多文件 skill（含 references/guide.md）。
        let md_path = skill_hub_upsert(
            "api-style",
            Some("API conventions"),
            Some("# Rules\nAlways use JSON."),
            None,
            vec!["zcode".into(), "agy".into()],
            true,
        )
        .unwrap();
        assert!(Path::new(&md_path).is_file());
        let refs_dir = Path::new(&md_path).parent().unwrap().join("references");
        fs::create_dir_all(&refs_dir).unwrap();
        fs::write(refs_dir.join("guide.md"), "detail guide").unwrap();

        // 再建第二个 skill 验证 skill_filter 隔离。
        skill_hub_upsert(
            "lint-rule",
            Some("Lint rule"),
            Some("# Lint"),
            None,
            vec!["zcode".into()],
            true,
        )
        .unwrap();

        // zcode 下预先放置一个非 hub 托管 skill，确认回收不会误删。
        let foreign = sb.root.join("zcode").join("custom-local");
        fs::create_dir_all(&foreign).unwrap();
        fs::write(foreign.join("SKILL.md"), "---\nname: custom-local\n---\nhi").unwrap();

        let report = skill_hub_sync(None, false).unwrap();
        assert_eq!(report.written, 3, "{:?}", report.actions);
        assert!(sb.root.join("zcode").join("api-style").join("references").join("guide.md").is_file());
        assert!(sb.root.join("agy").join("api-style").join("SKILL.md").is_file());

        // 外部篡改 zcode 侧两个 skill，测试 skill_filter 仅强覆 api-style。
        fs::write(sb.root.join("zcode").join("api-style").join("SKILL.md"), "tampered").unwrap();
        fs::write(sb.root.join("zcode").join("lint-rule").join("SKILL.md"), "tampered-lint").unwrap();
        let diff = skill_hub_diff().unwrap();
        assert_eq!(
            diff.iter()
                .find(|d| d.name == "api-style")
                .unwrap()
                .states
                .iter()
                .find(|s| s.agent == "zcode")
                .unwrap()
                .state,
            "conflict"
        );

        let r_filtered = skill_hub_sync_filtered(None, Some("api-style"), true).unwrap();
        assert!(r_filtered.actions.iter().any(|a| a.server == "api-style" && a.action == "forced"));
        assert!(!r_filtered.actions.iter().any(|a| a.server == "lint-rule"));
        assert_eq!(
            fs::read_to_string(sb.root.join("zcode").join("lint-rule").join("SKILL.md")).unwrap(),
            "tampered-lint"
        );

        // 删除 api-style 并同步：精确回收 zcode 与 agy，非托管 custom-local 保持完整。
        assert!(skill_hub_delete("api-style").unwrap());
        let r_del = skill_hub_sync(None, false).unwrap();
        assert_eq!(r_del.removed, 2, "{:?}", r_del.actions);
        assert!(!sb.root.join("zcode").join("api-style").exists());
        assert!(!sb.root.join("agy").join("api-style").exists());
        assert!(foreign.join("SKILL.md").is_file());
    }

    #[test]
    fn test_disk_reconcile_and_collect() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let sb = SkillSandbox::new("collect");

        // 在 opencode 与 zcode 放置相同内容的 shared-skill、在 opencode 放置停用的 off-skill、
        // 放置保留名 loom、放置不同内容的 conflict-skill。
        for (agent, sub, content) in [
            ("opencode", "shared-skill", "---\nname: shared-skill\n---\nsame"),
            ("zcode", "shared-skill", "---\nname: shared-skill\n---\nsame"),
            ("opencode", "loom", "---\nname: loom\n---\nbuiltin"),
            ("opencode", "conflict-skill", "---\nname: conflict-skill\n---\nv1"),
            ("mcode", "conflict-skill", "---\nname: conflict-skill\n---\nv2"),
        ] {
            let d = sb.root.join(agent).join(sub);
            fs::create_dir_all(&d).unwrap();
            fs::write(d.join("SKILL.md"), content).unwrap();
        }
        let off_dir = sb.root.join("opencode").join("off-skill");
        fs::create_dir_all(&off_dir).unwrap();
        fs::write(off_dir.join("SKILL.md.disabled"), "---\nname: off-skill\n---\noff").unwrap();

        let report = skill_hub_collect().unwrap();
        assert_eq!(report.imported, 2);
        assert_eq!(report.skipped_disabled, 1);
        assert_eq!(report.conflicts, 1);

        let ov = skill_hub_overview().unwrap();
        let shared = ov.skills.iter().find(|s| s.name == "shared-skill").unwrap();
        assert_eq!(shared.targets, vec!["opencode".to_string(), "zcode".to_string()]);
        assert!(!ov.skills.iter().any(|s| s.name == "loom"));

        // 二次收集幂等。
        let r2 = skill_hub_collect().unwrap();
        assert_eq!(r2.imported, 0);
        assert!(r2.skipped_existing >= 2);

        // Agent 直接在 ~/.loom/skills/<name>/ 写入新目录时，overview/sync 自动纳管。
        let direct_dir = sb.root.join("hub").join("skills").join("agent-authored");
        fs::create_dir_all(&direct_dir).unwrap();
        fs::write(direct_dir.join("SKILL.md"), "---\nname: agent-authored\n---\nhi").unwrap();
        let ov2 = skill_hub_overview().unwrap();
        assert!(ov2.skills.iter().any(|s| s.name == "agent-authored"));
    }
}
