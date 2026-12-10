use crate::storage::manager::{get_cli_tools, get_templates};
use crate::storage::models::{CliTool, Template};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum OrchestratorError {
    #[error("Invalid Loom Agent configuration: {0}")]
    InvalidConfig(String),
    #[error("Tool execution failed: {0}")]
    ToolFailed(String),
    #[error("ACP leader session error: {0}")]
    AcpFailed(String),
    #[error("Orchestration run cancelled by user")]
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OrchestratorToolSpec {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LeaderCandidate {
    pub ref_id: String,
    pub display_name: String,
    pub kind: String, // "template" | "tool"
    pub cli_name: String,
    pub acp_args: Vec<String>,
}

/// Known non-ACP value flags whose trailing argument token must also be consumed when stripping.
const STRIP_VALUE_FLAGS: &[&str] = &[
    "--settings",
    "--model",
    "-m",
    "--effort",
    "--mode",
    "--conversation",
    "--output-format",
    "--input-format",
    "--json-schema",
    "--print-timeout",
    "--project",
    "--prompt",
    "-p",
    "--prompt-interactive",
    "-i",
    "--session",
    "-s",
];

fn sanitize_subcommand_flags(
    args: &[String],
    allowed_bool: &[&str],
    allowed_value: &[&str],
) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let raw = &args[i];
        let trimmed = raw.trim();
        let lower = trimmed.to_lowercase();

        if let Some((flag, _val)) = trimmed.split_once('=') {
            let flag_lower = flag.to_lowercase();
            if allowed_value.iter().any(|f| *f == flag_lower) {
                out.push(trimmed.to_string());
            }
            i += 1;
            continue;
        }

        if allowed_bool.iter().any(|f| *f == lower) {
            out.push(trimmed.to_string());
            i += 1;
            continue;
        }

        if allowed_value.iter().any(|f| *f == lower) {
            out.push(trimmed.to_string());
            if let Some(next) = args.get(i + 1) {
                if !next.trim().starts_with('-') {
                    out.push(next.clone());
                    i += 2;
                    continue;
                }
            }
            i += 1;
            continue;
        }

        if STRIP_VALUE_FLAGS.iter().any(|f| *f == lower) {
            if let Some(next) = args.get(i + 1) {
                if !next.trim().starts_with('-') {
                    i += 2;
                    continue;
                }
            }
            i += 1;
            continue;
        }

        i += 1;
    }
    out
}

