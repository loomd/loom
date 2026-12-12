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

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SkillFileEntry {
    pub rel_path: String,
    pub abs_path: String,
    pub size: u64,
    pub is_main: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SkillInspectDetail {
    pub name: String,
    pub dir_path: String,
    pub state: String,
    pub description: Option<String>,
    pub version: Option<String>,
    pub files: Vec<SkillFileEntry>,
}

fn unquote_yaml_scalar(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        let inner = &trimmed[1..trimmed.len() - 1];
        return inner
            .replace("\\\"", "\"")
            .replace("\\n", "\n")
            .replace("\\t", "\t")
            .replace("\\\\", "\\");
    }
    if trimmed.len() >= 2 && trimmed.starts_with('\'') && trimmed.ends_with('\'') {
        return trimmed[1..trimmed.len() - 1].replace("''", "'");
    }
    trimmed.to_string()
}

/// 从 SKILL.md 顶部 frontmatter 提取字段（支持单行引号转义、CRLF 及 YAML 多行块标量）。
pub fn parse_frontmatter_field(content: &str, field: &str) -> Option<String> {
    let lines: Vec<&str> = content.lines().map(|l| l.trim_end_matches('\r')).collect();
    let mut idx = 0usize;
    if lines.get(idx)?.trim() != "---" {
        return None;
    }
    idx += 1;

    while idx < lines.len() {
        let line = lines[idx];
        let trimmed = line.trim();
        if trimmed == "---" {
            break;
        }
        // Only match top-level keys (not indented lines).
        if !line.starts_with(' ') && !line.starts_with('\t') {
            if let Some(rest) = trimmed.strip_prefix(field) {
                let rest = rest.trim_start();
                if let Some(after_colon) = rest.strip_prefix(':') {
                    let val_part = after_colon.trim();
                    let is_folded = matches!(val_part, ">" | ">-" | ">+");
                    let is_literal = matches!(val_part, "|" | "|-" | "|+");
                    if is_folded || is_literal || val_part.is_empty() {
                        idx += 1;
                        let mut collected: Vec<(usize, &str)> = Vec::new();
                        let mut min_indent: Option<usize> = None;
                        while idx < lines.len() {
                            let next = lines[idx];
                            if next.trim() == "---" {
                                break;
                            }
                            if next.trim().is_empty() {
                                if !collected.is_empty() {
                                    collected.push((0, ""));
                                }
                                idx += 1;
                                continue;
                            }
                            let indent = next.chars().take_while(|c| *c == ' ' || *c == '\t').count();
                            if indent == 0 {
                                break;
                            }
                            min_indent = Some(min_indent.map_or(indent, |m| m.min(indent)));
                            collected.push((indent, next));
                            idx += 1;
                        }
                        if collected.is_empty() {
                            return None;
                        }
                        let base_indent = min_indent.unwrap_or(0);
                        let stripped_lines: Vec<&str> = collected
                            .into_iter()
                            .map(|(_, l)| {
                                if l.trim().is_empty() {
                                    ""
                                } else {
                                    let byte_skip = l
                                        .char_indices()
                                        .nth(base_indent)
                                        .map(|(i, _)| i)
                                        .unwrap_or(l.len());
                                    &l[byte_skip..]
                                }
                            })
                            .collect();
                        let joined = if is_literal {
                            stripped_lines.join("\n")
                        } else {
                            // Folded (`>` or plain multi-line continuation): join non-empty paragraphs with spaces.
                            let mut out = String::new();
                            let mut prev_empty = false;
                            for seg in stripped_lines {
                                if seg.is_empty() {
                                    if !out.is_empty() {
                                        prev_empty = true;
                                    }
                                } else {
                                    if !out.is_empty() {
                                        if prev_empty {
                                            out.push('\n');
                                        } else {
                                            out.push(' ');
                                        }
                                    }
                                    out.push_str(seg.trim());
                                    prev_empty = false;
                                }
                            }
                            out
                        };
                        let final_val = unquote_yaml_scalar(joined.trim());
                        if !final_val.is_empty() {
                            return Some(final_val);
                        }
                        return None;
                    }

                    let unquoted = unquote_yaml_scalar(val_part);
                    if !unquoted.is_empty() {
                        return Some(unquoted);
                    }
                }
            }
        }
        idx += 1;
    }
    None
}

fn should_skip_skill_entry(name: &str) -> bool {
    name.starts_with(".loom_tmp_")
        || name.ends_with(".tmp")
        || name == ".DS_Store"
        || name == "Thumbs.db"
        || name == ".git"
}

