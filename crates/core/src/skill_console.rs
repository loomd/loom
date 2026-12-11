//! 跨 Agent 的 Skill 可视化总览（spec 090-087c）。
//!
//! 按已知 skill 根目录枚举条目，解析 SKILL.md frontmatter 的 name/description，
//! 以文件系统可见状态为准；启停沿用 Loom 既有约定：SKILL.md 与 SKILL.md.disabled
//! 重命名（对齐 `storage/manager.rs` 项目 skill 逻辑）。

use crate::i18n;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

/// 一个 Agent 视角下的 skill 根目录声明。新增适配只需加一行。
pub struct SkillRootSpec {
    pub agent: &'static str,
    pub path: fn() -> Result<PathBuf, String>,
    /// false 表示仅展示，不提供启停操作（如 claude 目录对 Loom 而言非受管 Agent）。
    pub editable: bool,
}

fn env_dir(key: &str) -> Option<PathBuf> {
    std::env::var(key)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn agents_skills_path() -> Result<PathBuf, String> {
    if let Some(dir) = env_dir("LOOM_AGENTS_SKILLS_DIR") {
        return Ok(dir);
    }
    Ok(home()?.join(".agents").join("skills"))
}

fn opencode_skills_path() -> Result<PathBuf, String> {
    if let Some(dir) = env_dir("LOOM_OPENCODE_SKILLS_DIR") {
        return Ok(dir);
    }
    Ok(home()?.join(".config").join("opencode").join("skills"))
}

fn mcode_skills_path() -> Result<PathBuf, String> {
    if let Some(dir) = env_dir("LOOM_MCODE_SKILLS_DIR") {
        return Ok(dir);
    }
    if let Some(base) = env_dir("MINIMAX_DATA_DIR") {
        return Ok(base.join("skills"));
    }
    Ok(home()?.join(".minimax").join("skills"))
}

fn agy_skills_path() -> Result<PathBuf, String> {
    if let Some(dir) = env_dir("LOOM_AGY_SKILLS_DIR") {
        return Ok(dir);
    }
    Ok(home()?.join(".gemini").join("config").join("skills"))
}

fn claude_skills_path() -> Result<PathBuf, String> {
    if let Some(dir) = env_dir("LOOM_CLAUDE_SKILLS_DIR") {
        return Ok(dir);
    }
    Ok(home()?.join(".claude").join("skills"))
}

fn home() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| i18n::msg("agent.home_missing"))
}

pub fn skill_roots() -> Vec<SkillRootSpec> {
    vec![
        SkillRootSpec { agent: "opencode", path: opencode_skills_path, editable: true },
        SkillRootSpec { agent: "mcode", path: mcode_skills_path, editable: true },
        SkillRootSpec { agent: "zcode", path: agents_skills_path, editable: true },
        SkillRootSpec { agent: "agy", path: agy_skills_path, editable: true },
        SkillRootSpec { agent: "claude", path: claude_skills_path, editable: false },
    ]
}

/// 所有支持写入/同步的 Agent 名列表（按适配表顺序）。
pub fn editable_skill_agents() -> Vec<&'static str> {
    skill_roots()
        .into_iter()
        .filter(|s| s.editable)
        .map(|s| s.agent)
        .collect()
}

/// 获取指定可写 Agent 的全局 skill 根目录路径。
pub fn editable_skill_root(agent: &str) -> Result<PathBuf, String> {
    let (_spec, root) = find_root(agent)?;
    Ok(root)
}

