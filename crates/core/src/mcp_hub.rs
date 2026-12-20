//! MCP 中转站（Hub）同步内核（spec 091-087d，方案 A：声明式扇出同步）。
//!
//! - `~/.loom/mcp.json` 为单一事实源（hub），`~/.loom/mcp-ledger.json` 记录每个
//!   (server, agent) 上次写入的条目 JSON 快照，二者均 tmp/rename 原子写。
//! - 同步判定为三方对比（hub 目标形态 / Agent 当前值 / 台账快照）：hub 变更 → 重写；
//!   Agent 侧外部漂移 → 报冲突默认不覆盖；`force` 强制覆盖并更新台账。
//! - hub 移除条目 / 停用 / 目标摘除后，sync 依据台账精确回收，绝不误删非 hub 创建的条目。
//! - env/headers 值支持 `$LOOM:KEY` 引用，同步时刻经 storage 全局变量展开为字面量；
//!   引用缺失时该 (server, agent) 标记 env_missing。敏感值在任何对外结构中只露键名。

use crate::cli_install;
use crate::i18n;
use crate::mcp;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

pub const HUB_FILE_NAME: &str = "mcp.json";
pub const LEDGER_FILE_NAME: &str = "mcp-ledger.json";
const LOOM_REF_PREFIX: &str = "$LOOM:";

/// hub 中的一个 MCP server 条目（中性形态，不携带任何 Agent 专属键）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HubServer {
    /// 传输类型：stdio | http | sse。
    #[serde(default = "default_transport")]
    pub transport: String,
    /// stdio 命令行（字符串形态，参数放 args；对齐 mcode/zcode/agy 主流 schema）。
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// http/sse 端点。
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// 分发开关：false 表示不投递（已投递的由 sync 按台账回收），而非写入 disabled 条目，
    /// 因为 mcode/agy 的 schema 不表达启停。
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// 目标 Agent 名数组；含 "all" 表示全部已适配可写 Agent。
    #[serde(default = "default_targets")]
    pub targets: Vec<String>,
}

fn default_transport() -> String {
    "stdio".to_string()
}
fn default_true() -> bool {
    true
}
fn default_targets() -> Vec<String> {
    vec!["all".to_string()]
}

impl Default for HubServer {
    fn default() -> Self {
        HubServer {
            transport: default_transport(),
            command: None,
            args: Vec::new(),
            env: BTreeMap::new(),
            url: None,
            headers: BTreeMap::new(),
            enabled: true,
            targets: default_targets(),
        }
    }
}

/// hub 文件结构。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HubFile {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub servers: BTreeMap<String, HubServer>,
}

fn default_version() -> u32 {
    1
}

/// 台账：server → agent → 上次同步写入的条目快照。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HubLedger {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub snapshots: BTreeMap<String, BTreeMap<String, Value>>,
}

// ---------------------------------------------------------------------------
// 路径与读写
// ---------------------------------------------------------------------------

/// hub 目录：`LOOM_MCP_HUB_DIR` 覆盖（测试用），否则 `~/.loom`。
pub fn hub_dir() -> Result<PathBuf, String> {
    if let Ok(dir) = std::env::var("LOOM_MCP_HUB_DIR") {
        if !dir.trim().is_empty() {
            return Ok(PathBuf::from(dir.trim()));
        }
    }
    cli_install::loom_home_dir().ok_or_else(|| i18n::msg("hub.dir_unresolved"))
}

pub fn hub_path() -> Result<PathBuf, String> {
    Ok(hub_dir()?.join(HUB_FILE_NAME))
}

pub fn ledger_path() -> Result<PathBuf, String> {
    Ok(hub_dir()?.join(LEDGER_FILE_NAME))
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &PathBuf, default: fn() -> T) -> Result<T, String> {
    if !path.is_file() {
        return Ok(default());
    }
    let content =
        fs::read_to_string(path).map_err(|e| i18n::msgf("mcp.read_failed", &[("detail", &e.to_string())]))?;
    serde_json::from_str(content.trim_start_matches('\u{feff}'))
        .map_err(|e| i18n::msgf("mcp.source_parse_error", &[("detail", &e.to_string())]))
}

fn snapshot_default() -> HubLedger {
    HubLedger::default()
}

pub fn load_hub() -> Result<HubFile, String> {
    read_json(&hub_path()?, HubFile::default)
}

pub fn save_hub(file: &HubFile) -> Result<(), String> {
    let path = hub_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }
    let root = serde_json::to_value(file).map_err(|e| e.to_string())?;
    mcp::write_atomic(&path, &root)
}

pub fn load_ledger() -> Result<HubLedger, String> {
    read_json(&ledger_path()?, snapshot_default)
}

pub fn save_ledger(ledger: &HubLedger) -> Result<(), String> {
    let path = ledger_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }
    let root = serde_json::to_value(ledger).map_err(|e| e.to_string())?;
    mcp::write_atomic(&path, &root)
}

// ---------------------------------------------------------------------------
// $LOOM 引用展开
// ---------------------------------------------------------------------------