fn collect_skill_inspect_files(
    root: &Path,
    cur: &Path,
    out: &mut Vec<SkillFileEntry>,
) -> Result<(), String> {
    let rd = fs::read_dir(cur).map_err(|e| i18n::msgf("file.read_dir_failed", &[("detail", &e.to_string())]))?;
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if should_skip_skill_entry(&name) {
            continue;
        }
        let path = entry.path();
        if path.is_dir() {
            collect_skill_inspect_files(root, &path, out)?;
        } else if path.is_file() {
            if let Ok(rel) = path.strip_prefix(root) {
                let rel_path = rel
                    .components()
                    .map(|c| c.as_os_str().to_string_lossy().to_string())
                    .collect::<Vec<_>>()
                    .join("/");
                let is_main = !rel_path.contains('/')
                    && (rel_path.eq_ignore_ascii_case("SKILL.md")
                        || rel_path.eq_ignore_ascii_case("SKILL.md.disabled"));
                let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                out.push(SkillFileEntry {
                    rel_path,
                    abs_path: path.to_string_lossy().to_string(),
                    size,
                    is_main,
                });
            }
        }
    }
    Ok(())
}

/// 深度扫描任意合法 Skill 目录，返回元信息与递归文件清单。
pub fn inspect_skill_dir(dir_path: &Path) -> Result<SkillInspectDetail, String> {
    if !dir_path.is_dir() {
        return Err(i18n::msgf(
            "skill.dir_not_found",
            &[("name", &dir_path.display().to_string())],
        ));
    }
    let view = scan_skill_dir(dir_path);
    let mut files = Vec::new();
    collect_skill_inspect_files(dir_path, dir_path, &mut files)?;
    files.sort_by(|a, b| {
        b.is_main
            .cmp(&a.is_main)
            .then_with(|| a.rel_path.to_lowercase().cmp(&b.rel_path.to_lowercase()))
    });
    Ok(SkillInspectDetail {
        name: view.name,
        dir_path: view.dir_path,
        state: view.state,
        description: view.description,
        version: view.version,
        files,
    })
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
        let content = "---\r\nname: demo\r\ndescription: \"A \\\"quoted\\\" demo skill\"\r\nversion: 1.2.3\r\n---\r\n\r\nBody";
        assert_eq!(parse_frontmatter_field(content, "name").as_deref(), Some("demo"));
        assert_eq!(
            parse_frontmatter_field(content, "description").as_deref(),
            Some("A \"quoted\" demo skill")
        );
        assert_eq!(parse_frontmatter_field(content, "version").as_deref(), Some("1.2.3"));
        assert_eq!(parse_frontmatter_field(content, "missing"), None);
        assert_eq!(parse_frontmatter_field("# no fm\n", "name"), None);

        let multiline = "---\nname: multi\ndescription: >-\n  Line one\n  line two\nnotes: |\n  Alpha\n  Beta\n---\nBody";
        assert_eq!(
            parse_frontmatter_field(multiline, "description").as_deref(),
            Some("Line one line two")
        );
        assert_eq!(
            parse_frontmatter_field(multiline, "notes").as_deref(),
            Some("Alpha\nBeta")
        );
    }

    #[test]
    fn test_inspect_skill_dir_collects_and_sorts_files() {
        let base = std::env::temp_dir().join(format!(
            "loom_skill_inspect_{}",
            std::time::UNIX_EPOCH.elapsed().unwrap().as_nanos()
        ));
        let dir = base.join("demo-inspect");
        fs::create_dir_all(dir.join("references")).unwrap();
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::write(
            dir.join("SKILL.md"),
            "---\nname: demo-inspect\ndescription: Inspectable skill\nversion: 0.2.0\n---\n# Hi",
        )
        .unwrap();
        fs::write(dir.join("references").join("guide.md"), "Guide body").unwrap();
        fs::write(dir.join(".DS_Store"), "junk").unwrap();
        fs::write(dir.join(".git").join("HEAD"), "ref: refs/heads/main").unwrap();

        let detail = inspect_skill_dir(&dir).unwrap();
        assert_eq!(detail.name, "demo-inspect");
        assert_eq!(detail.state, "enabled");
        assert_eq!(detail.description.as_deref(), Some("Inspectable skill"));
        assert_eq!(detail.version.as_deref(), Some("0.2.0"));
        assert_eq!(detail.files.len(), 2);
        assert_eq!(detail.files[0].rel_path, "SKILL.md");
        assert!(detail.files[0].is_main);
        assert_eq!(detail.files[1].rel_path, "references/guide.md");
        assert!(!detail.files[1].is_main);

        let _ = fs::remove_dir_all(&base);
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