/// Resolve headless ACP startup args for a registered CLI tool + merged template args.
/// Strips incompatible TUI-only flags (e.g. `--settings`, `--model`) when injecting `acp`
/// so subcommands like `agy acp` / `opencode acp` / `mcode acp` do not abort on unknown flags.
pub fn resolve_acp_args(tool_name: &str, tool_path: &Path, args: &[String]) -> Option<Vec<String>> {
    if args
        .iter()
        .any(|a| matches!(a.as_str(), "acp" | "--acp" | "--experimental-acp" | "stdio"))
    {
        return Some(args.to_vec());
    }

    let has_conflicting_subcommand = args.iter().any(|a| {
        let t = a.trim().to_lowercase();
        matches!(
            t.as_str(),
            "run"
                | "serve"
                | "tui"
                | "login"
                | "auth"
                | "mcp"
                | "update"
                | "help"
                | "changelog"
                | "conversations"
                | "plugin"
                | "plugins"
                | "remote-control"
        )
    });
    if has_conflicting_subcommand {
        return None;
    }

    let lower_name = tool_name.to_lowercase();
    let lower_path = tool_path.to_string_lossy().to_lowercase();

    let is_agy = lower_name.contains("agy")
        || lower_name.contains("antigravity")
        || lower_path.contains("antigravity");
    let is_opencode = lower_name.contains("opencode") || lower_path.contains("opencode");
    let is_mcode = lower_name.contains("mcode")
        || lower_name.contains("minimax")
        || lower_path.contains("mcode");
    let is_acp_adapter = lower_name.contains("claude-agent-acp")
        || lower_path.contains("claude-agent-acp")
        || lower_name.contains("codex-acp")
        || lower_path.contains("codex-acp");

    if is_acp_adapter {
        return Some(args.to_vec());
    }

    if is_agy {
        let mut out = vec!["acp".to_string()];
        out.extend(sanitize_subcommand_flags(
            args,
            &[
                "--sandbox",
                "--dangerously-skip-permissions",
                "--process-per-session",
                "--disable-telemetry",
            ],
            &["--add-dir", "--agent", "--ide-mcp-port", "--log-file"],
        ));
        return Some(out);
    }

    if is_opencode {
        let mut out = vec!["acp".to_string()];
        out.extend(sanitize_subcommand_flags(
            args,
            &["--print-logs"],
            &["--cwd", "--port", "--hostname", "--log-level"],
        ));
        return Some(out);
    }

    if is_mcode {
        return Some(vec!["acp".to_string()]);
    }

    let is_gemini = lower_name == "gemini"
        || lower_name.starts_with("gemini ")
        || lower_path.ends_with("gemini.exe")
        || lower_path.ends_with("gemini.cmd")
        || lower_path.ends_with("/gemini");
    if is_gemini {
        let mut out = vec!["--experimental-acp".to_string()];
        let mut i = 0;
        while i < args.len() {
            let lower = args[i].trim().to_lowercase();
            if lower == "--settings" || lower.starts_with("--settings=") {
                if !lower.contains('=') && args.get(i + 1).is_some_and(|n| !n.trim().starts_with('-')) {
                    i += 2;
                    continue;
                }
                i += 1;
                continue;
            }
            out.push(args[i].clone());
            i += 1;
        }
        return Some(out);
    }

    None
}

pub fn list_leader_candidates_from_parts(
    tools: &[CliTool],
    templates: &[Template],
) -> Vec<LeaderCandidate> {
    let mut out = Vec::new();

    for tpl in templates {
        let Some(tool) = tools.iter().find(|c| c.id == tpl.cli_id) else {
            continue;
        };
        let mut merged_args = tool.custom_args.clone();
        merged_args.extend(tpl.args.clone());
        if let Some(acp_args) = resolve_acp_args(&tool.name, &tool.path, &merged_args) {
            out.push(LeaderCandidate {
                ref_id: tpl.id.clone(),
                display_name: tpl.name.clone(),
                kind: "template".to_string(),
                cli_name: tool.name.clone(),
                acp_args,
            });
        }
    }

    for tool in tools {
        if let Some(acp_args) = resolve_acp_args(&tool.name, &tool.path, &tool.custom_args) {
            out.push(LeaderCandidate {
                ref_id: tool.id.clone(),
                display_name: tool.name.clone(),
                kind: "tool".to_string(),
                cli_name: tool.name.clone(),
                acp_args,
            });
        }
    }

    out
}

pub fn list_leader_candidates() -> Result<Vec<LeaderCandidate>, OrchestratorError> {
    let tools = get_cli_tools().map_err(|e| OrchestratorError::ToolFailed(e.to_string()))?;
    let templates = get_templates().map_err(|e| OrchestratorError::ToolFailed(e.to_string()))?;
    Ok(list_leader_candidates_from_parts(&tools, &templates))
}