#[derive(Debug, Clone, Serialize)]
pub struct SkillView {
    /// 目录名（skill 的稳定标识）。
    pub name: String,
    pub dir_path: String,
    pub skill_md_path: Option<String>,
    /// "enabled" | "disabled" | "missing_md"
    pub state: String,
    pub description: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AgentSkillStatus {
    pub agent: String,
    pub root_path: String,
    pub root_exists: bool,
    pub editable: bool,
    pub skills: Vec<SkillView>,
}

/// 从 SKILL.md 顶部 frontmatter 提取字段（宽松行扫描，容错缺字段）。
pub fn parse_frontmatter_field(content: &str, field: &str) -> Option<String> {
    let mut lines = content.lines();
    if lines.next()?.trim() != "---" {
        return None;
    }
    for line in lines {
        let trimmed = line.trim();
        if trimmed == "---" {
            break;
        }
        if let Some(rest) = trimmed.strip_prefix(field) {
            let rest = rest.trim_start();
            if let Some(value) = rest.strip_prefix(':') {
                let value = value.trim().trim_matches('"').trim_matches('\'');
                if !value.is_empty() {
                    return Some(value.to_string());
                }
            }
        }
    }
    None
}

fn scan_skill_dir(dir: &Path) -> SkillView {
    let name = dir
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();
    let md = dir.join("SKILL.md");
    let disabled = dir.join("SKILL.md.disabled");
    let (state, md_path, content) = if md.is_file() {
        ("enabled", Some(md.clone()), fs::read_to_string(&md).ok())
    } else if disabled.is_file() {
        ("disabled", Some(disabled.clone()), fs::read_to_string(&disabled).ok())
    } else {
        ("missing_md", None, None)
    };
    let description = content.as_deref().and_then(|c| parse_frontmatter_field(c, "description"));
    let version = content.as_deref().and_then(|c| parse_frontmatter_field(c, "version"));
    SkillView {
        name,
        dir_path: dir.to_string_lossy().to_string(),
        skill_md_path: md_path.map(|p| p.to_string_lossy().to_string()),
        state: state.to_string(),
        description,
        version,
    }
}

/// 按根目录枚举 skill；根不存在返回空列表并带 root_exists=false。
pub fn skills_overview() -> Vec<AgentSkillStatus> {
    skill_roots()
        .into_iter()
        .map(|spec| {
            let root = (spec.path)().unwrap_or_else(|_| PathBuf::new());
            let root_path = root.to_string_lossy().to_string();
            let mut skills = Vec::new();
            let root_exists = root.is_dir();
            if root_exists {
                if let Ok(read_dir) = fs::read_dir(&root) {
                    for entry in read_dir.flatten() {
                        let path = entry.path();
                        if path.is_dir() && !entry.file_name().to_string_lossy().starts_with('.') {
                            skills.push(scan_skill_dir(&path));
                        }
                    }
                }
                skills.sort_by_key(|a| a.name.to_lowercase());
            }
            AgentSkillStatus {
                agent: spec.agent.to_string(),
                root_path,
                root_exists,
                editable: spec.editable,
                skills,
            }
        })
        .collect()
}

fn find_root(agent: &str) -> Result<(SkillRootSpec, PathBuf), String> {
    let normalized = crate::mcp::normalize_agent_name(agent);
    let spec = skill_roots()
        .into_iter()
        .find(|s| s.agent == normalized)
        .ok_or_else(|| i18n::msgf("agent.unsupported", &[("name", &normalized)]))?;
    if !spec.editable {
        return Err(i18n::msgf("mcp.unsupported", &[("name", &normalized)]));
    }
    let root = (spec.path)()?;
    Ok((spec, root))
}

/// 启停切换：仅接受已知根目录 + 直接子目录名，杜绝任意路径。
pub fn set_skill_enabled(agent: &str, name: &str, enabled: bool) -> Result<String, String> {
    let (_spec, root) = find_root(agent)?;
    let trimmed = name.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
    {
        return Err(i18n::msg("skill.name_invalid"));
    }
    let dir = root.join(trimmed);
    if !dir.is_dir() {
        return Err(i18n::msgf("skill.dir_not_found", &[("name", trimmed)]));
    }
    let skill_md = dir.join("SKILL.md");
    let disabled_md = dir.join("SKILL.md.disabled");
    if enabled {
        if disabled_md.is_file() {
            fs::rename(&disabled_md, &skill_md).map_err(|e| {
                i18n::msgf("skill.toggle_failed", &[("detail", &e.to_string())])
            })?;
        } else if !skill_md.is_file() {
            return Err(i18n::msgf("skill.dir_not_found", &[("name", trimmed)]));
        }
    } else if skill_md.is_file() {
        fs::rename(&skill_md, &disabled_md).map_err(|e| {
            i18n::msgf("skill.toggle_failed", &[("detail", &e.to_string())])
        })?;
    }
    Ok(dir.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_frontmatter() {
        let content = "---\nname: demo\ndescription: \"A demo skill\"\nversion: 1.2.3\n---\n\nBody";
        assert_eq!(parse_frontmatter_field(content, "name").as_deref(), Some("demo"));
        assert_eq!(
            parse_frontmatter_field(content, "description").as_deref(),
            Some("A demo skill")
        );
        assert_eq!(parse_frontmatter_field(content, "version").as_deref(), Some("1.2.3"));
        assert_eq!(parse_frontmatter_field(content, "missing"), None);
        assert_eq!(parse_frontmatter_field("# no fm\n", "name"), None);
    }

    #[test]
    fn test_scan_skill_dir_states() {
        let base = std::env::temp_dir().join(format!(
            "loom_skill_test_{}",
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        let dir = base.join("demo");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SKILL.md"), "---\nname: demo\ndescription: d\n---\nbody").unwrap();
        let view = scan_skill_dir(&dir);
        assert_eq!(view.state, "enabled");
        assert_eq!(view.description.as_deref(), Some("d"));

        fs::rename(dir.join("SKILL.md"), dir.join("SKILL.md.disabled")).unwrap();
        let view = scan_skill_dir(&dir);
        assert_eq!(view.state, "disabled");

        fs::remove_file(dir.join("SKILL.md.disabled")).unwrap();
        let view = scan_skill_dir(&dir);
        assert_eq!(view.state, "missing_md");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_name_validation_rejects_traversal() {
        // 不触碰真实根目录：非法名称必须在到达文件系统前被拒绝。
        let err = set_skill_enabled("zcode", "../evil", false).unwrap_err();
        assert!(!err.is_empty());
    }
}