/// 展开单个字符串中的 `$LOOM:KEY` 引用（支持整值 `"$LOOM:KEY"` 与内联 `"Bearer $LOOM:KEY"`）。
fn expand_inline_refs(input: &str, vars: &BTreeMap<String, String>, missing: &mut Vec<String>) -> String {
    if !input.contains(LOOM_REF_PREFIX) {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find(LOOM_REF_PREFIX) {
        out.push_str(&rest[..pos]);
        let after_prefix = &rest[pos + LOOM_REF_PREFIX.len()..];
        let key_len = after_prefix
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
            .unwrap_or(after_prefix.len());
        if key_len == 0 {
            out.push_str(LOOM_REF_PREFIX);
            rest = after_prefix;
            continue;
        }
        let ref_key = &after_prefix[..key_len];
        match vars.get(ref_key) {
            Some(literal) => out.push_str(literal),
            None => {
                if !missing.iter().any(|m| m == ref_key) {
                    missing.push(ref_key.to_string());
                }
                out.push_str(LOOM_REF_PREFIX);
                out.push_str(ref_key);
            }
        }
        rest = &after_prefix[key_len..];
    }
    out.push_str(rest);
    out
}

/// 展开 map 值中的 `$LOOM:KEY` 引用（支持整值与内联替换）；返回 Err 列出全部去重缺失变量名。
pub fn expand_refs(
    map: &BTreeMap<String, String>,
    vars: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, String>, Vec<String>> {
    let mut out = BTreeMap::new();
    let mut missing = Vec::new();
    for (k, v) in map {
        out.insert(k.clone(), expand_inline_refs(v, vars, &mut missing));
    }
    if missing.is_empty() {
        Ok(out)
    } else {
        Err(missing)
    }
}

/// storage 全局变量 → 键值表（仅当存在 `$LOOM:` 引用时才会被调用）。
fn loom_global_vars() -> BTreeMap<String, String> {
    crate::storage::manager::get_global_env_vars()
        .map(|vars| vars.into_iter().map(|v| (v.key, v.value)).collect())
        .unwrap_or_default()
}

/// 仅当任一 env/headers 值携带 `$LOOM:` 引用时才装载全局变量表，避免无谓的 storage 读取。
fn collect_vars_if_needed<'a>(servers: impl Iterator<Item = Option<&'a HubServer>>) -> Option<BTreeMap<String, String>> {
    let needed = servers.flatten().any(|s| {
        s.env
            .values()
            .chain(s.headers.values())
            .any(|v| v.contains(LOOM_REF_PREFIX))
    });
    if needed {
        Some(loom_global_vars())
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// 形态转换
// ---------------------------------------------------------------------------

/// hub 条目 → 指定 Agent 的原生条目形态。`vars` 为 `$LOOM:` 展开所需的变量表
/// （无引用时传 None）。产出与 088 `validate_entry` 归一化严格对齐：
/// - opencode：`type: local|remote` + 数组 `command` + `environment` + `enabled`
/// - zcode：严格 schema，字符串 `command` + `args` + `env` + `type: stdio|http|sse`
/// - mcode：字符串 `command` + `args` + `env` + `type: stdio|http|sse`
/// - agy：同 mcode 但不注入 `type`
pub fn to_agent_entry(agent: &str, server: &HubServer, vars: Option<&BTreeMap<String, String>>) -> Result<Value, String> {
    let adapter = mcp::adapter_for(agent).ok_or_else(|| i18n::msgf("agent.unsupported", &[("name", agent)]))?;
    let empty_vars = BTreeMap::new();
    let vars = vars.unwrap_or(&empty_vars);
    let env = expand_refs(&server.env, vars).map_err(|keys| env_missing_msg(&keys))?;
    let headers = expand_refs(&server.headers, vars).map_err(|keys| env_missing_msg(&keys))?;
    let is_local = match server.transport.as_str() {
        "stdio" => true,
        "http" | "sse" => false,
        other => return Err(i18n::msgf("hub.transport_invalid", &[("transport", other)])),
    };
    let mut obj = Map::new();
    if is_local {
        let command = server
            .command
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| i18n::msg("mcp.entry_target_missing"))?;
        let args: Vec<&str> = server.args.iter().map(String::as_str).filter(|s| !s.trim().is_empty()).collect();
        match adapter.agent {
            "opencode" => {
                let mut cmd = Vec::with_capacity(args.len() + 1);
                cmd.push(Value::String(command.to_string()));
                cmd.extend(args.iter().map(|a| Value::String(a.to_string())));
                obj.insert("type".into(), Value::String("local".into()));
                obj.insert("command".into(), Value::Array(cmd));
                insert_map(&mut obj, "environment", &env);
                obj.insert("enabled".into(), Value::Bool(true));
            }
            "zcode" => {
                obj.insert("type".into(), Value::String("stdio".into()));
                obj.insert("command".into(), Value::String(command.to_string()));
                insert_args(&mut obj, &args);
                insert_map(&mut obj, "env", &env);
            }
            "mcode" => {
                obj.insert("type".into(), Value::String("stdio".into()));
                obj.insert("command".into(), Value::String(command.to_string()));
                insert_args(&mut obj, &args);
                insert_map(&mut obj, "env", &env);
            }
            _ => {
                // agy：标准 stdio 风格但无 type 字段。
                obj.insert("command".into(), Value::String(command.to_string()));
                insert_args(&mut obj, &args);
                insert_map(&mut obj, "env", &env);
            }
        }
    } else {
        let url = server
            .url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| i18n::msg("mcp.entry_target_missing"))?;
        match adapter.agent {
            "opencode" => {
                obj.insert("type".into(), Value::String("remote".into()));
                obj.insert("url".into(), Value::String(url.to_string()));
                insert_map(&mut obj, "headers", &headers);
                obj.insert("enabled".into(), Value::Bool(true));
            }
            "mcode" | "zcode" => {
                obj.insert("type".into(), Value::String(server.transport.clone()));
                obj.insert("url".into(), Value::String(url.to_string()));
                insert_map(&mut obj, "headers", &headers);
            }
            _ => {
                obj.insert("url".into(), Value::String(url.to_string()));
                insert_map(&mut obj, "headers", &headers);
            }
        }
    }
    Ok(Value::Object(obj))
}

fn env_missing_msg(keys: &[String]) -> String {
    i18n::msgf("hub.env_ref_missing", &[("keys", &keys.join(", "))])
}

/// 值为空时不写入该键，保证快照比较的稳定形态。
fn insert_map(obj: &mut Map<String, Value>, key: &str, map: &BTreeMap<String, String>) {
    if map.is_empty() {
        return;
    }
    let mut inner = Map::new();
    for (k, v) in map {
        inner.insert(k.clone(), Value::String(v.clone()));
    }
    obj.insert(key.into(), Value::Object(inner));
}

fn insert_args(obj: &mut Map<String, Value>, args: &[&str]) {
    if args.is_empty() {
        return;
    }
    obj.insert("args".into(), Value::Array(args.iter().map(|a| Value::String(a.to_string())).collect()));
}

/// targets 解析为具体 Agent 列表（去重、剔除未适配项；"all" 展开为全部已适配 Agent）。
pub fn resolve_targets(targets: &[String]) -> Vec<String> {
    if targets.iter().any(|t| t.trim().eq_ignore_ascii_case("all")) {
        return mcp::mcp_adapters().into_iter().map(|a| a.agent.to_string()).collect();
    }
    let mut out: Vec<String> = Vec::new();
    for t in targets {
        let name = mcp::normalize_agent_name(t);
        if mcp::adapter_for(&name).is_some() && !out.contains(&name) {
            out.push(name);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// 三方状态判定
// ---------------------------------------------------------------------------

/// 单个 (server, agent) 的同步状态。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AgentSyncState {
    pub agent: String,
    /// synced | pending | pending_update | conflict | env_missing | invalid
    /// | pending_remove | clean（台账孤儿快照，sync 时静默清理）
    pub state: String,
    pub detail: String,
}

/// 纯函数三方判定：target（hub 目标形态）/ current（Agent 现值）/ snapshot（台账快照）。
pub fn compare_state(
    target: &Value,
    current: Option<&Value>,
    snapshot: Option<&Value>,
    deliver: bool,
) -> (&'static str, String) {
    if !deliver {
        // 不投递（hub 停用或目标摘除）：仅托管条目需要回收。
        match (current, snapshot) {
            (Some(cur), Some(s)) => {
                if cur == s {
                    ("pending_remove", String::new())
                } else {
                    ("conflict", i18n::msg("hub.drift_detail"))
                }
            }
            (None, Some(_)) => ("clean", String::new()),
            _ => ("clean", String::new()),
        }
    } else {
        match (current, snapshot) {
            (Some(cur), Some(snap)) => {
                if cur == snap {
                    if snap == target {
                        ("synced", String::new())
                    } else {
                        ("pending_update", String::new())
                    }
                } else {
                    ("conflict", i18n::msg("hub.drift_detail"))
                }
            }
            (Some(cur), None) => {
                if cur == target {
                    ("synced", i18n::msg("hub.adopt_detail"))
                } else {
                    ("conflict", i18n::msg("hub.shadow_detail"))
                }
            }
            (None, _) => ("pending", String::new()),
        }
    }
}

/// 计算单 server 的状态集合（agent 维度：targets ∪ 台账已托管者）。
fn server_states(name: &str, server: Option<&HubServer>, ledger: &HubLedger) -> Vec<AgentSyncState> {
    let snapshots: BTreeMap<String, Value> = ledger.snapshots.get(name).cloned().unwrap_or_default();
    let targets = server.map(|s| resolve_targets(&s.targets)).unwrap_or_default();
    let vars_holder = collect_vars_if_needed(std::iter::once(server));
    let mut agents: Vec<String> = targets.clone();
    for agent in snapshots.keys() {
        if !agents.contains(agent) {
            agents.push(agent.clone());
        }
    }
    agents
        .into_iter()
        .map(|agent| {
            let detail_state = |state: &str, detail: String| AgentSyncState { agent: agent.clone(), state: state.to_string(), detail };
            let adapter = match mcp::adapter_for(&agent) {
                Some(a) => a,
                None => return detail_state("invalid", i18n::msgf("agent.unsupported", &[("name", &agent)])),
            };
            let Some(srv) = server else {
                // hub 已删除该 server：台账有快照即待回收。
                return match snapshots.get(&agent) {
                    Some(snap) => {
                        let current = mcp::find_raw_entry(&adapter, name);
                        match current {
                            Some(cur) if &cur == snap => detail_state("pending_remove", String::new()),
                            Some(_) => detail_state("conflict", i18n::msg("hub.drift_detail")),
                            None => detail_state("clean", String::new()),
                        }
                    }
                    None => detail_state("clean", String::new()),
                };
            };
            // 引用展开失败单独归类 env_missing（区别于结构性 invalid）。
            let mut missing_keys: Vec<String> = Vec::new();
            if let Err(keys) = expand_refs(&srv.env, vars_holder.as_ref().unwrap_or(&BTreeMap::new())) {
                missing_keys.extend(keys);
            }
            if let Err(keys) = expand_refs(&srv.headers, vars_holder.as_ref().unwrap_or(&BTreeMap::new())) {
                missing_keys.extend(keys);
            }
            if !missing_keys.is_empty() {
                return detail_state("env_missing", env_missing_msg(&missing_keys));
            }
            let target = match to_agent_entry(&agent, srv, vars_holder.as_ref()) {
                Ok(v) => v,
                Err(e) => return detail_state("invalid", e),
            };
            let current = mcp::find_raw_entry(&adapter, name);
            let deliver = srv.enabled && targets.contains(&agent);
            let (state, extra) = compare_state(&target, current.as_ref(), snapshots.get(&agent), deliver);
            detail_state(state, extra)
        })
        .collect()
}

/// 逐 server × Agent 的同步差异报告。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct HubServerDiff {
    pub name: String,
    pub states: Vec<AgentSyncState>,
}

pub fn hub_diff() -> Result<Vec<HubServerDiff>, String> {
    let hub = load_hub()?;
    let ledger = load_ledger()?;
    let mut names: Vec<String> = hub.servers.keys().cloned().collect();
    for name in ledger.snapshots.keys() {
        if !hub.servers.contains_key(name) {
            names.push(name.clone());
        }
    }
    Ok(names
        .into_iter()
        .map(|name| HubServerDiff {
            states: server_states(&name, hub.servers.get(&name), &ledger),
            name,
        })
        .collect())
}

// ---------------------------------------------------------------------------
// 同步执行
// ---------------------------------------------------------------------------

/// 单条同步动作结果。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct HubSyncAction {
    pub server: String,
    pub agent: String,
    /// written | forced | removed | skipped | failed
    pub action: String,
    /// 触发时的判定状态（pending/pending_update/conflict/…）。
    pub state: String,
    pub detail: String,
}

/// 同步执行汇总。
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct HubSyncReport {
    pub actions: Vec<HubSyncAction>,
    pub written: usize,
    pub removed: usize,
    pub skipped: usize,
    pub failed: usize,
}

/// 执行扇出同步。`agent_filter` 限定单个 Agent；`force` 允许覆盖冲突条目。
pub fn hub_sync(agent_filter: Option<&str>, force: bool) -> Result<HubSyncReport, String> {
    hub_sync_filtered(agent_filter, None, force)
}

/// 执行扇出同步（支持同时按 Agent 与中转站条目名称过滤）。
pub fn hub_sync_filtered(
    agent_filter: Option<&str>,
    server_filter: Option<&str>,
    force: bool,
) -> Result<HubSyncReport, String> {
    let hub = load_hub()?;
    let mut ledger = load_ledger()?;
    let filter = agent_filter.map(mcp::normalize_agent_name);
    let target_server = server_filter.map(str::trim).filter(|s| !s.is_empty());
    let mut report = HubSyncReport::default();
    let vars_holder =
        collect_vars_if_needed(hub.servers.values().map(Some).chain(ledger.snapshots.keys().map(|_| None)));

    // 1) hub 内条目（含停用/目标摘除的回收判定）。
    for (name, server) in &hub.servers {
        if let Some(wanted) = target_server {
            if name != wanted {
                continue;
            }
        }
        let mut states = server_states(name, Some(server), &ledger);
        // server_states 不会产出 hub==None 分支，目标集合已含台账托管者。
        states.retain(|st| filter.as_ref().map(|f| f == &st.agent).unwrap_or(true));
        let targets = resolve_targets(&server.targets);
        let deliver = server.enabled;
        for st in states {
            match apply_state(name, server, &st, &targets, deliver, force, vars_holder.as_ref(), &mut ledger, &mut report) {
                Ok(()) => {}
                Err(e) => {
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
    }

    // 2) 台账孤儿（hub 已删除的 server）。
    let orphan_servers: Vec<String> = ledger
        .snapshots
        .keys()
        .filter(|name| !hub.servers.contains_key(*name) && target_server.map(|w| w == name.as_str()).unwrap_or(true))
        .cloned()
        .collect();
    for name in orphan_servers {
        let agents: Vec<String> = ledger.snapshots.get(&name).map(|m| m.keys().cloned().collect()).unwrap_or_default();
        let mut dirty = false;
        for agent in agents {
            if let Some(f) = &filter {
                if f != &agent {
                    continue;
                }
            }
            let st = server_states(&name, None, &ledger).into_iter().find(|s| s.agent == agent);
            let Some(st) = st else { continue };
            match st.state.as_str() {
                "pending_remove" => match reclaim(&name, &agent) {
                    Ok(true) => {
                        ledger.snapshots.get_mut(&name).map(|m| m.remove(&agent));
                        dirty = true;
                        report.removed += 1;
                        report.actions.push(HubSyncAction { server: name.clone(), agent, action: "removed".into(), state: st.state, detail: String::new() });
                    }
                    Ok(false) => {
                        report.skipped += 1;
                        report.actions.push(HubSyncAction { server: name.clone(), agent, action: "skipped".into(), state: st.state.clone(), detail: i18n::msg("hub.skip_unmanaged") });
                    }
                    Err(e) => {
                        report.failed += 1;
                        report.actions.push(HubSyncAction { server: name.clone(), agent, action: "failed".into(), state: st.state, detail: e });
                    }
                },
                "conflict" if force => match reclaim(&name, &agent) {
                    Ok(_) => {
                        ledger.snapshots.get_mut(&name).map(|m| m.remove(&agent));
                        dirty = true;
                        report.removed += 1;
                        report.actions.push(HubSyncAction { server: name.clone(), agent, action: "forced".into(), state: st.state, detail: String::new() });
                    }
                    Err(e) => {
                        report.failed += 1;
                        report.actions.push(HubSyncAction { server: name.clone(), agent, action: "failed".into(), state: st.state, detail: e });
                    }
                },
                "clean" => {
                    ledger.snapshots.get_mut(&name).map(|m| m.remove(&agent));
                    dirty = true;
                }
                _ => {
                    report.skipped += 1;
                    report.actions.push(HubSyncAction { server: name.clone(), agent, action: "skipped".into(), state: st.state, detail: i18n::msg("hub.drift_detail") });
                }
            }
        }
        if dirty && ledger.snapshots.get(&name).map(|m| m.is_empty()).unwrap_or(true) {
            ledger.snapshots.remove(&name);
        }
    }

    // 3) 清理空壳。
    let empties: Vec<String> = ledger.snapshots.iter().filter(|(_, m)| m.is_empty()).map(|(k, _)| k.clone()).collect();
    for k in empties {
        ledger.snapshots.remove(&k);
    }
    save_ledger(&ledger)?;
    Ok(report)
}

/// 写入目标条目并登记台账快照；action_kind 取 written / forced。
fn commit_entry(
    name: &str,
    srv: &HubServer,
    st: &AgentSyncState,
    vars: Option<&BTreeMap<String, String>>,
    ledger: &mut HubLedger,
    report: &mut HubSyncReport,
    action_kind: &str,
) -> Result<(), String> {
    let target = to_agent_entry(&st.agent, srv, vars)?;
    mcp::upsert_mcp_entry(&st.agent, name, target.clone())?;
    ledger.snapshots.entry(name.to_string()).or_default().insert(st.agent.clone(), target);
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

#[allow(clippy::too_many_arguments)]
fn apply_state(
    name: &str,
    srv: &HubServer,
    st: &AgentSyncState,
    targets: &[String],
    deliver: bool,
    force: bool,
    vars: Option<&BTreeMap<String, String>>,
    ledger: &mut HubLedger,
    report: &mut HubSyncReport,
) -> Result<(), String> {
    let should_deliver = deliver && targets.iter().any(|t| t == &st.agent);
    match st.state.as_str() {
        "synced" | "clean" => Ok(()),
        "pending" | "pending_update" if should_deliver => commit_entry(name, srv, st, vars, ledger, report, "written"),
        "pending" | "pending_update" => {
            // 不该投递却出现待写状态（理论不可达），按回收处理。
            reclaim_or_skip(name, st, force, ledger, report)
        }
        "pending_remove" if !should_deliver => reclaim_or_skip(name, st, force, ledger, report),
        "conflict" => {
            if !force {
                report.skipped += 1;
                report.actions.push(HubSyncAction {
                    server: name.to_string(),
                    agent: st.agent.clone(),
                    action: "skipped".into(),
                    state: st.state.clone(),
                    detail: if st.detail.is_empty() { i18n::msg("hub.drift_detail") } else { st.detail.clone() },
                });
                return Ok(());
            }
            if should_deliver {
                commit_entry(name, srv, st, vars, ledger, report, "forced")
            } else {
                reclaim_or_skip(name, st, true, ledger, report)
            }
        }
        "env_missing" | "invalid" => {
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
        // 目标摘除/停用但状态仍是 synced 等：走回收判定。
        _ if !should_deliver => reclaim_or_skip(name, st, force, ledger, report),
        _ => Ok(()),
    }
}

fn reclaim_or_skip(
    name: &str,
    st: &AgentSyncState,
    force: bool,
    ledger: &mut HubLedger,
    report: &mut HubSyncReport,
) -> Result<(), String> {
    match reclaim(name, &st.agent) {
        Ok(true) => {
            ledger.snapshots.get_mut(name).map(|m| m.remove(&st.agent));
            if ledger.snapshots.get(name).map(|m| m.is_empty()).unwrap_or(false) {
                ledger.snapshots.remove(name);
            }
            report.removed += 1;
            report.actions.push(HubSyncAction {
                server: name.to_string(),
                agent: st.agent.clone(),
                action: "removed".into(),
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
                detail: i18n::msg("hub.skip_unmanaged"),
            });
            Ok(())
        }
        Err(e) => {
            if st.state == "conflict" && force {
                // 漂移冲突 + 回收：force 下删除并清快照。
                delete_entry_silent(name, &st.agent);
                ledger.snapshots.get_mut(name).map(|m| m.remove(&st.agent));
                report.removed += 1;
                report.actions.push(HubSyncAction {
                    server: name.to_string(),
                    agent: st.agent.clone(),
                    action: "forced".into(),
                    state: st.state.clone(),
                    detail: String::new(),
                });
                return Ok(());
            }
            Err(e)
        }
    }
}

/// 从 Agent 文件删除条目；返回 Ok(false) 表示文件里本就没有该键（视为已回收）。
fn reclaim(name: &str, agent: &str) -> Result<bool, String> {
    let adapter = mcp::adapter_for(agent).ok_or_else(|| i18n::msgf("agent.unsupported", &[("name", agent)]))?;
    if mcp::find_raw_entry(&adapter, name).is_none() {
        return Ok(false);
    }
    match mcp::delete_mcp_entry(agent, name) {
        Ok(_) => Ok(true),
        Err(e) if e == i18n::msgf("mcp.entry_not_found", &[("name", name)]) => Ok(false),
        Err(e) => Err(e),
    }
}

fn delete_entry_silent(name: &str, agent: &str) {
    let _ = mcp::delete_mcp_entry(agent, name);
}

// ---------------------------------------------------------------------------
// hub 条目 CRUD 与总览
// ---------------------------------------------------------------------------

/// hub 条目视图：仅暴露 env/headers 键名，不回落明文值（088 安全惯例）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct HubServerView {
    pub name: String,
    pub transport: String,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub url: Option<String>,
    pub enabled: bool,
    pub targets: Vec<String>,
    pub env_keys: Vec<String>,
    pub header_keys: Vec<String>,
    pub states: Vec<AgentSyncState>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct HubOverview {
    pub hub_file: String,
    pub ledger_file: String,
    pub servers: Vec<HubServerView>,
}

pub fn hub_overview() -> Result<HubOverview, String> {
    let hub = load_hub()?;
    let ledger = load_ledger()?;
    let mut names: Vec<String> = hub.servers.keys().cloned().collect();
    for name in ledger.snapshots.keys() {
        if !hub.servers.contains_key(name) {
            names.push(name.clone());
        }
    }
    let servers = names
        .into_iter()
        .map(|name| {
            let states = server_states(&name, hub.servers.get(&name), &ledger);
            match hub.servers.get(&name) {
                Some(s) => HubServerView {
                    name,
                    transport: s.transport.clone(),
                    command: s.command.clone(),
                    args: s.args.clone(),
                    url: s.url.clone(),
                    enabled: s.enabled,
                    targets: s.targets.clone(),
                    env_keys: s.env.keys().cloned().collect(),
                    header_keys: s.headers.keys().cloned().collect(),
                    states,
                },
                None => HubServerView {
                    name,
                    transport: String::new(),
                    command: None,
                    args: Vec::new(),
                    url: None,
                    enabled: false,
                    targets: Vec::new(),
                    env_keys: Vec::new(),
                    header_keys: Vec::new(),
                    states,
                },
            }
        })
        .collect();
    Ok(HubOverview {
        hub_file: hub_path()?.to_string_lossy().to_string(),
        ledger_file: ledger_path()?.to_string_lossy().to_string(),
        servers,
    })
}

/// 校验并落盘一个 hub 条目（新增与编辑同入口）。
pub fn hub_upsert_server(name: &str, mut server: HubServer) -> Result<HubFile, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(i18n::msg("mcp.name_empty"));
    }
    server.transport = server.transport.trim().to_ascii_lowercase();
    if !matches!(server.transport.as_str(), "stdio" | "http" | "sse") {
        return Err(i18n::msgf("hub.transport_invalid", &[("transport", &server.transport)]));
    }
    if server.transport == "stdio" {
        if server.command.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none() {
            return Err(i18n::msg("mcp.entry_target_missing"));
        }
        server.url = None;
        server.headers.clear();
    } else {
        if server.url.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_none() {
            return Err(i18n::msg("mcp.entry_target_missing"));
        }
        server.command = None;
        server.args.clear();
        server.env.clear();
    }
    server.command = server.command.map(|c| c.trim().to_string());
    server.url = server.url.map(|u| u.trim().to_string());
    // 空 targets 是合法语义（不投递任何 Agent，台账条目待回收），不做 all 兜底；
    // 缺省填 "all" 由 serde default（hub.json 缺字段）与调用方（CLI/GUI 新增）负责。
    let mut hub = load_hub()?;
    hub.servers.insert(name, server);
    save_hub(&hub)?;
    Ok(hub)
}

/// 读取单个 hub 条目的完整定义（含 env/headers 明文值）。
/// 仅供 GUI 编辑弹窗回填；CLI/GUI 列表面必须走 `hub_overview` 遮蔽视图。
pub fn hub_get_server(name: &str) -> Result<HubServer, String> {
    load_hub()?
        .servers
        .get(name.trim())
        .cloned()
        .ok_or_else(|| i18n::msgf("mcp.entry_not_found", &[("name", name)]))
}

/// 对中转站条目执行握手测活（展开 `$LOOM:` 引用后按 zcode 规范形态发起 initialize 探测）。
pub fn hub_probe_server(name: &str) -> Result<mcp::McpProbeResult, String> {
    let trimmed = name.trim();
    let hub = load_hub()?;
    let srv = hub
        .servers
        .get(trimmed)
        .ok_or_else(|| i18n::msgf("mcp.entry_not_found", &[("name", trimmed)]))?;
    let vars_holder = collect_vars_if_needed(std::iter::once(Some(srv)));
    let empty_vars = BTreeMap::new();
    let vars = vars_holder.as_ref().unwrap_or(&empty_vars);
    let mut missing_keys: Vec<String> = Vec::new();
    if let Err(keys) = expand_refs(&srv.env, vars) {
        missing_keys.extend(keys);
    }
    if let Err(keys) = expand_refs(&srv.headers, vars) {
        missing_keys.extend(keys);
    }
    if !missing_keys.is_empty() {
        return Ok(mcp::McpProbeResult {
            agent: "hub".to_string(),
            name: trimmed.to_string(),
            state: "dead".to_string(),
            code: "hub.env_ref_missing".to_string(),
            detail: env_missing_msg(&missing_keys),
            latency_ms: 0,
        });
    }
    // zcode 形态完整保留 type(stdio/http/sse)、command、args、env、url、headers，最贴近中转站语义。
    let raw = to_agent_entry("zcode", srv, vars_holder.as_ref())?;
    Ok(mcp::probe_raw_entry("hub", trimmed, &raw))
}

/// 从 hub 移除条目；各 Agent 文件的实际回收发生在下一次 `hub_sync`（依据台账）。
pub fn hub_delete_server(name: &str) -> Result<bool, String> {
    let mut hub = load_hub()?;
    let removed = hub.servers.remove(name.trim()).is_some();
    if removed {
        save_hub(&hub)?;
    }
    Ok(removed)
}

// ---------------------------------------------------------------------------
// 收集导入（spec 093-087f）
// ---------------------------------------------------------------------------

/// Agent 原生条目 → hub 中性形态的逆向归一（`to_agent_entry` 的反向）。
/// 仅识别 hub schema 已承载的键（command/args/env|environment/url/headers/type/enabled），
/// 各家额外键（timeoutMs、cwd 等）被丢弃——首次 sync 归一化时条目会以 hub 形态收敛。
/// command 与 url 双缺或无法识别时返回 None。产出 `targets` 为空，由调用方按发现来源填充。
pub fn from_agent_entry(raw: &Value) -> Option<HubServer> {
    let str_field = |key: &str| -> Option<String> {
        raw.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let url = str_field("url");
    let transport = match raw.get("type").and_then(Value::as_str).map(|t| t.to_ascii_lowercase()) {
        Some(t) if matches!(t.as_str(), "local" | "stdio") => "stdio",
        Some(t) if matches!(t.as_str(), "remote" | "http") => "http",
        Some(t) if t == "sse" => "sse",
        _ => {
            // 无有效 type：有 command 即 stdio，否则有 url 即 http。
            if str_field("command").is_some() || matches!(raw.get("command"), Some(Value::Array(_))) {
                "stdio"
            } else if url.is_some() {
                "http"
            } else {
                return None;
            }
        }
    };
    let mut server = HubServer {
        transport: transport.to_string(),
        targets: Vec::new(),
        enabled: raw.get("enabled").and_then(Value::as_bool).unwrap_or(true),
        ..Default::default()
    };
    if server.transport == "stdio" {
        let mut command = str_field("command");
        let mut args: Vec<String> = Vec::new();
        if let Some(Value::Array(arr)) = raw.get("command") {
            // opencode 数组形态：首元素命令，其余参数。
            let parts: Vec<String> = arr
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect();
            if parts.is_empty() {
                return None;
            }
            command = Some(parts[0].clone());
            args.extend(parts[1..].iter().cloned());
        } else if let Some(Value::Array(arr)) = raw.get("args") {
            args.extend(
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
            );
        }
        server.command = command;
        server.args = args;
        // opencode 用 environment，其余用 env；取值键二选一。
        let env_src = raw.get("env").or_else(|| raw.get("environment"));
        server.env = string_map(env_src);
        server.url = None;
        server.headers.clear();
        if server.command.as_deref().map(str::is_empty).unwrap_or(true) {
            return None;
        }
    } else {
        server.url = url;
        server.headers = string_map(raw.get("headers"));
        server.command = None;
        server.args.clear();
        server.env.clear();
        server.url.as_ref()?;
    }
    Some(server)
}

/// 提取 object 中的字符串键值表；非字符串值转为紧凑 JSON 字面量，null 跳过。
fn string_map(src: Option<&Value>) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Some(Value::Object(map)) = src {
        for (k, v) in map {
            if let Some(s) = v.as_str() {
                out.insert(k.clone(), s.to_string());
            } else if !v.is_null() {
                out.insert(k.clone(), v.to_string());
            }
        }
    }
    out
}

/// 收集结果汇总：仅计数与条目名，不携带任何 env/headers 明文值。
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct HubCollectReport {
    /// 新导入 hub 的条目数。
    pub imported: usize,
    pub names: Vec<String>,
    /// hub 已有同名条目，保留 hub 事实源。
    pub skipped_existing: usize,
    /// Agent 侧已停用条目（hub 的 enabled=false 语义是回收，不能映射）。
    pub skipped_disabled: usize,
    /// 同名不同形态，后到者跳过。
    pub conflicts: usize,
    /// 无法逆向归一。
    pub failed: usize,
}

/// 一键收集：扫描全部可写 Agent 的原生条目，逆向归一导入 hub 并登记台账快照。
/// 同名条目内容一致时合并 targets（显式列举发现 Agent，不用 "all"）；同名不同形
/// 按适配器表序先到先得。本函数只写 `~/.loom` 两个文件，绝不反写 Agent 配置。
pub fn hub_collect() -> Result<HubCollectReport, String> {
    let mut hub = load_hub()?;
    let mut ledger = load_ledger()?;
    let mut report = HubCollectReport::default();
    // name → (归一后 server, [(发现 Agent, 导入时原生快照)])；server.targets 保持空以策内容比对。
    let mut pending: BTreeMap<String, (HubServer, Vec<(String, Value)>)> = BTreeMap::new();

    for row in mcp::mcp_overview() {
        if row.capability != "writable" {
            continue;
        }
        for entry in &row.entries {
            // mcode/agy 无 toggle 字段（entry.enabled 恒 None），raw 里出现 enabled=false 也要跳过。
            let disabled = entry.enabled == Some(false)
                || entry.raw.get("enabled").and_then(Value::as_bool) == Some(false);
            if disabled {
                report.skipped_disabled += 1;
                continue;
            }
            if hub.servers.contains_key(&entry.name) {
                report.skipped_existing += 1;
                continue;
            }
            let Some(mut srv) = from_agent_entry(&entry.raw) else {
                report.failed += 1;
                continue;
            };
            srv.enabled = true; // 停用条目已在上方跳过；导入条目默认可投递
            match pending.get_mut(&entry.name) {
                None => {
                    pending.insert(entry.name.clone(), (srv, vec![(row.agent.clone(), entry.raw.clone())]));
                }
                Some((exist, agents)) => {
                    if *exist == srv {
                        if !agents.iter().any(|(a, _)| a == &row.agent) {
                            agents.push((row.agent.clone(), entry.raw.clone()));
                        }
                    } else {
                        report.conflicts += 1;
                    }
                }
            }
        }
    }

    for (name, (mut srv, origin)) in pending {
        srv.targets = origin.iter().map(|(a, _)| a.clone()).collect();
        hub.servers.insert(name.clone(), srv);
        let snaps = ledger.snapshots.entry(name.clone()).or_default();
        for (agent, raw) in origin {
            snaps.insert(agent, raw);
        }
        report.imported += 1;
        report.names.push(name);
    }
    if report.imported > 0 {
        save_hub(&hub)?;
        save_ledger(&ledger)?;
    }
    Ok(report)
}

// ---------------------------------------------------------------------------
// 单元测试
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    struct HubSandbox;
    impl HubSandbox {
        fn new(tag: &str) -> Self {
            let root = std::env::temp_dir().join(format!("loom-hub-test-{}-{}", tag, std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(&root).expect("create sandbox");
            std::env::set_var("LOOM_MCP_HUB_DIR", &root);
            std::env::set_var("MINIMAX_DATA_DIR", root.join("minimax").to_str().unwrap());
            std::env::set_var("ZCODE_DATA_BASE_DIR", root.join("zcode").to_str().unwrap());
            HubSandbox
        }
    }
    impl Drop for HubSandbox {
        fn drop(&mut self) {
            std::env::remove_var("LOOM_MCP_HUB_DIR");
            std::env::remove_var("MINIMAX_DATA_DIR");
            std::env::remove_var("ZCODE_DATA_BASE_DIR");
        }
    }

    fn stdio_server(command: &str, args: &[&str], targets: &[&str]) -> HubServer {
        HubServer {
            transport: "stdio".into(),
            command: Some(command.into()),
            args: args.iter().map(|s| s.to_string()).collect(),
            env: BTreeMap::new(),
            url: None,
            headers: BTreeMap::new(),
            enabled: true,
            targets: targets.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn test_expand_refs() {
        let vars: BTreeMap<String, String> =
            [("TOKEN".to_string(), "abc".to_string()), ("BASE".to_string(), "x".to_string())]
                .into_iter()
                .collect();
        let map: BTreeMap<String, String> = [
            ("A".to_string(), "$LOOM:TOKEN".to_string()),
            ("B".to_string(), "literal".to_string()),
            ("C".to_string(), "Bearer $LOOM:TOKEN".to_string()),
            ("D".to_string(), "https://$LOOM:BASE.example/$LOOM:TOKEN".to_string()),
        ]
        .into_iter()
        .collect();
        let out = expand_refs(&map, &vars).expect("ok");
        assert_eq!(out.get("A").map(String::as_str), Some("abc"));
        assert_eq!(out.get("B").map(String::as_str), Some("literal"));
        assert_eq!(out.get("C").map(String::as_str), Some("Bearer abc"));
        assert_eq!(out.get("D").map(String::as_str), Some("https://x.example/abc"));
        let bad: BTreeMap<String, String> = [
            ("K".to_string(), "$LOOM:MISSING".to_string()),
            ("H".to_string(), "Bearer $LOOM:MISSING and $LOOM:OTHER_MISSING".to_string()),
        ]
        .into_iter()
        .collect();
        let missing = expand_refs(&bad, &vars).expect_err("missing");
        assert_eq!(missing, vec!["MISSING".to_string(), "OTHER_MISSING".to_string()]);
    }

    #[test]
    fn test_to_agent_entry_shapes() {
        let vars: BTreeMap<String, String> =
            [("KEY".to_string(), "secret".to_string())].into_iter().collect();
        let mut srv = stdio_server("npx", &["-y", "pkg"], &["opencode", "zcode", "mcode", "agy"]);
        srv.env.insert("API_KEY".into(), "$LOOM:KEY".into());

        let oc = to_agent_entry("opencode", &srv, Some(&vars)).unwrap();
        assert_eq!(oc["type"], "local");
        assert_eq!(oc["command"], serde_json::json!(["npx", "-y", "pkg"]));
        assert_eq!(oc["environment"]["API_KEY"], "secret");
        assert_eq!(oc["enabled"], true);

        let zc = to_agent_entry("zcode", &srv, Some(&vars)).unwrap();
        assert_eq!(zc["type"], "stdio");
        assert_eq!(zc["command"], "npx");
        assert_eq!(zc["args"], serde_json::json!(["-y", "pkg"]));
        assert_eq!(zc["env"]["API_KEY"], "secret");
        assert_eq!(zc.as_object().map(|o| o.len()), Some(4));

        let mc = to_agent_entry("mcode", &srv, Some(&vars)).unwrap();
        assert_eq!(mc["type"], "stdio");
        assert_eq!(mc["command"], "npx");

        let ag = to_agent_entry("agy", &srv, Some(&vars)).unwrap();
        assert!(ag.get("type").is_none());
        assert_eq!(ag["command"], "npx");

        // $LOOM 引用缺失 → env_missing 错误。
        let err = to_agent_entry("agy", &srv, None).expect_err("missing var");
        assert!(err.contains("KEY"), "detail: {err}");

        // 远程形态。
        let mut remote = HubServer {
            transport: "http".into(),
            url: Some("https://example.com/mcp".into()),
            ..Default::default()
        };
        remote.headers.insert("Authorization".into(), "$LOOM:KEY".into());
        let zc_remote = to_agent_entry("zcode", &remote, Some(&vars)).unwrap();
        assert_eq!(zc_remote["type"], "http");
        assert_eq!(zc_remote["headers"]["Authorization"], "secret");
        let ag_remote = to_agent_entry("agy", &remote, Some(&vars)).unwrap();
        assert!(ag_remote.get("type").is_none());
        let oc_remote = to_agent_entry("opencode", &remote, Some(&vars)).unwrap();
        assert_eq!(oc_remote["type"], "remote");
        assert_eq!(oc_remote["url"], "https://example.com/mcp");
    }

    #[test]
    fn test_compare_state_matrix() {
        let target = serde_json::json!({"command": "npx"});
        let snap = serde_json::json!({"command": "npx"});
        let drift = serde_json::json!({"command": "bun"});
        assert_eq!(compare_state(&target, Some(&snap), Some(&snap), true), ("synced", String::new()));
        let hub_changed = serde_json::json!({"command": "pnpm"});
        assert_eq!(compare_state(&hub_changed, Some(&snap), Some(&snap), true), ("pending_update", String::new()));
        assert_eq!(compare_state(&target, Some(&drift), Some(&snap), true).0, "conflict");
        assert_eq!(compare_state(&target, Some(&target), None, true).0, "synced");
        assert_eq!(compare_state(&target, Some(&drift), None, true).0, "conflict");
        assert_eq!(compare_state(&target, None, Some(&snap), true), ("pending", String::new()));
        assert_eq!(compare_state(&target, None, None, true), ("pending", String::new()));
        // 不投递分支
        assert_eq!(compare_state(&target, Some(&snap), Some(&snap), false), ("pending_remove", String::new()));
        assert_eq!(compare_state(&target, Some(&drift), Some(&snap), false).0, "conflict");
        assert_eq!(compare_state(&target, None, Some(&snap), false), ("clean", String::new()));
        assert_eq!(compare_state(&target, None, None, false), ("clean", String::new()));
    }

    #[test]
    fn test_hub_load_save_roundtrip() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("roundtrip");
        let mut hub = load_hub().unwrap();
        assert!(hub.servers.is_empty());
        hub.servers.insert("demo".into(), stdio_server("npx", &["-y", "d"], &["mcode"]));
        save_hub(&hub).unwrap();
        let again = load_hub().unwrap();
        assert_eq!(again.servers.len(), 1);
        assert_eq!(again.servers["demo"].targets, vec!["mcode".to_string()]);
        let overview = hub_overview().unwrap();
        let view = overview.servers.iter().find(|s| s.name == "demo").unwrap();
        assert_eq!(view.states.len(), 1);
        assert_eq!(view.states[0].state, "pending");
    }

    #[test]
    fn test_hub_upsert_validation() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("validation");
        let err = hub_upsert_server("bad", stdio_server("  ", &[], &["all"])).expect_err("no command");
        assert!(!err.is_empty());
        let weird = HubServer { transport: "qpTx".into(), command: Some("x".into()), ..Default::default() };
        assert!(hub_upsert_server("weird", weird).is_err());
        let mut remote = HubServer {
            transport: "sse".into(),
            url: Some("https://a/b".into()),
            command: Some("stray".into()),
            ..Default::default()
        };
        hub_upsert_server("remote-one", remote.clone()).unwrap();
        remote.url = None;
        assert!(hub_upsert_server("remote-two", remote).is_err());
        let hub = load_hub().unwrap();
        let stored = &hub.servers["remote-one"];
        assert!(stored.command.is_none(), "remote strips stray command");
        assert!(hub_delete_server("remote-one").unwrap());
        assert!(!hub_delete_server("ghost").unwrap());
    }

    #[test]
    fn test_sync_write_conflict_force_and_reclaim() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("sync");
        // 仅投递 mcode/zcode（路径可被沙箱重定向），避免触碰真实用户配置与其他 Agent。
        hub_upsert_server("demo", stdio_server("npx", &["-y", "demo-pkg"], &["mcode", "zcode"])).unwrap();

        // 首轮 sync：两个 Agent 均写入。
        let report = hub_sync(None, false).unwrap();
        assert_eq!(report.written, 2, "actions: {:?}", report.actions);

        // 再 diff：synced。
        let diff = hub_diff().unwrap();
        let demo = diff.iter().find(|d| d.name == "demo").unwrap();
        assert!(demo.states.iter().all(|s| s.state == "synced"), "{:?}", demo.states);

        // 外部漂移 mcode 侧条目。
        let mcode_file = PathBuf::from(std::env::var("MINIMAX_DATA_DIR").unwrap()).join("mcp.json");
        let mut root: Value = serde_json::from_str(&fs::read_to_string(&mcode_file).unwrap()).unwrap();
        root["mcpServers"]["demo"]["command"] = Value::String("tampered".into());
        fs::write(&mcode_file, serde_json::to_string_pretty(&root).unwrap()).unwrap();
        let diff = hub_diff().unwrap();
        let mstate = &diff
            .iter()
            .find(|d| d.name == "demo")
            .unwrap()
            .states
            .iter()
            .find(|s| s.agent == "mcode")
            .unwrap();
        assert_eq!(mstate.state, "conflict");

        // 默认 sync 不覆盖；force 覆盖并恢复 synced。
        let report = hub_sync(None, false).unwrap();
        assert_eq!(report.written, 0);
        assert!(report.actions.iter().any(|a| a.action == "skipped" && a.agent == "mcode"));
        let root2: Value = serde_json::from_str(&fs::read_to_string(&mcode_file).unwrap()).unwrap();
        assert_eq!(root2["mcpServers"]["demo"]["command"], "tampered");
        let report = hub_sync(None, true).unwrap();
        assert!(report.actions.iter().any(|a| a.action == "forced" && a.agent == "mcode"));
        let root3: Value = serde_json::from_str(&fs::read_to_string(&mcode_file).unwrap()).unwrap();
        assert_eq!(root3["mcpServers"]["demo"]["command"], "npx");

        // hub 停用 → sync 回收；非托管同名条目不受影响。
        let mut off = stdio_server("npx", &["-y", "demo-pkg"], &["mcode", "zcode"]);
        off.enabled = false;
        hub_upsert_server("demo", off).unwrap();
        let report = hub_sync(Some("mcode"), false).unwrap();
        assert_eq!(report.removed, 1, "{:?}", report.actions);
        let adapter = mcp::adapter_for("mcode").unwrap();
        assert!(mcp::find_raw_entry(&adapter, "demo").is_none());
        // zcode 侧未过滤命中：仍保留（随后整体 sync 清理）。
        let zcode_adapter = mcp::adapter_for("zcode").unwrap();
        assert!(mcp::find_raw_entry(&zcode_adapter, "demo").is_some());
        hub_sync(None, false).unwrap();
        assert!(mcp::find_raw_entry(&zcode_adapter, "demo").is_none());

        // 台账中 demo 已彻底清空。
        let ledger = load_ledger().unwrap();
        assert!(!ledger.snapshots.contains_key("demo"));
    }

    #[test]
    fn test_upsert_keeps_empty_targets_and_reclaims_all() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("empty-targets");
        hub_upsert_server("demo", stdio_server("npx", &["-y", "demo-pkg"], &["mcode"])).unwrap();
        hub_sync(None, false).unwrap();

        // 显式清空 targets：upsert 不再打回 all，sync 依据台账把已托管条目全部回收。
        hub_upsert_server("demo", stdio_server("npx", &["-y", "demo-pkg"], &[])).unwrap();
        let hub = load_hub().unwrap();
        assert!(hub.servers["demo"].targets.is_empty(), "empty targets must survive upsert");
        let ov = hub_overview().unwrap();
        let mstate = ov
            .servers
            .iter()
            .find(|s| s.name == "demo")
            .and_then(|s| s.states.iter().find(|x| x.agent == "mcode"))
            .expect("mcode row");
        assert_eq!(mstate.state, "pending_remove", "{:?}", mstate);
        let report = hub_sync(None, false).unwrap();
        assert_eq!(report.removed, 1, "{:?}", report.actions);
        let adapter = mcp::adapter_for("mcode").unwrap();
        assert!(mcp::find_raw_entry(&adapter, "demo").is_none());
    }

    #[test]
    fn test_sync_reclaims_target_removed_drifted_entry_forced_reclaim() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("reclaim-drift");
        hub_upsert_server("demo", stdio_server("npx", &["-y", "demo-pkg"], &["mcode", "zcode"])).unwrap();
        hub_sync(None, false).unwrap();

        // 模拟用户场景：Agent 侧停用条目（漂移）→ 从 hub 摘除该 target → 强制同步应回收。
        mcp::set_mcp_enabled("zcode", "demo", false).unwrap();
        hub_upsert_server("demo", stdio_server("npx", &["-y", "demo-pkg"], &["mcode"])).unwrap();
        let ov = hub_overview().unwrap();
        let zst = ov
            .servers
            .iter()
            .find(|s| s.name == "demo")
            .and_then(|s| s.states.iter().find(|x| x.agent == "zcode"))
            .expect("zcode row");
        assert_eq!(zst.state, "conflict", "drift row: {:?}", zst);

        let report = hub_sync(None, true).unwrap();
        let adapter = mcp::adapter_for("zcode").unwrap();
        assert!(
            mcp::find_raw_entry(&adapter, "demo").is_none(),
            "forced sync must reclaim drifted entry, actions: {:?}",
            report.actions
        );
        let ledger = load_ledger().unwrap();
        assert!(
            !ledger.snapshots.get("demo").map(|m| m.contains_key("zcode")).unwrap_or(false),
            "snapshot must be cleared, actions: {:?}",
            report.actions
        );
    }

    #[test]
    fn test_sync_reclaims_deleted_server_and_protects_unmanaged() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("reclaim");
        hub_upsert_server("temp", stdio_server("cmd-a", &[], &["zcode"])).unwrap();
        // 同时在 zcode 文件里放一个非 hub 创建的条目。
        let zcode_file = PathBuf::from(std::env::var("ZCODE_DATA_BASE_DIR").unwrap()).join("cli").join("setting.json");
        fs::create_dir_all(zcode_file.parent().unwrap()).unwrap();
        let foreign = serde_json::json!({
            "mcp": { "servers": { "foreign": { "command": "keep-me" } } }
        });
        fs::write(&zcode_file, serde_json::to_string_pretty(&foreign).unwrap()).unwrap();
        hub_sync(None, false).unwrap();
        let adapter = mcp::adapter_for("zcode").unwrap();
        assert!(mcp::find_raw_entry(&adapter, "temp").is_some());

        // hub 删除 temp → sync 精确回收，foreign 原样保留。
        hub_delete_server("temp").unwrap();
        let report = hub_sync(None, false).unwrap();
        assert_eq!(report.removed, 1, "{:?}", report.actions);
        assert!(mcp::find_raw_entry(&adapter, "temp").is_none());
        assert!(mcp::find_raw_entry(&adapter, "foreign").is_some());
        let ledger = load_ledger().unwrap();
        assert!(ledger.snapshots.is_empty());
    }

    #[test]
    fn test_sync_env_missing_skips_and_literal_needs_no_storage() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("envmissing");
        let mut srv = stdio_server("npx", &["-y", "p"], &["mcode"]);
        srv.env.insert("SECRET".into(), "$LOOM:NO_SUCH_VAR_9F3".into());
        hub_upsert_server("ref-demo", srv).unwrap();
        let report = hub_sync(None, false).unwrap();
        assert_eq!(report.written, 0);
        assert!(report.actions.iter().any(|a| a.action == "skipped" && a.state == "env_missing"), "{:?}", report.actions);
        let adapter = mcp::adapter_for("mcode").unwrap();
        assert!(mcp::find_raw_entry(&adapter, "ref-demo").is_none());
    }

    #[test]
    fn test_resolve_targets() {
        let all = resolve_targets(&["all".into()]);
        assert_eq!(all, vec!["opencode".to_string(), "mcode".to_string(), "zcode".to_string(), "agy".to_string()]);
        let mixed = resolve_targets(&["MiniMax".into(), "ghost".into(), "zcode".into()]);
        assert_eq!(mixed, vec!["mcode".to_string(), "zcode".to_string()]);
    }

    #[test]
    fn test_from_agent_entry_roundtrip() {
        // 规范形态：hub → 各家原生 → 逆向归一，必须回到同一 hub 形态。
        let mut srv = stdio_server("npx", &["-y", "demo"], &[]);
        srv.env.insert("K".into(), "V".into());
        for agent in ["opencode", "zcode", "mcode", "agy"] {
            let native = to_agent_entry(agent, &srv, None).unwrap();
            let back = from_agent_entry(&native).unwrap_or_else(|| panic!("collectible: {agent}"));
            assert_eq!(back, srv, "roundtrip {agent}");
        }
        let mut remote = HubServer {
            transport: "http".into(),
            url: Some("https://example.com/mcp".into()),
            targets: Vec::new(),
            ..Default::default()
        };
        remote.headers.insert("Authorization".into(), "Bearer x".into());
        for agent in ["opencode", "zcode", "mcode", "agy"] {
            let native = to_agent_entry(agent, &remote, None).unwrap();
            assert_eq!(from_agent_entry(&native).unwrap(), remote, "remote roundtrip {agent}");
        }
        // 变体形态：数组 command + environment 键（opencode 手编风格）。
        let variant = serde_json::json!({"type":"local","command":["bun","x.ts"],"environment":{"A":"b"},"enabled":true});
        let got = from_agent_entry(&variant).unwrap();
        assert_eq!(got.transport, "stdio");
        assert_eq!(got.command.as_deref(), Some("bun"));
        assert_eq!(got.args, vec!["x.ts".to_string()]);
        assert_eq!(got.env.get("A").map(String::as_str), Some("b"));
        // sse 显式 type 保留；无效形态返回 None。
        let sse = serde_json::json!({"type":"sse","url":"https://a/b"});
        assert_eq!(from_agent_entry(&sse).unwrap().transport, "sse");
        assert!(from_agent_entry(&serde_json::json!({"type":"stdio"})).is_none());
        assert!(from_agent_entry(&serde_json::json!({})).is_none());
        assert!(from_agent_entry(&serde_json::json!({"command":[]})).is_none());
    }

    #[test]
    fn test_hub_collect_merge_conflict_skip_and_idempotent() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("collect");
        // 沙箱内布置 mcode/zcode 原生配置；opencode/agy 路径不可重定向，断言只针对 coll-* 前缀。
        let mcode_dir = PathBuf::from(std::env::var("MINIMAX_DATA_DIR").unwrap());
        fs::create_dir_all(&mcode_dir).unwrap();
        let mcode_file = mcode_dir.join("mcp.json");
        let mcode_root = serde_json::json!({
            "mcpServers": {
                "coll-a": {"command": "npx", "args": ["-y", "coll-a"], "env": {"K": "V"}},
                "coll-off": {"command": "sleep", "enabled": false},
                "coll-d": {"command": "first-mcode"}
            }
        });
        fs::write(&mcode_file, serde_json::to_string_pretty(&mcode_root).unwrap()).unwrap();
        let zcode_dir = PathBuf::from(std::env::var("ZCODE_DATA_BASE_DIR").unwrap()).join("cli");
        fs::create_dir_all(&zcode_dir).unwrap();
        let zcode_file = zcode_dir.join("setting.json");
        fs::write(
            &zcode_file,
            serde_json::to_string_pretty(&serde_json::json!({
                "mcp": { "servers": {
                    "coll-a": {"type": "stdio", "command": "npx", "args": ["-y", "coll-a"], "env": {"K": "V"}},
                    "coll-z": {"type": "http", "url": "https://z.example/mcp"},
                    "coll-d": {"type": "stdio", "command": "different-zcode"}
                } }
            }))
            .unwrap(),
        )
        .unwrap();

        let report = hub_collect().unwrap();
        let hub = load_hub().unwrap();
        let a = &hub.servers["coll-a"];
        assert_eq!(a.targets, vec!["mcode".to_string(), "zcode".to_string()]);
        assert_eq!(a.command.as_deref(), Some("npx"));
        assert_eq!(hub.servers["coll-z"].transport, "http");
        assert_eq!(hub.servers["coll-d"].command.as_deref(), Some("first-mcode"), "适配器表序先到先得");
        assert!(!hub.servers.contains_key("coll-off"));
        assert!(report.names.contains(&"coll-a".to_string()));
        assert!(report.conflicts >= 1, "{:?}", report);
        assert!(report.skipped_disabled >= 1, "{:?}", report);

        // 台账快照 = 导入时原生值（不是 hub 归一形态）。
        let ledger = load_ledger().unwrap();
        assert_eq!(ledger.snapshots["coll-a"]["mcode"], mcode_root["mcpServers"]["coll-a"]);
        assert_eq!(ledger.snapshots["coll-a"]["zcode"], serde_json::json!({"type":"stdio","command":"npx","args":["-y","coll-a"],"env":{"K":"V"}}));

        // diff：zcode 侧回环恒等 synced；mcode 侧缺 type 键为 pending_update（非 conflict）。
        let diff = hub_diff().unwrap();
        let da = diff.iter().find(|d| d.name == "coll-a").unwrap();
        assert_eq!(da.states.iter().find(|s| s.agent == "zcode").unwrap().state, "synced");
        assert_eq!(da.states.iter().find(|s| s.agent == "mcode").unwrap().state, "pending_update");

        // 收集绝不反写 Agent 文件。
        assert_eq!(fs::read_to_string(&mcode_file).unwrap(), serde_json::to_string_pretty(&mcode_root).unwrap());

        // 二次收集幂等：零新增，coll-* 全部计入已有跳过。
        let r2 = hub_collect().unwrap();
        assert_eq!(r2.imported, 0);
        assert!(r2.names.is_empty());
        assert!(r2.skipped_existing >= 3, "{:?}", r2);
    }

    #[test]
    fn test_hub_sync_server_filter_isolates_force() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("server-filter");
        hub_upsert_server("srv-a", stdio_server("npx", &["-y", "a"], &["mcode"])).unwrap();
        hub_upsert_server("srv-b", stdio_server("npx", &["-y", "b"], &["mcode"])).unwrap();
        hub_sync(None, false).unwrap();

        // 人为篡改两个条目制造双冲突。
        let mcode_file = PathBuf::from(std::env::var("MINIMAX_DATA_DIR").unwrap()).join("mcp.json");
        let mut root: Value = serde_json::from_str(&fs::read_to_string(&mcode_file).unwrap()).unwrap();
        root["mcpServers"]["srv-a"]["command"] = Value::String("tampered-a".into());
        root["mcpServers"]["srv-b"]["command"] = Value::String("tampered-b".into());
        fs::write(&mcode_file, serde_json::to_string_pretty(&root).unwrap()).unwrap();

        // 仅对 srv-a 执行强制覆盖：srv-b 必须保留外部修改且继续处于 conflict。
        let report = hub_sync_filtered(None, Some("srv-a"), true).unwrap();
        assert!(report.actions.iter().any(|a| a.server == "srv-a" && a.action == "forced"));
        assert!(!report.actions.iter().any(|a| a.server == "srv-b"));

        let after: Value = serde_json::from_str(&fs::read_to_string(&mcode_file).unwrap()).unwrap();
        assert_eq!(after["mcpServers"]["srv-a"]["command"], "npx");
        assert_eq!(after["mcpServers"]["srv-b"]["command"], "tampered-b");

        let diff = hub_diff().unwrap();
        assert_eq!(diff.iter().find(|d| d.name == "srv-a").unwrap().states[0].state, "synced");
        assert_eq!(diff.iter().find(|d| d.name == "srv-b").unwrap().states[0].state, "conflict");
    }

    #[test]
    fn test_hub_probe_missing_env_ref_and_not_found() {
        let _guard = crate::ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let _sandbox = HubSandbox::new("hub-probe");
        assert!(hub_probe_server("no-such-server").is_err());

        let mut srv = stdio_server("npx", &["-y", "p"], &["mcode"]);
        srv.env.insert("TOKEN".into(), "$LOOM:NO_SUCH_KEY_TEST_999".into());
        hub_upsert_server("probe-missing-env", srv).unwrap();

        let res = hub_probe_server("probe-missing-env").unwrap();
        assert_eq!(res.agent, "hub");
        assert_eq!(res.state, "dead");
        assert_eq!(res.code, "hub.env_ref_missing");
        assert!(res.detail.contains("NO_SUCH_KEY_TEST_999"));
    }
}