/// Core sub-agent orchestration tools exposed via MCP to the ACP Leader Agent.
/// The Leader keeps its own native codebase reading, search, git, and shell capabilities.
pub fn orchestrator_tool_specs() -> Vec<OrchestratorToolSpec> {
    vec![
        OrchestratorToolSpec {
            name: "list_registered_agents".to_string(),
            description: "List all CLI tools and execution templates registered in Loom (names, aliases, args, env modes, working directories; secrets omitted).".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }),
        },
        OrchestratorToolSpec {
            name: "dispatch_agent".to_string(),
            description: "Asynchronously dispatch a self-contained coding, testing, or review task to another registered Loom Template or CLI tool in the current project. Always returns worker_id immediately so multiple workers can run in parallel; Loom automatically notifies you when each worker finishes. Runs one mutating (read_only=false) writer at a time to avoid conflicts in the shared workspace.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "template": {
                        "type": "string",
                        "description": "Registered Template name/id or CLI tool name/alias"
                    },
                    "prompt": {
                        "type": "string",
                        "description": "Clear, self-contained task instruction with target file paths, invariants, and verification commands"
                    },
                    "driver": {
                        "type": "string",
                        "enum": ["auto", "acp", "pty"],
                        "description": "Execution driver: 'auto' chooses ACP for standard ACP CLIs when suitable or PTY otherwise; 'acp' forces headless ACP; 'pty' opens a visible workspace terminal tab"
                    },
                    "read_only": {
                        "type": "boolean",
                        "description": "Set true if the worker only reads/reviews and will not modify files"
                    }
                },
                "required": ["template", "prompt"],
                "additionalProperties": false
            }),
        },
        OrchestratorToolSpec {
            name: "get_worker_status".to_string(),
            description: "Check live status and sanitized recent output for one worker (by worker_id) or all active workers in the project (when worker_id is omitted), optionally waiting up to wait_secs.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "worker_id": {
                        "type": "string",
                        "description": "Optional worker ID returned by dispatch_agent; omit to list all active workers in this project"
                    },
                    "wait_secs": {
                        "type": "integer",
                        "description": "Optional seconds to wait for completion/idle on a single worker (0-300, default 0)"
                    }
                },
                "additionalProperties": false
            }),
        },
        OrchestratorToolSpec {
            name: "send_to_worker".to_string(),
            description: "Send follow-up input/instructions to a running or waiting dispatched worker (async by default when wait_secs=0, waking you up upon completion).".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "worker_id": {
                        "type": "string",
                        "description": "Worker ID returned by dispatch_agent"
                    },
                    "input": {
                        "type": "string",
                        "description": "Follow-up prompt or confirmation text"
                    },
                    "wait_secs": {
                        "type": "integer",
                        "description": "Optional seconds to wait synchronously (default 0: sends asynchronously and notifies on completion)"
                    }
                },
                "required": ["worker_id", "input"],
                "additionalProperties": false
            }),
        },
        OrchestratorToolSpec {
            name: "stop_worker".to_string(),
            description: "Terminate a dispatched worker process tree cleanly.".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "worker_id": {
                        "type": "string",
                        "description": "Worker ID returned by dispatch_agent"
                    }
                },
                "required": ["worker_id"],
                "additionalProperties": false
            }),
        },
    ]
}

pub fn build_leader_brief(
    project_name: &str,
    project_root: &str,
    custom_prompt: Option<&str>,
) -> String {
    let mut sections = vec![format!(
        "[Loom Orchestrator Context]\n\
         You are acting as the Principal Engineering Leader inside Loom Desktop for project \"{project_name}\" ({project_root}).\n\
         Loom has connected the `loom-orchestrator` MCP server (`list_registered_agents`, `dispatch_agent`, `get_worker_status`, `send_to_worker`, `stop_worker`).\n\
         Division of responsibility:\n\
         1. Use your native inspection tools for fast codebase reconnaissance, architecture decisions, and independent post-task verification.\n\
         2. Call `list_registered_agents` first to discover specialized/defensive Loom worker templates (e.g. codex, opencode, mcode, review templates).\n\
         3. Delegate scoped coding, test authoring, bulk edits, or cross-model review to those workers via `dispatch_agent` with self-contained briefs (exact file paths, invariants, and required test/lint/build commands). **Every `dispatch_agent` call is strictly asynchronous** and immediately returns `worker_id` (plus `pty_session_id` for PTY tabs) so you can fan out multiple workers in parallel. Loom automatically wakes you up via a `[Loom Worker Callback]` message as soon as any worker finishes (first-completed, first-reported); after launching parallel workers, reply concisely with the active `worker_id`s so the user is never blocked, and optionally inspect progress anytime via `get_worker_status` (omit `worker_id` to inspect all active workers at once).\n\
         4. Shared workspace safety: Loom runs in a single working tree without git worktree isolation. Serialize mutating (`read_only: false`) dispatches and avoid editing conflicting files yourself while a mutating worker is active.\n\
         5. Never take worker completion claims on trust — inspect `git diff` / modified files and test outputs before finalizing."
    )];
    if let Some(extra) = custom_prompt.map(str::trim).filter(|s| !s.is_empty()) {
        sections.push(format!("[User Orchestration Instructions]\n{extra}"));
    }
    sections.join("\n\n")
}

pub fn list_registered_agents_summary_from_parts(
    tools: &[CliTool],
    templates: &[Template],
) -> String {
    let referenced_ids: std::collections::HashSet<&str> =
        templates.iter().map(|t| t.cli_id.as_str()).collect();
    let total_tools = tools.len();

    let tools_json: Vec<Value> = tools
        .iter()
        .filter(|t| t.is_agent || referenced_ids.contains(t.id.as_str()))
        .map(|t| {
            json!({
                "id": t.id,
                "name": t.name,
                "alias": t.alias,
                "path": t.path.to_string_lossy(),
                "is_agent": t.is_agent,
                "custom_args": t.custom_args,
                "env_keys": t.custom_env.keys().collect::<Vec<_>>(),
            })
        })
        .collect();
    let omitted_non_agent_tools = total_tools.saturating_sub(tools_json.len());

    let templates_json: Vec<Value> = templates
        .iter()
        .map(|tpl| {
            let cli_name = tools
                .iter()
                .find(|c| c.id == tpl.cli_id)
                .map(|c| c.name.as_str())
                .unwrap_or("unknown");
            json!({
                "id": tpl.id,
                "name": tpl.name,
                "cli_name": cli_name,
                "cli_id": tpl.cli_id,
                "args": tpl.args,
                "env_mode": tpl.env_mode,
                "pwd": tpl.pwd.as_ref().map(|p| p.to_string_lossy().to_string()),
                "env_keys": tpl.env.keys().collect::<Vec<_>>(),
            })
        })
        .collect();

    serde_json::to_string_pretty(&json!({
        "templates": templates_json,
        "cli_tools": tools_json,
        "omitted_non_agent_tools": omitted_non_agent_tools,
    }))
    .unwrap_or_else(|_| "{}".to_string())
}

pub fn list_registered_agents_summary() -> Result<String, OrchestratorError> {
    let tools = get_cli_tools().map_err(|e| OrchestratorError::ToolFailed(e.to_string()))?;
    let templates = get_templates().map_err(|e| OrchestratorError::ToolFailed(e.to_string()))?;
    Ok(list_registered_agents_summary_from_parts(&tools, &templates))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::path::PathBuf;

    #[test]
    fn test_resolve_acp_args_for_leaders_and_workers() {
        assert_eq!(
            resolve_acp_args(
                "agy",
                Path::new("C:\\scoop\\shims\\agy.exe"),
                &[
                    "--settings".into(),
                    "C:\\Users\\u\\.gemini\\antigravity-cli\\settings.gemini.json".into(),
                    "--model".into(),
                    "gemini-4-hydrogen-high".into(),
                    "--dangerously-skip-permissions".into()
                ]
            ),
            Some(vec!["acp".into(), "--dangerously-skip-permissions".into()])
        );
        assert_eq!(
            resolve_acp_args("opencode", Path::new("C:\\bin\\opencode.cmd"), &["--model".into(), "qwen".into()]),
            Some(vec!["acp".into()])
        );
        assert_eq!(
            resolve_acp_args("opencode", Path::new("opencode.cmd"), &["run".into()]),
            None
        );
        assert_eq!(
            resolve_acp_args("mcode", Path::new("mcode.cmd"), &["--dangerously-skip-permissions".into()]),
            Some(vec!["acp".into()])
        );
        assert_eq!(
            resolve_acp_args("gemini", Path::new("gemini.cmd"), &[]),
            Some(vec!["--experimental-acp".into()])
        );
        assert_eq!(
            resolve_acp_args("custom", Path::new("tool.exe"), &["--acp".into()]),
            Some(vec!["--acp".into()])
        );
        assert_eq!(
            resolve_acp_args("codex", Path::new("codex.exe"), &["--yolo".into()]),
            None
        );
    }

    #[test]
    fn test_list_leader_candidates_and_brief() {
        let tools = vec![
            CliTool {
                id: "t-agy".into(),
                name: "agy".into(),
                path: PathBuf::from("agy.exe"),
                version: "1.5.0".into(),
                category_id: None,
                custom_env: HashMap::new(),
                custom_args: vec![],
                is_agent: true,
                alias: None,
            },
            CliTool {
                id: "t-codex".into(),
                name: "codex".into(),
                path: PathBuf::from("codex.exe"),
                version: "0.1.0".into(),
                category_id: None,
                custom_env: HashMap::new(),
                custom_args: vec!["--yolo".into()],
                is_agent: true,
                alias: None,
            },
        ];
        let templates = vec![Template {
            id: "tpl-agy".into(),
            cli_id: "t-agy".into(),
            name: "agy-gemini".into(),
            args: vec![
                "--settings".into(),
                "settings.gemini.json".into(),
                "--dangerously-skip-permissions".into(),
            ],
            env: HashMap::new(),
            env_var_ids: vec![],
            pwd: None,
            last_run: None,
            env_mode: None,
            color: None,
        }];

        let candidates = list_leader_candidates_from_parts(&tools, &templates);
        assert_eq!(candidates.len(), 2);
        assert_eq!(candidates[0].ref_id, "tpl-agy");
        assert_eq!(candidates[0].kind, "template");
        assert_eq!(
            candidates[0].acp_args,
            vec!["acp", "--dangerously-skip-permissions"]
        );
        assert_eq!(candidates[1].ref_id, "t-agy");
        assert_eq!(candidates[1].kind, "tool");

        let brief = build_leader_brief("loom", "/repo", Some("Prefer codex for Rust edits."));
        assert!(brief.contains("loom-orchestrator"));
        assert!(brief.contains("dispatch_agent"));
        assert!(brief.contains("[Loom Worker Callback]"));
        assert!(brief.contains("Prefer codex for Rust edits."));

        let specs = orchestrator_tool_specs();
        let dispatch = specs.iter().find(|s| s.name == "dispatch_agent").unwrap();
        assert!(dispatch.parameters["properties"].get("wait").is_none());
        let status = specs.iter().find(|s| s.name == "get_worker_status").unwrap();
        assert!(status.parameters.get("required").is_none());

        let mut all_tools = tools.clone();
        all_tools.push(CliTool {
            id: "t-sys".into(),
            name: "cacls".into(),
            path: PathBuf::from("C:\\Windows\\System32\\cacls.exe"),
            version: "".into(),
            category_id: None,
            custom_env: HashMap::new(),
            custom_args: vec![],
            is_agent: false,
            alias: None,
        });
        let summary_json: Value =
            serde_json::from_str(&list_registered_agents_summary_from_parts(&all_tools, &templates))
                .unwrap();
        assert_eq!(summary_json["cli_tools"].as_array().unwrap().len(), 2);
        assert_eq!(summary_json["omitted_non_agent_tools"].as_u64().unwrap(), 1);
    }
}
