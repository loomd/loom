use crate::i18n;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentConfigFile {
    pub label: String,
    pub path: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentDiscoveryStatus {
    pub name: String,
    pub installed: bool,
    pub version: Option<String>,
    pub executable_path: Option<String>,
    pub config_path: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_config_paths: Vec<AgentConfigFile>,
    pub install_command: String,
    pub download_url: String,
    #[serde(default)]
    pub install_source: String,
    #[serde(default)]
    pub update_command: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq)]
pub struct AgentUpdatePlan {
    pub install_source: String,
    pub display_command: String,
    pub requires_npm: bool,
    pub auto_update_supported: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentUpdateCheckItem {
    pub name: String,
    pub installed: bool,
    pub current_version: Option<String>,
    pub latest_version: Option<String>,
    pub has_update: bool,
    pub executable_path: Option<String>,
    pub install_source: String,
    pub update_command: String,
    pub requires_npm: bool,
    pub error: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AgentUpdateCheckReport {
    pub agents: Vec<AgentUpdateCheckItem>,
    pub npm_installed: bool,
    pub checked_at: u64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct DiscoveryOverview {
    pub agents: Vec<AgentDiscoveryStatus>,
    pub npm_installed: bool,
    pub npm_path: Option<String>,
    pub node_install_command: String,
    pub node_download_url: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct FetchedModel {
    pub id: String,
    pub name: Option<String>,
    pub owned_by: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ModelsResponse {
    pub data: Vec<FetchedModel>,
}

fn dedup_search_dirs(raw_dirs: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut dirs = Vec::with_capacity(raw_dirs.len());
    let mut seen = std::collections::HashSet::new();

    for dir in raw_dirs {
        if dir.as_os_str().is_empty() {
            continue;
        }
        #[cfg(target_os = "windows")]
        let key = {
            let raw = dir.to_string_lossy();
            let trimmed = raw.trim_end_matches(['\\', '/']);
            if trimmed.is_empty() {
                raw.to_lowercase()
            } else {
                trimmed.to_lowercase()
            }
        };
        #[cfg(not(target_os = "windows"))]
        let key = {
            let raw = dir.to_string_lossy();
            let trimmed = raw.trim_end_matches('/');
            if trimmed.is_empty() {
                raw.into_owned()
            } else {
                trimmed.to_string()
            }
        };
        if seen.insert(key) {
            dirs.push(dir);
        }
    }

    dirs
}

/// 收集需要搜索可执行文件的目录。
/// 进程启动时捕获的 `PATH` 可能已过期（例如刚通过 winget 安装 Node.js 后），
/// 因此 Windows 上额外从注册表实时读取持久化的 PATH，并去重避免重复探测同一目录。
pub(crate) fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    dirs.extend(
        crate::storage::manager::registry_path_entries()
            .into_iter()
            .map(PathBuf::from),
    );

    if let Ok(path_val) = std::env::var("PATH") {
        dirs.extend(std::env::split_paths(&path_val));
    }

    dedup_search_dirs(dirs)
}

/// 若指定路径为 Windows Scoop shim（例如 `...\scoop\shims\agy.exe` 配合 `agy.shim`），
/// 解析 `.shim` 内容获取指向的真实目标可执行文件路径；若不是 shim 或目标不存在，则返回原路径。
pub fn resolve_scoop_shim(path: &str) -> String {
    let p = Path::new(path);
    let shim_path = p.with_extension("shim");
    if shim_path.is_file() {
        if let Ok(content) = fs::read_to_string(&shim_path) {
            for line in content.lines() {
                let trimmed = line.trim();
                if trimmed.starts_with("path =") || trimmed.starts_with("path=") {
                    let raw = trimmed.split('=').nth(1).unwrap_or("").trim().trim_matches('"');
                    let target = PathBuf::from(raw);
                    if target.is_file() {
                        return target.to_string_lossy().to_string();
                    }
                }
            }
        }
    }
    path.to_string()
}

pub(crate) fn check_executable_in_dirs(name: &str, dirs: &[PathBuf]) -> Option<String> {
    // 仅探测已知命令名在指定目录列表中的可执行文件（静态存在性检查，绝不执行外部二进制）。
    // Windows 上仅匹配可被 import_cli_tool 接受的扩展名，避免误命中无扩展名 bash shim；
    // macOS / Linux 上优先匹配无扩展名二进制，同时兼容 .sh 脚本。
    #[cfg(target_os = "windows")]
    let candidates = [
        format!("{}.exe", name),
        format!("{}.cmd", name),
        format!("{}.bat", name),
        format!("{}.ps1", name),
    ];
    #[cfg(not(target_os = "windows"))]
    let candidates = [name.to_string(), format!("{}.sh", name)];

    for dir in dirs {
        for cand in &candidates {
            let path = dir.join(cand);
            if path.is_file() {
                return Some(path.to_string_lossy().to_string());
            }
        }
    }
    None
}

pub fn check_executable(name: &str) -> Option<String> {
    let dirs = search_dirs();
    check_executable_in_dirs(name, &dirs)
}

/// 剥离终端输出中的 ANSI CSI 控制序列（如颜色码）。
fn strip_ansi_codes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for next_ch in chars.by_ref() {
                if ('@'..='~').contains(&next_ch) {
                    break;
                }
            }
        } else {
            out.push(ch);
        }
    }
    out
}

/// 从 CLI `--version` / `version` 输出中提取首个合法版本号。
/// 匹配形如 `MAJOR.MINOR.PATCH[.BUILD][-PRERELEASE]` 的版本号，忽略 `+build` 元数据与日期等非版本数字。
pub(crate) fn parse_version_from_output(raw: &str) -> Option<String> {
    let cleaned = strip_ansi_codes(raw);
    for line in cleaned.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let bytes = line.as_bytes();
        for i in 0..bytes.len() {
            if !bytes[i].is_ascii_digit() {
                continue;
            }
            let boundary_ok = if i == 0 {
                true
            } else {
                let prev = bytes[i - 1];
                if !prev.is_ascii_alphanumeric() && prev != b'.' {
                    true
                } else if prev == b'v' || prev == b'V' {
                    i == 1 || (!bytes[i - 2].is_ascii_alphanumeric() && bytes[i - 2] != b'.')
                } else {
                    false
                }
            };
            if !boundary_ok {
                continue;
            }

            let mut j = i;
            let mut dot_parts = 0usize;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            while dot_parts < 3
                && j + 1 < bytes.len()
                && bytes[j] == b'.'
                && bytes[j + 1].is_ascii_digit()
            {
                dot_parts += 1;
                j += 1;
                while j < bytes.len() && bytes[j].is_ascii_digit() {
                    j += 1;
                }
            }

            // 至少需要 3 段点分数字（MAJOR.MINOR.PATCH）
            if dot_parts < 2 {
                continue;
            }
            if j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'.') {
                continue;
            }

            let mut end = j;
            if j < bytes.len() && bytes[j] == b'-' {
                let mut k = j + 1;
                while k < bytes.len()
                    && (bytes[k].is_ascii_alphanumeric() || bytes[k] == b'.' || bytes[k] == b'-')
                {
                    k += 1;
                }
                if k > j + 1 {
                    end = k;
                }
            }

            let candidate = line[i..end].trim_end_matches(['.', '-']);
            if !candidate.is_empty() {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

/// 在无窗口、带超时的子进程中执行版本探测指令。
/// 返回 `(timed_out, Option<(success, stdout, stderr)>)`。
fn run_version_command(
    executable_path: &str,
    args: &[&str],
    timeout: std::time::Duration,
) -> (bool, Option<(bool, String, String)>) {
    #[cfg(target_os = "windows")]
    let (mut cmd, wrapped) = {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let path = Path::new(executable_path);
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let (mut c, is_wrapped) = if ext == "cmd" || ext == "bat" {
            let mut c = std::process::Command::new("cmd");
            c.arg("/C").arg(path).args(args);
            (c, true)
        } else if ext == "ps1" {
            let mut c = std::process::Command::new("powershell");
            c.args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(path)
            .args(args);
            (c, true)
        } else {
            let mut c = std::process::Command::new(path);
            c.args(args);
            (c, false)
        };
        c.creation_flags(CREATE_NO_WINDOW);
        (c, is_wrapped)
    };

    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = std::process::Command::new(executable_path);
        c.args(args);
        c
    };

    if let Ok(path_val) = std::env::join_paths(search_dirs()) {
        cmd.env("PATH", path_val);
    }
    cmd.env("NO_COLOR", "1")
        .env("CI", "1")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let Ok(mut child) = cmd.spawn() else {
        return (false, None);
    };

    let stdout_handle = child.stdout.take().map(|out| {
        std::thread::spawn(move || {
            use std::io::Read;
            let mut buf = Vec::new();
            let _ = out.take(16 * 1024).read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).into_owned()
        })
    });
    let stderr_handle = child.stderr.take().map(|err| {
        std::thread::spawn(move || {
            use std::io::Read;
            let mut buf = Vec::new();
            let _ = err.take(16 * 1024).read_to_end(&mut buf);
            String::from_utf8_lossy(&buf).into_owned()
        })
    });

    let started = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let stdout = stdout_handle
                    .and_then(|h| h.join().ok())
                    .unwrap_or_default();
                let stderr = stderr_handle
                    .and_then(|h| h.join().ok())
                    .unwrap_or_default();
                return (false, Some((status.success(), stdout, stderr)));
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    #[cfg(target_os = "windows")]
                    if wrapped {
                        use std::os::windows::process::CommandExt;
                        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                        let pid_str = child.id().to_string();
                        let _ = std::process::Command::new("taskkill")
                            .args(["/F", "/T", "/PID", &pid_str])
                            .creation_flags(CREATE_NO_WINDOW)
                            .output();
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(h) = stdout_handle {
                        let _ = h.join();
                    }
                    if let Some(h) = stderr_handle {
                        let _ = h.join();
                    }
                    return (true, None);
                }
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(h) = stdout_handle {
                    let _ = h.join();
                }
                if let Some(h) = stderr_handle {
                    let _ = h.join();
                }
                return (false, None);
            }
        }
    }
}

/// 通过直接执行内置白名单 Agent 的 `--version` / `version` 指令探测真实版本。
fn detect_cli_version_by_command(executable_path: &str) -> Option<String> {
    let (timed_out, first) =
        run_version_command(executable_path, &["--version"], std::time::Duration::from_secs(4));
    if let Some((true, stdout, stderr)) = first {
        if let Some(ver) =
            parse_version_from_output(&stdout).or_else(|| parse_version_from_output(&stderr))
        {
            return Some(ver);
        }
    }

    if timed_out {
        return None;
    }

    let (_, second) =
        run_version_command(executable_path, &["version"], std::time::Duration::from_secs(3));
    if let Some((true, stdout, stderr)) = second {
        if let Some(ver) =
            parse_version_from_output(&stdout).or_else(|| parse_version_from_output(&stderr))
        {
            return Some(ver);
        }
    }

    None
}

/// 静态探测兜底：读取 mcode current 文件
fn detect_mcode_version(executable_path: Option<&str>) -> Option<String> {
    // 1. 尝试从可执行文件所在目录及其父级查找 current
    if let Some(path_str) = executable_path {
        let exe_path = PathBuf::from(path_str);
        if let Some(parent) = exe_path.parent() {
            let current_path = parent.join("current");
            if let Ok(content) = fs::read_to_string(&current_path) {
                let trimmed = content.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
    }

    // 2. 尝试从用户主目录 ~/.minimax-code/current 读取
    if let Some(home) = dirs::home_dir() {
        let current_path = home.join(".minimax-code").join("current");
        if let Ok(content) = fs::read_to_string(&current_path) {
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }

    None
}

/// 静态探测兜底：读取 opencode node_modules/opencode-ai/package.json
fn detect_opencode_version(executable_path: Option<&str>) -> Option<String> {
    let mut candidate_package_jsons: Vec<PathBuf> = Vec::new();

    if let Some(path_str) = executable_path {
        let exe_path = PathBuf::from(path_str);
        if let Some(parent) = exe_path.parent() {
            // Windows 下全局 npm 模块通常位于 bin 所在目录的同级 node_modules
            candidate_package_jsons.push(parent.join("node_modules").join("opencode-ai").join("package.json"));
            // Linux/macOS 下 bin 同级的 ../lib/node_modules
            if let Some(grandparent) = parent.parent() {
                candidate_package_jsons.push(grandparent.join("lib").join("node_modules").join("opencode-ai").join("package.json"));
            }
        }
        // 如果是符号链接，尝试解析真实路径定位 package.json
        if let Ok(real_path) = fs::canonicalize(&exe_path) {
            if let Some(parent) = real_path.parent() {
                candidate_package_jsons.push(parent.join("package.json"));
                if let Some(grandparent) = parent.parent() {
                    candidate_package_jsons.push(grandparent.join("package.json"));
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    if let Some(appdata) = dirs::data_dir() {
        candidate_package_jsons.push(appdata.join("npm").join("node_modules").join("opencode-ai").join("package.json"));
    }

    if let Some(home) = dirs::home_dir() {
        candidate_package_jsons.push(home.join(".npm-global").join("lib").join("node_modules").join("opencode-ai").join("package.json"));
    }

    for path in candidate_package_jsons {
        if path.is_file() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                    if let Some(v) = val.get("version").and_then(|v| v.as_str()) {
                        return Some(v.to_string());
                    }
                }
            }
        }
    }

    None
}

/// 静态探测兜底：读取 agy 运行日志、version 文件、scoop manifest 或 package.json
fn detect_agy_version(executable_path: Option<&str>) -> Option<String> {
    let mut candidate_package_jsons: Vec<PathBuf> = Vec::new();
    let mut candidate_manifest_jsons: Vec<PathBuf> = Vec::new();

    if let Some(path_str) = executable_path {
        let exe_path = PathBuf::from(path_str);

        // Windows 下若为 scoop shim（例如 agy.exe 配套 agy.shim），解析 shim 获取真实二进制路径
        let shim_path = exe_path.with_extension("shim");
        if shim_path.is_file() {
            if let Ok(content) = fs::read_to_string(&shim_path) {
                for line in content.lines() {
                    let trimmed = line.trim();
                    if trimmed.starts_with("path =") || trimmed.starts_with("path=") {
                        let raw = trimmed.split('=').nth(1).unwrap_or("").trim().trim_matches('"');
                        let target = PathBuf::from(raw);
                        if let Some(p) = target.parent() {
                            candidate_manifest_jsons.push(p.join("scoop-manifest.json"));
                            candidate_manifest_jsons.push(p.join("scoop-install.json"));
                            candidate_manifest_jsons.push(p.join("manifest.json"));
                            if let Some(gp) = p.parent() {
                                candidate_manifest_jsons.push(gp.join("current").join("scoop-manifest.json"));
                                candidate_manifest_jsons.push(gp.join("current").join("scoop-install.json"));
                            }
                        }
                    }
                }
            }
        }

        if let Some(parent) = exe_path.parent() {
            candidate_manifest_jsons.push(parent.join("scoop-manifest.json"));
            candidate_manifest_jsons.push(parent.join("scoop-install.json"));
            candidate_manifest_jsons.push(parent.join("manifest.json"));

            // npm 全局安装场景：Windows 下 bin 同级的 node_modules/@google/antigravity-cli/package.json
            candidate_package_jsons.push(parent.join("node_modules").join("@google").join("antigravity-cli").join("package.json"));
            candidate_package_jsons.push(parent.join("node_modules").join("antigravity-cli").join("package.json"));
            // Linux/macOS 下 ../lib/node_modules/@google/antigravity-cli/package.json
            if let Some(grandparent) = parent.parent() {
                candidate_manifest_jsons.push(grandparent.join("current").join("scoop-manifest.json"));
                candidate_manifest_jsons.push(grandparent.join("current").join("scoop-install.json"));
                candidate_package_jsons.push(grandparent.join("lib").join("node_modules").join("@google").join("antigravity-cli").join("package.json"));
                candidate_package_jsons.push(grandparent.join("lib").join("node_modules").join("antigravity-cli").join("package.json"));
            }
        }
        if let Ok(real_path) = fs::canonicalize(&exe_path) {
            if let Some(parent) = real_path.parent() {
                candidate_manifest_jsons.push(parent.join("scoop-manifest.json"));
                candidate_manifest_jsons.push(parent.join("scoop-install.json"));
                candidate_package_jsons.push(parent.join("package.json"));
                if let Some(grandparent) = parent.parent() {
                    candidate_manifest_jsons.push(grandparent.join("current").join("scoop-manifest.json"));
                    candidate_manifest_jsons.push(grandparent.join("current").join("scoop-install.json"));
                    candidate_package_jsons.push(grandparent.join("package.json"));
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    if let Some(appdata) = dirs::data_dir() {
        candidate_package_jsons.push(appdata.join("npm").join("node_modules").join("@google").join("antigravity-cli").join("package.json"));
        candidate_package_jsons.push(appdata.join("npm").join("node_modules").join("antigravity-cli").join("package.json"));
    }

    if let Some(home) = dirs::home_dir() {
        candidate_manifest_jsons.push(home.join("scoop").join("apps").join("antigravity-cli").join("current").join("scoop-manifest.json"));
        candidate_manifest_jsons.push(home.join("scoop").join("apps").join("antigravity-cli").join("current").join("scoop-install.json"));
        candidate_manifest_jsons.push(home.join(".scoop").join("apps").join("antigravity-cli").join("current").join("scoop-manifest.json"));
        candidate_package_jsons.push(home.join(".npm-global").join("lib").join("node_modules").join("@google").join("antigravity-cli").join("package.json"));
        candidate_package_jsons.push(home.join(".gemini").join("antigravity-cli").join("package.json"));
        candidate_package_jsons.push(home.join(".antigravity").join("package.json"));
    }

    // 1. 优先尝试从 ~/.gemini/antigravity-cli/log 查找最新日志中的 "Language server version: x.y.z"。
    // 原因：agy 具备静默自热升级能力，自身升级后 Scoop 的 manifest.json 仍会滞后停留在旧版本，
    // 因此最新真实运行日志中的版本最准确。
    if let Some(home) = dirs::home_dir() {
        let log_dir = home.join(".gemini").join("antigravity-cli").join("log");
        if let Ok(entries) = fs::read_dir(&log_dir) {
            let mut log_files: Vec<PathBuf> = entries
                .filter_map(|e| e.ok())
                .map(|e| e.path())
                .filter(|p| p.extension().map(|ext| ext == "log").unwrap_or(false))
                .collect();
            // 文件名格式为 cli-YYYYMMDD_HHMMSS.log，按文件名倒序排序即为最新日志
            log_files.sort_by(|a, b| b.file_name().cmp(&a.file_name()));

            for log_file in log_files.iter().take(5) {
                if let Ok(content) = fs::read_to_string(log_file) {
                    for line in content.lines().take(60) {
                        if let Some(idx) = line.find("Language server version:") {
                            let part = &line[idx + "Language server version:".len()..];
                            let ver = part.trim();
                            if !ver.is_empty() {
                                return Some(ver.to_string());
                            }
                        }
                    }
                }
            }
        }

        // 2. 尝试从 ~/.gemini/antigravity-cli/version 读取
        let ver_file = home.join(".gemini").join("antigravity-cli").join("version");
        if let Ok(content) = fs::read_to_string(&ver_file) {
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }

    // 3. 从 scoop manifest / install json 读取 version（无运行日志时的初次安装回退）
    for path in candidate_manifest_jsons {
        if path.is_file() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                    if let Some(v) = val.get("version").and_then(|v| v.as_str()) {
                        let trimmed = v.trim();
                        if !trimmed.is_empty() {
                            return Some(trimmed.to_string());
                        }
                    }
                }
            }
        }
    }

    // 4. 从 npm package.json 读取 version
    for path in candidate_package_jsons {
        if path.is_file() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                    if let Some(v) = val.get("version").and_then(|v| v.as_str()) {
                        return Some(v.to_string());
                    }
                }
            }
        }
    }

    None
}

/// 静态探测兜底：读取 `~/.zcode/cli/version.json` 或 npm package.json
fn detect_zcode_version(executable_path: Option<&str>) -> Option<String> {
    // 1. 优先读取运行时自报的已安装版本
    if let Some(home) = dirs::home_dir() {
        let version_file = home.join(".zcode").join("cli").join("version.json");
        if let Ok(content) = fs::read_to_string(&version_file) {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(v) = val.get("checkedVersion").and_then(|v| v.as_str()) {
                    let trimmed = v.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                }
            }
        }
    }

    // 2. 回退：读取 npm 全局安装的 zcode-app-cli/package.json
    let mut candidate_package_jsons: Vec<PathBuf> = Vec::new();

    if let Some(path_str) = executable_path {
        let exe_path = PathBuf::from(path_str);
        if let Some(parent) = exe_path.parent() {
            // Windows 下全局 npm 模块通常位于 bin 所在目录的同级 node_modules
            candidate_package_jsons.push(parent.join("node_modules").join("zcode-app-cli").join("package.json"));
            // Linux/macOS 下 bin 同级的 ../lib/node_modules
            if let Some(grandparent) = parent.parent() {
                candidate_package_jsons.push(grandparent.join("lib").join("node_modules").join("zcode-app-cli").join("package.json"));
            }
        }
        if let Ok(real_path) = fs::canonicalize(&exe_path) {
            if let Some(parent) = real_path.parent() {
                candidate_package_jsons.push(parent.join("package.json"));
                if let Some(grandparent) = parent.parent() {
                    candidate_package_jsons.push(grandparent.join("package.json"));
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    if let Some(appdata) = dirs::data_dir() {
        candidate_package_jsons.push(appdata.join("npm").join("node_modules").join("zcode-app-cli").join("package.json"));
    }

    if let Some(home) = dirs::home_dir() {
        candidate_package_jsons.push(home.join(".npm-global").join("lib").join("node_modules").join("zcode-app-cli").join("package.json"));
    }

    for path in candidate_package_jsons {
        if path.is_file() {
            if let Ok(content) = fs::read_to_string(&path) {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&content) {
                    if let Some(v) = val.get("version").and_then(|v| v.as_str()) {
                        return Some(v.to_string());
                    }
                }
            }
        }
    }

    None
}

/// 联网查询 Agent 最新发布版本（查询 npmjs 官方 registry 或官方更新清单）
pub fn fetch_agent_latest_version(agent_name: &str) -> Result<String, String> {
    let lower = agent_name.to_lowercase();
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(3))
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| i18n::msgf("agent.http_client_failed", &[("detail", &e.to_string())]))?;

    if lower == "agy" || lower == "antigravity" {
        // 请求 Antigravity CLI 官方 auto-updater manifest
        let manifest_file = if cfg!(target_os = "windows") {
            if cfg!(target_arch = "aarch64") {
                "windows_arm64.json"
            } else {
                "windows_amd64.json"
            }
        } else if cfg!(target_os = "macos") {
            if cfg!(target_arch = "aarch64") {
                "darwin_arm64.json"
            } else {
                "darwin_amd64.json"
            }
        } else if cfg!(target_arch = "aarch64") {
            "linux_arm64.json"
        } else {
            "linux_amd64.json"
        };

        let primary_url = format!(
            "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/{}",
            manifest_file
        );

        match client.get(&primary_url).header("User-Agent", "loom").send() {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(json) = resp.json::<serde_json::Value>() {
                    if let Some(ver) = json.get("version").and_then(|v| v.as_str()) {
                        return Ok(ver.to_string());
                    }
                }
                Err(i18n::msg("agent.version_parse_failed"))
            }
            Ok(resp) => Err(i18n::msgf(
                "agent.http_status",
                &[("status", &resp.status().to_string())],
            )),
            Err(e) => {
                // 回退尝试跨平台 linux_amd64.json
                let fallback_url = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json";
                if let Ok(resp2) = client.get(fallback_url).header("User-Agent", "loom").send() {
                    if resp2.status().is_success() {
                        if let Ok(json) = resp2.json::<serde_json::Value>() {
                            if let Some(ver) = json.get("version").and_then(|v| v.as_str()) {
                                return Ok(ver.to_string());
                            }
                        }
                    }
                }
                Err(e.to_string())
            }
        }
    } else {
        let (pkg_name, is_scoped) = match lower.as_str() {
            "opencode" => ("opencode-ai", false),
            "mcode" => ("@minimax-ai/code", true),
            "zcode" => ("zcode-app-cli", false),
            other => return Err(i18n::msgf("agent.unsupported", &[("name", other)])),
        };

        let url = if is_scoped {
            format!("https://registry.npmjs.org/{}/latest", pkg_name.replace('/', "%2F"))
        } else {
            format!("https://registry.npmjs.org/{}/latest", pkg_name)
        };

        match client.get(&url).header("User-Agent", "loom").send() {
            Ok(resp) => {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<serde_json::Value>() {
                        if let Some(ver) = json.get("version").and_then(|v| v.as_str()) {
                            return Ok(ver.to_string());
                        }
                    }
                    Err(i18n::msg("agent.version_parse_failed_response"))
                } else {
                    Err(i18n::msgf(
                        "agent.http_status",
                        &[("status", &resp.status().to_string())],
                    ))
                }
            }
            Err(e) => Err(e.to_string()),
        }
    }
}

pub fn discover_agents() -> DiscoveryOverview {
    let mut agents = Vec::new();

    // npm check
    let npm_path = check_executable("npm");
    let npm_installed = npm_path.is_some();

    // 解析内置白名单 Agent 可执行文件路径
    let mcode_path = check_executable("mcode");
    let zcode_path = check_executable("zcode");
    let agy_path = check_executable("agy")
        .or_else(|| {
            #[cfg(target_os = "windows")]
            if let Some(local_appdata) = dirs::data_local_dir() {
                let winget_agy = local_appdata
                    .join("Microsoft")
                    .join("WinGet")
                    .join("Links")
                    .join("agy.exe");
                if winget_agy.is_file() {
                    return Some(winget_agy.to_string_lossy().to_string());
                }
            }

            if let Some(home) = dirs::home_dir() {
                let candidates = [
                    home.join(".gemini").join("antigravity-cli").join("bin").join("agy.cmd"),
                    home.join(".gemini").join("antigravity-cli").join("bin").join("agy.exe"),
                    home.join(".gemini").join("antigravity-cli").join("bin").join("agy"),
                    home.join("scoop").join("shims").join("agy.exe"),
                    home.join(".scoop").join("shims").join("agy.exe"),
                    home.join(".antigravity").join("bin").join("agy.cmd"),
                    home.join(".antigravity").join("bin").join("agy.exe"),
                    home.join(".antigravity").join("bin").join("agy"),
                ];
                for cand in candidates {
                    if cand.is_file() {
                        return Some(cand.to_string_lossy().to_string());
                    }
                }
            }
            None
        })
        .map(|p| resolve_scoop_shim(&p));
    let opencode_path = check_executable("opencode");

    // 对内置白名单 Agent 并发执行 `--version`（失败回退 `version` 与静态文件探测），避免串行阻塞耗时。
    let (mcode_version, zcode_version, agy_version, opencode_version) = std::thread::scope(|s| {
        let mcode_h = s.spawn(|| {
            mcode_path.as_deref().and_then(|p| detect_single_agent_version("mcode", Some(p)))
        });
        let zcode_h = s.spawn(|| {
            zcode_path.as_deref().and_then(|p| detect_single_agent_version("zcode", Some(p)))
        });
        let agy_h = s.spawn(|| {
            agy_path.as_deref().and_then(|p| detect_single_agent_version("agy", Some(p)))
        });
        let opencode_h = s.spawn(|| {
            opencode_path.as_deref().and_then(|p| detect_single_agent_version("opencode", Some(p)))
        });
        (
            mcode_h.join().ok().flatten(),
            zcode_h.join().ok().flatten(),
            agy_h.join().ok().flatten(),
            opencode_h.join().ok().flatten(),
        )
    });

    // 1. Mcode
    let mcode_plan = detect_agent_update_plan("mcode", mcode_path.as_deref(), npm_installed);
    agents.push(AgentDiscoveryStatus {
        name: "mcode".to_string(),
        installed: mcode_path.is_some(),
        version: mcode_version,
        executable_path: mcode_path,
        config_path: mcode_config_path().ok().map(|p| p.to_string_lossy().to_string()),
        extra_config_paths: Vec::new(),
        install_command: "irm https://filecdn.minimax.chat/public/install.ps1 | iex".to_string(),
        download_url: "https://www.minimaxi.com/".to_string(),
        install_source: mcode_plan.install_source,
        update_command: mcode_plan.display_command,
    });

    // 2. ZCode CLI (zcode-app-cli)
    let zcode_plan = detect_agent_update_plan("zcode", zcode_path.as_deref(), npm_installed);
    agents.push(AgentDiscoveryStatus {
        name: "zcode".to_string(),
        installed: zcode_path.is_some(),
        version: zcode_version,
        executable_path: zcode_path,
        config_path: zcode_config_path().ok().map(|p| p.to_string_lossy().to_string()),
        extra_config_paths: Vec::new(),
        install_command: "npm install -g zcode-app-cli@latest".to_string(),
        download_url: "https://www.npmjs.com/package/zcode-app-cli".to_string(),
        install_source: zcode_plan.install_source,
        update_command: zcode_plan.display_command,
    });

    // 3. Antigravity CLI (agy)
    let agy_plan = detect_agent_update_plan("agy", agy_path.as_deref(), npm_installed);
    agents.push(AgentDiscoveryStatus {
        name: "agy".to_string(),
        installed: agy_path.is_some(),
        version: agy_version,
        executable_path: agy_path,
        config_path: agy_config_path().ok().map(|p| p.to_string_lossy().to_string()),
        extra_config_paths: agy_gemini_config_path()
            .ok()
            .map(|p| vec![AgentConfigFile {
                label: i18n::msg("agent.extra_config_label"),
                path: p.to_string_lossy().to_string(),
            }])
            .unwrap_or_default(),
        install_command: if cfg!(target_os = "windows") {
            "irm https://antigravity.google/cli/install.ps1 | iex".to_string()
        } else {
            "curl -fsSL https://antigravity.google/cli/install.sh | bash".to_string()
        },
        download_url: "https://antigravity.google/product/antigravity-cli".to_string(),
        install_source: agy_plan.install_source,
        update_command: agy_plan.display_command,
    });

    // 4. OpenCode
    let opencode_plan = detect_agent_update_plan("opencode", opencode_path.as_deref(), npm_installed);
    agents.push(AgentDiscoveryStatus {
        name: "opencode".to_string(),
        installed: opencode_path.is_some(),
        version: opencode_version,
        executable_path: opencode_path,
        config_path: opencode_config_path().ok().map(|p| p.to_string_lossy().to_string()),
        extra_config_paths: Vec::new(),
        install_command: "npm install -g opencode-ai".to_string(),
        download_url: "https://opencode.ai/docs/zh-cn".to_string(),
        install_source: opencode_plan.install_source,
        update_command: opencode_plan.display_command,
    });

    let node_install_command = "winget install OpenJS.NodeJS".to_string();

    DiscoveryOverview {
        agents,
        npm_installed,
        npm_path,
        node_install_command,
        node_download_url: "https://nodejs.org/".to_string(),
    }
}

/// 探测单个内置白名单 Agent 的本地真实版本（优先命令行 `--version`/`version`，失败回退静态文件）。
fn detect_single_agent_version(agent_name: &str, executable_path: Option<&str>) -> Option<String> {
    let exe = executable_path?;
    match agent_name.to_ascii_lowercase().as_str() {
        "mcode" => detect_cli_version_by_command(exe).or_else(|| detect_mcode_version(Some(exe))),
        "zcode" => detect_cli_version_by_command(exe).or_else(|| detect_zcode_version(Some(exe))),
        "agy" => detect_cli_version_by_command(exe).or_else(|| detect_agy_version(Some(exe))),
        "opencode" => {
            detect_cli_version_by_command(exe).or_else(|| detect_opencode_version(Some(exe)))
        }
        _ => None,
    }
}

/// 比较两个语义化版本号（支持 `v` 前缀、忽略 `+build` 元数据、支持 prerelease 标识符）。
pub fn compare_semver(v1: &str, v2: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;

    fn split_ver(raw: &str) -> (Vec<u64>, Vec<&str>) {
        let trimmed = raw.trim();
        let no_prefix = trimmed
            .strip_prefix('v')
            .or_else(|| trimmed.strip_prefix('V'))
            .unwrap_or(trimmed);
        let no_build = no_prefix.split('+').next().unwrap_or(no_prefix);
        let (core_str, pre_str) = match no_build.find('-') {
            Some(idx) => (&no_build[..idx], Some(&no_build[idx + 1..])),
            None => (no_build, None),
        };
        let core: Vec<u64> = core_str
            .split('.')
            .map(|part| part.parse::<u64>().unwrap_or(0))
            .collect();
        let pre: Vec<&str> = pre_str
            .map(|s| s.split('.').filter(|p| !p.is_empty()).collect())
            .unwrap_or_default();
        (core, pre)
    }

    let (core_a, pre_a) = split_ver(v1);
    let (core_b, pre_b) = split_ver(v2);

    let max_core = core_a.len().max(core_b.len());
    for i in 0..max_core {
        let a = core_a.get(i).copied().unwrap_or(0);
        let b = core_b.get(i).copied().unwrap_or(0);
        match a.cmp(&b) {
            Ordering::Equal => continue,
            other => return other,
        }
    }

    match (pre_a.is_empty(), pre_b.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => {
            let max_pre = pre_a.len().max(pre_b.len());
            for i in 0..max_pre {
                match (pre_a.get(i), pre_b.get(i)) {
                    (None, Some(_)) => return Ordering::Less,
                    (Some(_), None) => return Ordering::Greater,
                    (Some(a), Some(b)) => {
                        let a_num = a.parse::<u64>().ok();
                        let b_num = b.parse::<u64>().ok();
                        match (a_num, b_num) {
                            (Some(na), Some(nb)) => {
                                if na != nb {
                                    return na.cmp(&nb);
                                }
                            }
                            (Some(_), None) => return Ordering::Less,
                            (None, Some(_)) => return Ordering::Greater,
                            (None, None) => {
                                if a != b {
                                    return a.cmp(b);
                                }
                            }
                        }
                    }
                    (None, None) => break,
                }
            }
            Ordering::Equal
        }
    }
}

/// 归集可执行路径与其解析后的真实路径，用于静态判断安装来源。
fn normalized_install_hints(executable_path: Option<&str>) -> Vec<String> {
    let mut hints = Vec::new();
    let Some(raw) = executable_path else {
        return hints;
    };
    let lower_raw = raw.replace('\\', "/").to_ascii_lowercase();
    hints.push(lower_raw);

    let resolved_shim = resolve_scoop_shim(raw);
    if resolved_shim != raw {
        hints.push(resolved_shim.replace('\\', "/").to_ascii_lowercase());
    }

    let p = Path::new(raw);
    if let Ok(canon) = fs::canonicalize(p) {
        hints.push(canon.to_string_lossy().replace('\\', "/").to_ascii_lowercase());
    }
    hints
}

fn has_adjacent_npm_package(executable_path: Option<&str>, package_rel: &[&str]) -> bool {
    let Some(raw) = executable_path else {
        return false;
    };
    let exe_path = Path::new(raw);
    let Some(parent) = exe_path.parent() else {
        return false;
    };
    let mut rel_win = parent.join("node_modules");
    for seg in package_rel {
        rel_win = rel_win.join(seg);
    }
    if rel_win.join("package.json").is_file() {
        return true;
    }
    if let Some(grandparent) = parent.parent() {
        let mut rel_unix = grandparent.join("lib").join("node_modules");
        for seg in package_rel {
            rel_unix = rel_unix.join(seg);
        }
        if rel_unix.join("package.json").is_file() {
            return true;
        }
    }
    false
}

/// 判定是否为 Loom 内置允许检查与更新的固定白名单 Agent。
pub fn is_supported_builtin_agent(agent_name: &str) -> bool {
    matches!(
        agent_name.trim().to_ascii_lowercase().as_str(),
        "mcode" | "zcode" | "agy" | "opencode"
    )
}

/// 根据内置白名单 Agent 名称及本地可执行文件路径，智能识别安装来源与推荐更新命令。
pub fn detect_agent_update_plan(
    agent_name: &str,
    executable_path: Option<&str>,
    _npm_installed: bool,
) -> AgentUpdatePlan {
    let lower = agent_name.trim().to_ascii_lowercase();
    let hints = normalized_install_hints(executable_path);
    let is_scoop = hints.iter().any(|h| h.contains("/scoop/") || h.contains("/.scoop/"));
    let is_npm_dir = hints.iter().any(|h| {
        h.contains("/node_modules/") || h.contains("/appdata/roaming/npm/") || h.contains("/.npm-global/")
    });

    match lower.as_str() {
        "mcode" => {
            if is_scoop {
                AgentUpdatePlan {
                    install_source: "scoop".to_string(),
                    display_command: "scoop update mcode".to_string(),
                    requires_npm: false,
                    auto_update_supported: true,
                }
            } else if has_adjacent_npm_package(executable_path, &["@minimax-ai", "code"])
                || (is_npm_dir && !hints.iter().any(|h| h.contains("/.minimax-code/")))
            {
                AgentUpdatePlan {
                    install_source: "npm".to_string(),
                    display_command: "npm install -g @minimax-ai/code@latest".to_string(),
                    requires_npm: true,
                    auto_update_supported: true,
                }
            } else {
                let cmd = if cfg!(target_os = "windows") {
                    "irm https://filecdn.minimax.chat/public/install.ps1 | iex"
                } else {
                    "curl -fsSL https://filecdn.minimax.chat/public/install.sh | bash"
                };
                AgentUpdatePlan {
                    install_source: "official".to_string(),
                    display_command: cmd.to_string(),
                    requires_npm: false,
                    auto_update_supported: true,
                }
            }
        }
        "zcode" => {
            if is_scoop {
                AgentUpdatePlan {
                    install_source: "scoop".to_string(),
                    display_command: "scoop update zcode".to_string(),
                    requires_npm: false,
                    auto_update_supported: true,
                }
            } else {
                AgentUpdatePlan {
                    install_source: "npm".to_string(),
                    display_command: "npm install -g zcode-app-cli@latest".to_string(),
                    requires_npm: true,
                    auto_update_supported: true,
                }
            }
        }
        "agy" => {
            if has_adjacent_npm_package(executable_path, &["@google", "antigravity-cli"])
                || has_adjacent_npm_package(executable_path, &["antigravity-cli"])
                || hints.iter().any(|h| {
                    h.contains("/node_modules/@google/antigravity-cli/")
                        || h.contains("/node_modules/antigravity-cli/")
                })
            {
                AgentUpdatePlan {
                    install_source: "npm".to_string(),
                    display_command: "npm install -g @google/antigravity-cli@latest".to_string(),
                    requires_npm: true,
                    auto_update_supported: true,
                }
            } else {
                // agy 具备自热更新能力（Scoop manifest 常滞后），优先使用官方自更新指令。
                AgentUpdatePlan {
                    install_source: "official".to_string(),
                    display_command: "agy update".to_string(),
                    requires_npm: false,
                    auto_update_supported: true,
                }
            }
        }
        "opencode" => {
            if is_scoop {
                AgentUpdatePlan {
                    install_source: "scoop".to_string(),
                    display_command: "scoop update opencode".to_string(),
                    requires_npm: false,
                    auto_update_supported: true,
                }
            } else {
                AgentUpdatePlan {
                    install_source: "npm".to_string(),
                    display_command: "npm install -g opencode-ai@latest".to_string(),
                    requires_npm: true,
                    auto_update_supported: true,
                }
            }
        }
        _ => AgentUpdatePlan {
            install_source: "unknown".to_string(),
            display_command: String::new(),
            requires_npm: false,
            auto_update_supported: false,
        },
    }
}

/// 并发智能检测全部内置白名单 Agent 的安装状态、本地版本与远端最新版本。
/// 仅对已安装的 Agent 发起远端查询；单 Agent 网络失败时记录 error，不影响其它项。
pub fn check_all_agent_updates() -> AgentUpdateCheckReport {
    let overview = discover_agents();
    let npm_installed = overview.npm_installed;

    let items: Vec<AgentUpdateCheckItem> = std::thread::scope(|s| {
        let handles: Vec<_> = overview
            .agents
            .into_iter()
            .map(|agent| {
                s.spawn(move || {
                    let plan = detect_agent_update_plan(
                        &agent.name,
                        agent.executable_path.as_deref(),
                        npm_installed,
                    );
                    if !agent.installed {
                        return AgentUpdateCheckItem {
                            name: agent.name,
                            installed: false,
                            current_version: None,
                            latest_version: None,
                            has_update: false,
                            executable_path: None,
                            install_source: plan.install_source,
                            update_command: plan.display_command,
                            requires_npm: plan.requires_npm,
                            error: None,
                        };
                    }

                    let (latest_version, error) = match fetch_agent_latest_version(&agent.name) {
                        Ok(ver) => (Some(ver), None),
                        Err(err) => (None, Some(err)),
                    };

                    let has_update = match (agent.version.as_deref(), latest_version.as_deref()) {
                        (Some(cur), Some(latest)) => {
                            compare_semver(cur, latest) == std::cmp::Ordering::Less
                        }
                        _ => false,
                    };

                    AgentUpdateCheckItem {
                        name: agent.name,
                        installed: true,
                        current_version: agent.version,
                        latest_version,
                        has_update,
                        executable_path: agent.executable_path,
                        install_source: plan.install_source,
                        update_command: plan.display_command,
                        requires_npm: plan.requires_npm,
                        error,
                    }
                })
            })
            .collect();

        handles.into_iter().filter_map(|h| h.join().ok()).collect()
    });

    let checked_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);

    AgentUpdateCheckReport {
        agents: items,
        npm_installed,
        checked_at,
    }
}

fn reject_anthropic_protocol(protocol: &str) -> Result<(), String> {
    if protocol.trim().eq_ignore_ascii_case("anthropic") {
        return Err(i18n::msg("agent.anthropic_unsupported"));
    }
    Ok(())
}

pub fn resolve_models_request(base_url: &str, api_key: &str, protocol: Option<&str>) -> (String, bool) {
    let trimmed_base = base_url.trim().trim_end_matches('/');
    let proto = protocol.unwrap_or("openai").trim().to_ascii_lowercase();
    let is_gemini = proto == "gemini";

    let mut url = if trimmed_base.ends_with("/models") {
        trimmed_base.to_string()
    } else if trimmed_base.ends_with("/v1beta")
        || trimmed_base.ends_with("/v1alpha")
        || trimmed_base.ends_with("/v1")
        || trimmed_base.ends_with("/v2")
    {
        format!("{}/models", trimmed_base)
    } else if is_gemini {
        format!("{}/v1beta/models", trimmed_base)
    } else {
        format!("{}/v1/models", trimmed_base)
    };

    let key = api_key.trim();
    if is_gemini && !key.is_empty() && !url.contains("key=") {
        let separator = if url.contains('?') { '&' } else { '?' };
        url = format!("{}{}{}key={}", url, separator, "", key);
    }

    (url, is_gemini)
}

pub fn fetch_models_blocking(
    base_url: &str,
    api_key: &str,
    protocol: Option<&str>,
) -> Result<Vec<FetchedModel>, String> {
    if let Some(proto) = protocol {
        reject_anthropic_protocol(proto)?;
    }
    let (url, is_gemini) = resolve_models_request(base_url, api_key, protocol);

    let client = reqwest::blocking::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| i18n::msgf("agent.http_client_failed", &[("detail", &e.to_string())]))?;

    let mut req = client.get(&url);

    let key = api_key.trim();
    if !key.is_empty() && !is_gemini {
        req = req.header("Authorization", format!("Bearer {}", key));
    }

    let resp = req
        .send()
        .map_err(|e| i18n::msgf("agent.request_failed", &[("detail", &e.to_string())]))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().unwrap_or_default();
        return Err(i18n::msgf(
            "agent.server_error",
            &[
                ("status", &status.to_string()),
                ("body", &body),
            ],
        ));
    }

    let json_val: serde_json::Value = resp
        .json()
        .map_err(|e| i18n::msgf("agent.parse_json_failed", &[("detail", &e.to_string())]))?;

    let mut result = Vec::new();

    // Check if models are in `data` (OpenAI style) or `models` (Gemini style)
    let models_array = json_val
        .get("data")
        .and_then(|v| v.as_array())
        .or_else(|| json_val.get("models").and_then(|v| v.as_array()))
        .or_else(|| json_val.as_array());

    let arr = match models_array {
        Some(a) => a,
        None => {
            return Err(i18n::msgf(
                "agent.unknown_models_payload",
                &[("detail", &format!("{:?}", json_val))],
            ))
        }
    };

    for item in arr {
        let raw_id = item.get("id").and_then(|v| v.as_str())
            .or_else(|| item.get("name").and_then(|v| v.as_str()));

        if let Some(id_str) = raw_id {
            // Strip 'models/' prefix if present (common in Gemini API response)
            let clean_id = id_str.strip_prefix("models/").unwrap_or(id_str).to_string();
            let display_name = item.get("displayName")
                .or_else(|| item.get("display_name"))
                .or_else(|| item.get("name"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let owned_by = item.get("owned_by")
                .or_else(|| item.get("ownedBy"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());

            result.push(FetchedModel {
                id: clean_id,
                name: display_name,
                owned_by,
            });
        }
    }

    Ok(result)
}

pub fn fetch_models(
    base_url: &str,
    api_key: &str,
    protocol: Option<&str>,
) -> Result<Vec<FetchedModel>, String> {
    fetch_models_blocking(base_url, api_key, protocol)
}

pub fn build_provider_config(
    provider_name: &str,
    protocol: &str,
    base_url: &str,
    api_key: &str,
    selected_models: &[String],
    supports_image: bool,
) -> serde_json::Value {
    let provider_key = if provider_name.is_empty() { "custom" } else { provider_name };

    let input_modalities = if supports_image {
        serde_json::json!(["text", "image"])
    } else {
        serde_json::json!(["text"])
    };

    let mut provider_models = serde_json::Map::new();
    for m in selected_models {
        let mut model_obj = serde_json::Map::new();
        model_obj.insert("name".to_string(), serde_json::Value::String(m.clone()));
        model_obj.insert(
            "modalities".to_string(),
            serde_json::json!({
                "input": input_modalities,
                "output": ["text"]
            }),
        );
        provider_models.insert(m.clone(), serde_json::Value::Object(model_obj));
    }

    let proto = protocol.trim().to_ascii_lowercase();
    let npm = match proto.as_str() {
        "gemini" => "@ai-sdk/google",
        "openai-responses" | "responses" => "@ai-sdk/openai",
        _ => "@ai-sdk/openai-compatible",
    };
    serde_json::json!({
        "name": provider_key,
        "npm": npm,
        "options": {
            "baseURL": base_url,
            "apiKey": api_key
        },
        "models": provider_models
    })
}

pub fn opencode_config_path() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "Could not find user home directory".to_string())?;
    Ok(home.join(".config").join("opencode").join("opencode.json"))
}

pub fn mcode_config_path() -> Result<PathBuf, String> {
    let minimax_dir = match std::env::var("MINIMAX_DATA_DIR") {
        Ok(dir) if !dir.trim().is_empty() => PathBuf::from(dir.trim()),
        _ => {
            let home = dirs::home_dir().ok_or_else(|| "Could not find user home directory".to_string())?;
            home.join(".minimax")
        }
    };
    Ok(minimax_dir.join("config.yaml"))
}

pub fn agy_config_path() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "Could not find user home directory".to_string())?;
    Ok(home.join(".gemini").join("antigravity-cli").join("settings.json"))
}

/// agy 自定义 Gemini API 模式的独立会话配置文件路径（配合 `--settings` 使用，避免污染全局 settings.json）。
pub fn agy_gemini_config_path() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "Could not find user home directory".to_string())?;
    Ok(home.join(".gemini").join("antigravity-cli").join("settings.gemini.json"))
}

pub fn zcode_config_path() -> Result<PathBuf, String> {
    if let Ok(custom_path) = std::env::var("ZCODE_PERSONAL_PROVIDER_CONFIG_FILE") {
        let trimmed = custom_path.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    let home = dirs::home_dir().ok_or_else(|| "Could not find user home directory".to_string())?;
    let base_dir = match std::env::var("ZCODE_DATA_BASE_DIR") {
        Ok(dir) if !dir.trim().is_empty() => PathBuf::from(dir.trim()),
        _ => home.join(".zcode"),
    };
    Ok(base_dir.join("v2").join("provider_config.json"))
}

pub fn get_agent_config_path(agent_name: &str) -> Result<PathBuf, String> {
    match agent_name.trim().to_ascii_lowercase().as_str() {
        "mcode" | "minimax" | "minimax code" => mcode_config_path(),
        "zcode" => zcode_config_path(),
        "agy" | "antigravity" | "antigravity cli" => agy_config_path(),
        "agy-gemini" | "agy_gemini" | "agy:gemini" | "settings.gemini.json" => agy_gemini_config_path(),
        "opencode" => opencode_config_path(),
        other => Err(i18n::msgf("agent.unsupported", &[("name", other)])),
    }
}

pub fn write_opencode_config(
    provider_name: &str,
    protocol: &str,
    base_url: &str,
    api_key: &str,
    selected_models: &[String],
    supports_image: bool,
) -> Result<String, String> {
    reject_anthropic_protocol(protocol)?;
    let config_file = opencode_config_path()?;
    if let Some(opencode_config_dir) = config_file.parent() {
        fs::create_dir_all(opencode_config_dir).map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }

    let mut existing_config: serde_json::Value = if config_file.exists() {
        let content = fs::read_to_string(&config_file).unwrap_or_else(|_| "{}".to_string());
        serde_json::from_str(&content).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };

    let provider_key = if provider_name.is_empty() { "custom" } else { provider_name };
    let provider_config = build_provider_config(provider_name, protocol, base_url, api_key, selected_models, supports_image);

    if existing_config.get("provider").is_none() {
        existing_config["provider"] = serde_json::json!({});
    }

    existing_config["provider"][provider_key] = provider_config;

    let formatted_json = serde_json::to_string_pretty(&existing_config)
        .map_err(|e| i18n::msgf("agent.serialize_failed", &[("file", "opencode.json"), ("detail", &e.to_string())]))?;

    // Atomic write to prevent file corruption
    let tmp_file = config_file.with_extension("json.tmp");
    fs::write(&tmp_file, &formatted_json).map_err(|e| i18n::msgf("agent.write_tmp_failed", &[("file", "opencode.json"), ("detail", &e.to_string())]))?;
    fs::rename(&tmp_file, &config_file).map_err(|e| i18n::msgf("agent.rename_failed", &[("file", "opencode.json"), ("detail", &e.to_string())]))?;

    Ok(config_file.to_string_lossy().to_string())
}

/// 清理 Base URL 中可能附带的用户备注、注释与多余字符。
/// 例如用户从文档、微信或表格复制时粘入的：
/// `https://code.ai80.vip (站点根路径)` -> `https://code.ai80.vip`
/// `https://code.ai80.vip（官方推荐）` -> `https://code.ai80.vip`
/// `https://code.ai80.vip # 站点根路径` -> `https://code.ai80.vip`
/// `https://code.ai80.vip // 备注` -> `https://code.ai80.vip`
/// `https://code.ai80.vip【推荐地址】` -> `https://code.ai80.vip`
pub fn clean_base_url_comment(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return String::new();
    }

    // 1. 去除包裹的引号与代码块反引号
    s = s.trim_matches(|c| c == '"' || c == '\'' || c == '`').trim().to_string();

    // 2. 去除 Markdown 列表前缀，如 "- https://...", "* https://...", "1. https://..."
    if let Some(stripped) = s.strip_prefix("- ").or_else(|| s.strip_prefix("* ")).or_else(|| s.strip_prefix("+ ")) {
        s = stripped.trim().to_string();
    } else if let Some(idx) = s.find(". http") {
        s = s[idx + 2..].trim().to_string();
    }

    // 3. 处理注释符号：
    // 3.1 处理 '#' 注释
    if let Some(idx) = s.find('#') {
        s = s[..idx].trim().to_string();
    }

    // 3.2 处理 '//' 注释（跳过协议开头的 http:// 或 https://）
    let scheme_offset = if s.starts_with("https://") {
        8
    } else if s.starts_with("http://") {
        7
    } else {
        0
    };
    if let Some(idx) = s[scheme_offset..].find("//") {
        s = s[..scheme_offset + idx].trim().to_string();
    }

    // 3.3 处理 /* ... */ 块注释
    if let Some(idx) = s.find("/*") {
        s = s[..idx].trim().to_string();
    }

    // 3.4 处理 SQL / 连字符风格注释 '--'（非 host 部分）
    if let Some(idx) = s[scheme_offset..].find(" --") {
        s = s[..scheme_offset + idx].trim().to_string();
    }

    // 3.5 处理分号注释 ';' 或 '；'
    if let Some(idx) = s.find([';', '；']) {
        s = s[..idx].trim().to_string();
    }

    // 4. 清理各种括号备注：
    // 英文括号 ()、中文全角括号（）、方括号 []、全角方括号【】、尖括号 <>、花括号 {}
    let bracket_chars = ['(', '（', '[', '【', '<', '{', '《', '“', '‘'];
    if let Some(idx) = s.find(bracket_chars) {
        s = s[..idx].trim().to_string();
    }

    // 5. 空白字符切分：URL 本身不包含裸空格或全角空格，若后面跟说明文字截取空格前内容
    if let Some(idx) = s.find(|c: char| c.is_whitespace() || c == '　') {
        s = s[..idx].trim().to_string();
    }

    // 6. 清除末尾可能残留的标点符号
    s = s.trim_end_matches(|c: char| {
        c == '/' || c == ',' || c == '，' || c == '。' || c == '-' || c == '_' || c == ':' || c == '：'
    }).trim().to_string();

    s
}

pub fn normalize_mcode_base_url(base_url: &str) -> String {
    let cleaned = clean_base_url_comment(base_url);
    let mut trimmed = cleaned.as_str();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.ends_with("/models") {
        trimmed = trimmed.strip_suffix("/models").unwrap().trim_end_matches('/');
    }
    if trimmed.ends_with("/v1")
        || trimmed.ends_with("/v1beta")
        || trimmed.ends_with("/v1alpha")
        || trimmed.ends_with("/v2")
    {
        trimmed.to_string()
    } else {
        format!("{}/v1", trimmed)
    }
}

pub fn build_mcode_provider_config(
    provider_name: &str,
    protocol: &str,
    base_url: &str,
    api_key: &str,
    selected_models: &[String],
    supports_image: bool,
) -> serde_yaml::Value {
    let provider_key = if provider_name.is_empty() { "custom" } else { provider_name };
    let api_type = match protocol.trim().to_ascii_lowercase().as_str() {
        "openai-responses" | "responses" => "openai-responses",
        _ => "openai-completions",
    };

    let mut models_map = serde_yaml::Mapping::new();
    for m in selected_models {
        let mut model_fields = serde_yaml::Mapping::new();
        model_fields.insert(
            serde_yaml::Value::String("name".to_string()),
            serde_yaml::Value::String(m.clone()),
        );
        model_fields.insert(
            serde_yaml::Value::String("attachment".to_string()),
            serde_yaml::Value::Bool(supports_image),
        );
        model_fields.insert(
            serde_yaml::Value::String("reasoning".to_string()),
            serde_yaml::Value::Bool(true),
        );
        model_fields.insert(
            serde_yaml::Value::String("temperature".to_string()),
            serde_yaml::Value::Bool(true),
        );
        model_fields.insert(
            serde_yaml::Value::String("tool_call".to_string()),
            serde_yaml::Value::Bool(true),
        );

        let mut limit_fields = serde_yaml::Mapping::new();
        limit_fields.insert(
            serde_yaml::Value::String("context".to_string()),
            serde_yaml::Value::Number(1000000.into()),
        );
        limit_fields.insert(
            serde_yaml::Value::String("output".to_string()),
            serde_yaml::Value::Number(64000.into()),
        );
        model_fields.insert(
            serde_yaml::Value::String("limit".to_string()),
            serde_yaml::Value::Mapping(limit_fields),
        );

        let mut input_modalities = vec![serde_yaml::Value::String("text".to_string())];
        if supports_image {
            input_modalities.push(serde_yaml::Value::String("image".to_string()));
        }
        let mut modalities_fields = serde_yaml::Mapping::new();
        modalities_fields.insert(
            serde_yaml::Value::String("input".to_string()),
            serde_yaml::Value::Sequence(input_modalities),
        );
        modalities_fields.insert(
            serde_yaml::Value::String("output".to_string()),
            serde_yaml::Value::Sequence(vec![
                serde_yaml::Value::String("text".to_string()),
            ]),
        );
        model_fields.insert(
            serde_yaml::Value::String("modalities".to_string()),
            serde_yaml::Value::Mapping(modalities_fields),
        );

        let mut model_thinking_fields = serde_yaml::Mapping::new();
        model_thinking_fields.insert(
            serde_yaml::Value::String("effortOptions".to_string()),
            serde_yaml::Value::Sequence(vec![
                serde_yaml::Value::String("minimal".to_string()),
                serde_yaml::Value::String("low".to_string()),
                serde_yaml::Value::String("medium".to_string()),
                serde_yaml::Value::String("high".to_string()),
                serde_yaml::Value::String("xhigh".to_string()),
                serde_yaml::Value::String("max".to_string()),
                serde_yaml::Value::String("ultra".to_string()),
            ]),
        );
        model_thinking_fields.insert(
            serde_yaml::Value::String("defaultEffort".to_string()),
            serde_yaml::Value::String("high".to_string()),
        );
        model_fields.insert(
            serde_yaml::Value::String("thinking".to_string()),
            serde_yaml::Value::Mapping(model_thinking_fields),
        );

        let mut thinking_fields = serde_yaml::Mapping::new();
        thinking_fields.insert(
            serde_yaml::Value::String("mode".to_string()),
            serde_yaml::Value::String("switchable".to_string()),
        );
        thinking_fields.insert(
            serde_yaml::Value::String("default_value".to_string()),
            serde_yaml::Value::String("true".to_string()),
        );
        model_fields.insert(
            serde_yaml::Value::String("thinking_config".to_string()),
            serde_yaml::Value::Mapping(thinking_fields),
        );

        models_map.insert(
            serde_yaml::Value::String(m.clone()),
            serde_yaml::Value::Mapping(model_fields),
        );
    }

    let normalized_base_url = normalize_mcode_base_url(base_url);

    let mut options_map = serde_yaml::Mapping::new();
    options_map.insert(
        serde_yaml::Value::String("apiKey".to_string()),
        serde_yaml::Value::String(api_key.to_string()),
    );
    options_map.insert(
        serde_yaml::Value::String("baseURL".to_string()),
        serde_yaml::Value::String(normalized_base_url),
    );
    options_map.insert(
        serde_yaml::Value::String("authMode".to_string()),
        serde_yaml::Value::String("api-key".to_string()),
    );

    let mut provider_entry = serde_yaml::Mapping::new();
    provider_entry.insert(
        serde_yaml::Value::String("name".to_string()),
        serde_yaml::Value::String(provider_key.to_string()),
    );
    provider_entry.insert(
        serde_yaml::Value::String("kind".to_string()),
        serde_yaml::Value::String("custom".to_string()),
    );
    provider_entry.insert(
        serde_yaml::Value::String("enabled".to_string()),
        serde_yaml::Value::Bool(true),
    );
    provider_entry.insert(
        serde_yaml::Value::String("api".to_string()),
        serde_yaml::Value::String(api_type.to_string()),
    );
    provider_entry.insert(
        serde_yaml::Value::String("options".to_string()),
        serde_yaml::Value::Mapping(options_map),
    );
    provider_entry.insert(
        serde_yaml::Value::String("models".to_string()),
        serde_yaml::Value::Mapping(models_map),
    );

    serde_yaml::Value::Mapping(provider_entry)
}

pub fn write_mcode_config_to_path(
    config_file: &std::path::Path,
    provider_name: &str,
    protocol: &str,
    base_url: &str,
    api_key: &str,
    selected_models: &[String],
    supports_image: bool,
) -> Result<String, String> {
    reject_anthropic_protocol(protocol)?;
    if let Some(parent) = config_file.parent() {
        fs::create_dir_all(parent).map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }

    let mut existing_val: serde_yaml::Value = if config_file.exists() {
        let content = fs::read_to_string(config_file).unwrap_or_else(|_| "".to_string());
        if content.trim().is_empty() {
            serde_yaml::Value::Mapping(serde_yaml::Mapping::new())
        } else {
            serde_yaml::from_str(&content).unwrap_or_else(|_| serde_yaml::Value::Mapping(serde_yaml::Mapping::new()))
        }
    } else {
        serde_yaml::Value::Mapping(serde_yaml::Mapping::new())
    };

    if !existing_val.is_mapping() {
        existing_val = serde_yaml::Value::Mapping(serde_yaml::Mapping::new());
    }

    let root_map = existing_val.as_mapping_mut().unwrap();
    let custom_provider_key = serde_yaml::Value::String("custom_provider".to_string());

    // 考虑不存在 custom_provider 或者 custom_provider 不是 mapping 的情况
    if !root_map.contains_key(&custom_provider_key) || !root_map.get(&custom_provider_key).is_some_and(|v| v.is_mapping()) {
        root_map.insert(custom_provider_key.clone(), serde_yaml::Value::Mapping(serde_yaml::Mapping::new()));
    }

    let custom_providers = root_map.get_mut(&custom_provider_key).unwrap().as_mapping_mut().unwrap();

    let provider_key = if provider_name.is_empty() { "custom" } else { provider_name };
    let provider_config = build_mcode_provider_config(provider_name, protocol, base_url, api_key, selected_models, supports_image);

    custom_providers.insert(serde_yaml::Value::String(provider_key.to_string()), provider_config);

    let formatted_yaml = serde_yaml::to_string(&existing_val)
        .map_err(|e| i18n::msgf("agent.serialize_failed", &[("file", "config.yaml"), ("detail", &e.to_string())]))?;

    let tmp_file = config_file.with_extension("yaml.tmp");
    fs::write(&tmp_file, &formatted_yaml).map_err(|e| i18n::msgf("agent.write_tmp_failed", &[("file", "config.yaml"), ("detail", &e.to_string())]))?;
    fs::rename(&tmp_file, config_file).map_err(|e| i18n::msgf("agent.rename_failed", &[("file", "config.yaml"), ("detail", &e.to_string())]))?;

    Ok(config_file.to_string_lossy().to_string())
}

pub fn write_mcode_config(
    provider_name: &str,
    protocol: &str,
    base_url: &str,
    api_key: &str,
    selected_models: &[String],
    supports_image: bool,
) -> Result<String, String> {
    let config_file = mcode_config_path()?;
    write_mcode_config_to_path(&config_file, provider_name, protocol, base_url, api_key, selected_models, supports_image)
}

/// 格式化 agy 的 Google Gemini API Base URL。
/// 根据 https://docs.ai80.vip/antigravity/faq 规范：
/// GOOGLE_GEMINI_BASE_URL 必须为站点根路径，绝对不能带 /v1、/v1beta、/gemini 或 /antigravity，
/// 且自动清理用户输入中夹带的括号说明、注释等备注内容，因为 agy 会自动拼接 /v1beta。
pub fn normalize_agy_base_url(base_url: &str) -> String {
    let cleaned = clean_base_url_comment(base_url);
    let mut trimmed = cleaned.as_str();
    if trimmed.is_empty() {
        return String::new();
    }
    loop {
        let before = trimmed;
        if trimmed.ends_with("/models") {
            trimmed = trimmed.strip_suffix("/models").unwrap().trim_end_matches('/');
        }
        if trimmed.ends_with("/v1beta") {
            trimmed = trimmed.strip_suffix("/v1beta").unwrap().trim_end_matches('/');
        }
        if trimmed.ends_with("/v1alpha") {
            trimmed = trimmed.strip_suffix("/v1alpha").unwrap().trim_end_matches('/');
        }
        if trimmed.ends_with("/v1") {
            trimmed = trimmed.strip_suffix("/v1").unwrap().trim_end_matches('/');
        }
        if trimmed.ends_with("/v2") {
            trimmed = trimmed.strip_suffix("/v2").unwrap().trim_end_matches('/');
        }
        if trimmed.ends_with("/gemini") {
            trimmed = trimmed.strip_suffix("/gemini").unwrap().trim_end_matches('/');
        }
        if trimmed.ends_with("/antigravity") {
            trimmed = trimmed.strip_suffix("/antigravity").unwrap().trim_end_matches('/');
        }
        if trimmed == before {
            break;
        }
    }
    trimmed.to_string()
}

/// 写入 agy 的自定义 Gemini API 会话配置文件（如 settings.gemini.json）。
/// 严格保留该文件现有字段并增量合入 customModelsConfig，原子写入。
pub fn write_agy_config_to_path(
    config_file: &std::path::Path,
    selected_models: &[String],
    default_model: Option<&str>,
) -> Result<String, String> {
    if let Some(parent) = config_file.parent() {
        fs::create_dir_all(parent).map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }

    let mut existing_config: serde_json::Value = if config_file.exists() {
        let content = fs::read_to_string(config_file).unwrap_or_else(|_| "{}".to_string());
        serde_json::from_str(&content).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };

    if !existing_config.is_object() {
        existing_config = serde_json::json!({});
    }

    let root_obj = existing_config.as_object_mut().unwrap();

    // 1. 设置 modelProvider 为 gemini
    root_obj.insert("modelProvider".to_string(), serde_json::Value::String("gemini".to_string()));

    // 2. 设置当前选中的模型
    let chosen_model = default_model
        .or_else(|| selected_models.first().map(|s| s.as_str()))
        .unwrap_or("gemini-2.5-pro");
    root_obj.insert("model".to_string(), serde_json::Value::String(chosen_model.to_string()));

    // 3. 增量合入 customModelsConfig
    if !root_obj.contains_key("customModelsConfig") || !root_obj["customModelsConfig"].is_object() {
        root_obj.insert("customModelsConfig".to_string(), serde_json::json!({}));
    }
    let custom_models_config = root_obj.get_mut("customModelsConfig").unwrap().as_object_mut().unwrap();

    if !custom_models_config.contains_key("customModels") || !custom_models_config["customModels"].is_object() {
        custom_models_config.insert("customModels".to_string(), serde_json::json!({}));
    }
    let custom_models = custom_models_config.get_mut("customModels").unwrap().as_object_mut().unwrap();

    for m in selected_models {
        custom_models.insert(
            m.clone(),
            serde_json::json!({
                "apiProvider": "API_PROVIDER_GOOGLE_GEMINI",
                "modelName": m
            }),
        );
    }

    let formatted_json = serde_json::to_string_pretty(&existing_config)
        .map_err(|e| i18n::msgf("agent.serialize_failed", &[("file", "settings.json"), ("detail", &e.to_string())]))?;

    let tmp_file = config_file.with_extension("json.tmp");
    fs::write(&tmp_file, &formatted_json).map_err(|e| i18n::msgf("agent.write_tmp_failed", &[("file", "settings.json"), ("detail", &e.to_string())]))?;
    fs::rename(&tmp_file, config_file).map_err(|e| i18n::msgf("agent.rename_failed", &[("file", "settings.json"), ("detail", &e.to_string())]))?;

    Ok(config_file.to_string_lossy().to_string())
}

/// 写入 agy 独立的自定义 Gemini API 会话配置（settings.gemini.json），
/// 同时清理全局 settings.json 中可能遗留的 `modelProvider` 字段，确保 GCP 默认通道不受影响。
pub fn write_agy_config_to_paths(
    global_settings_file: &std::path::Path,
    gemini_settings_file: &std::path::Path,
    selected_models: &[String],
    default_model: Option<&str>,
) -> Result<String, String> {
    let written_path = write_agy_config_to_path(gemini_settings_file, selected_models, default_model)?;

    if global_settings_file.exists() {
        if let Ok(content) = fs::read_to_string(global_settings_file) {
            if let Ok(mut global_json) = serde_json::from_str::<serde_json::Value>(&content) {
                if let Some(obj) = global_json.as_object_mut() {
                    if obj.remove("modelProvider").is_some() {
                        let formatted_global = serde_json::to_string_pretty(&global_json)
                            .map_err(|e| i18n::msgf("agent.serialize_failed", &[("file", "global settings.json"), ("detail", &e.to_string())]))?;
                        let tmp_global = global_settings_file.with_extension("json.tmp");
                        fs::write(&tmp_global, &formatted_global)
                            .map_err(|e| i18n::msgf("agent.write_tmp_failed", &[("file", "global settings.json"), ("detail", &e.to_string())]))?;
                        fs::rename(&tmp_global, global_settings_file)
                            .map_err(|e| i18n::msgf("agent.rename_failed", &[("file", "global settings.json"), ("detail", &e.to_string())]))?;
                    }
                }
            }
        }
    }

    Ok(written_path)
}

pub fn write_agy_config(
    selected_models: &[String],
    default_model: Option<&str>,
) -> Result<String, String> {
    let global_file = agy_config_path()?;
    let gemini_file = agy_gemini_config_path()?;
    write_agy_config_to_paths(&global_file, &gemini_file, selected_models, default_model)
}

/// zcode 的接入协议映射。
/// 支持 OpenAI Chat Completions（`openai-chat-completions`）与 OpenAI Responses（`openai-responses`），
/// 不再支持 Anthropic 或 Gemini 原生协议。
pub fn build_zcode_api_type(protocol: &str) -> &'static str {
    match protocol.trim().to_ascii_lowercase().as_str() {
        "openai-responses" | "responses" => "openai-responses",
        _ => "openai-chat-completions",
    }
}

/// 规范化 zcode 的 API Base URL：清理用户夹带的备注，并去掉多余的 `/models` 后缀。
pub fn normalize_zcode_base_url(base_url: &str) -> String {
    let cleaned = clean_base_url_comment(base_url);
    let mut trimmed = cleaned.as_str();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.ends_with("/models") {
        trimmed = trimmed.strip_suffix("/models").unwrap().trim_end_matches('/');
    }
    trimmed.to_string()
}

/// 写入 zcode 的 provider 配置（`provider_config.json`）。
///
/// 该文件由 ZCode Desktop 与 CLI 共享，结构遵循官方 schema：
/// ```text
/// { "schemaVersion": 1,
///   "config": {
///     "providerOrder": ["<providerId>"],
///     "providerConfigRules": { "providerRules": [ { "providerId", "providerName", "enabled", "config": { "access", "api", ... } } ] },
///     "modelConfigRules": { "providerModelRules": [], "manualProviderModelRules": [ { "providerId", "modelId", "config" } ] },
///     "defaultModelSelection": { "providerId", "modelId" } } }
/// ```
/// 严格保留既有 Provider 规则与模型规则，原子写入（临时文件 + rename）。
pub fn write_zcode_config_to_path(
    config_file: &std::path::Path,
    provider_name: &str,
    protocol: &str,
    base_url: &str,
    api_key: &str,
    selected_models: &[String],
    supports_image: bool,
) -> Result<String, String> {
    reject_anthropic_protocol(protocol)?;
    if let Some(parent) = config_file.parent() {
        fs::create_dir_all(parent).map_err(|e| i18n::msgf("agent.create_config_dir_failed", &[("detail", &e.to_string())]))?;
    }

    let mut root: serde_json::Value = if config_file.exists() {
        let content = fs::read_to_string(config_file).unwrap_or_else(|_| "{}".to_string());
        serde_json::from_str(&content).unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::json!({})
    };
    if !root.is_object() {
        root = serde_json::json!({});
    }
    root["schemaVersion"] = serde_json::json!(1);
    if !root.get("config").map(|c| c.is_object()).unwrap_or(false) {
        root["config"] = serde_json::json!({});
    }

    let provider_key = if provider_name.trim().is_empty() {
        "custom".to_string()
    } else {
        provider_name.trim().to_string()
    };
    let api_type = build_zcode_api_type(protocol);
    let normalized_base_url = normalize_zcode_base_url(base_url);

    let provider_rule = serde_json::json!({
        "providerId": provider_key,
        "templateId": serde_json::Value::Null,
        "providerName": provider_key,
        "enabled": true,
        "config": {
            "group": "standard-personal",
            "logo": serde_json::Value::Null,
            "access": {
                "type": "api-key",
                "apiKey": api_key,
                "apiKeyManagementUrl": serde_json::Value::Null
            },
            "api": {
                "type": api_type,
                "baseUrl": normalized_base_url,
                "headers": {}
            },
            "personalModelIds": selected_models,
            "modelOrder": selected_models,
            "visibility": "visible"
        }
    });

    // providerConfigRules.providerRules：按 providerId 覆盖，保留其他 Provider
    {
        let config = root.get_mut("config").unwrap();
        if !config.get("providerConfigRules").map(|v| v.is_object()).unwrap_or(false) {
            config["providerConfigRules"] = serde_json::json!({});
        }
        let rules = config.get_mut("providerConfigRules").unwrap();
        if !rules.get("providerRules").map(|v| v.is_array()).unwrap_or(false) {
            rules["providerRules"] = serde_json::json!([]);
        }
        let arr = rules.get_mut("providerRules").unwrap().as_array_mut().unwrap();
        arr.retain(|r| r.get("providerId").and_then(|v| v.as_str()) != Some(provider_key.as_str()));
        arr.push(provider_rule);
    }

    // modelConfigRules.manualProviderModelRules：自定义模型通常不在内置目录中，
    // 只写 smart overlay（providerModelRules）不足以让模型可选，这里补一份完整的手工模型配置。
    {
        let config = root.get_mut("config").unwrap();
        if !config.get("modelConfigRules").map(|v| v.is_object()).unwrap_or(false) {
            config["modelConfigRules"] = serde_json::json!({});
        }
        let rules = config.get_mut("modelConfigRules").unwrap();
        for key in ["providerModelRules", "manualProviderModelRules"] {
            if !rules.get(key).map(|v| v.is_array()).unwrap_or(false) {
                rules[key] = serde_json::json!([]);
            }
        }
        let manual = rules.get_mut("manualProviderModelRules").unwrap().as_array_mut().unwrap();
        for model in selected_models {
            manual.retain(|r| {
                let same_provider = r.get("providerId").and_then(|v| v.as_str()) == Some(provider_key.as_str());
                let same_model = r.get("modelId").and_then(|v| v.as_str()) == Some(model.as_str());
                !(same_provider && same_model)
            });
            manual.push(serde_json::json!({
                "providerId": provider_key,
                "modelId": model,
                // 手工模型配置的字段集合受 zcode 严格 schema 约束，多写一个字段就会导致
                // 整个 provider_config.json 被拒绝、Provider 注册不上（表现为
                // "Provider Registry 不存在 Model: <provider>/<model>"）。
                // 允许的键：enabled / properties{contextWindow, supportsJsonSchemaOutput,
                // supportsNativeWebSearch, supportsMidConversationSystem,
                // inputFormat{supportsImage, supportsVideo, supportsPdf}} /
                // optionSpecs{reasoningLevel, maxOutputTokens{max}}。
                "config": {
                    "enabled": true,
                    "properties": {
                        "contextWindow": 200000,
                        "inputFormat": {
                            "supportsImage": supports_image,
                            "supportsVideo": false,
                            "supportsPdf": false
                        },
                        "supportsJsonSchemaOutput": false,
                        "supportsNativeWebSearch": false,
                        "supportsMidConversationSystem": false
                    },
                    "optionSpecs": {
                        "maxOutputTokens": { "max": 32768 },
                        "reasoningLevel": { "values": ["disabled"], "map": "{}" }
                    }
                }
            }));
        }
    }

    // providerOrder：新 Provider 置顶，其余保持原序
    {
        let config = root.get_mut("config").unwrap();
        let mut order: Vec<String> = config
            .get("providerOrder")
            .and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        order.retain(|id| id != &provider_key);
        order.insert(0, provider_key.clone());
        config["providerOrder"] = serde_json::json!(order);
    }

    // defaultModelSelection：与其它 Agent 的行为一致，配置完成后指向首个选中模型
    if let Some(model) = selected_models.first() {
        let config = root.get_mut("config").unwrap();
        config["defaultModelSelection"] = serde_json::json!({
            "providerId": provider_key,
            "modelId": model
        });
    }

    let formatted_json = serde_json::to_string_pretty(&root)
        .map_err(|e| i18n::msgf("agent.serialize_failed", &[("file", "provider_config.json"), ("detail", &e.to_string())]))?;

    let tmp_file = config_file.with_extension("json.tmp");
    fs::write(&tmp_file, &formatted_json).map_err(|e| i18n::msgf("agent.write_tmp_failed", &[("file", "provider_config.json"), ("detail", &e.to_string())]))?;
    fs::rename(&tmp_file, config_file).map_err(|e| i18n::msgf("agent.rename_failed", &[("file", "provider_config.json"), ("detail", &e.to_string())]))?;

    Ok(config_file.to_string_lossy().to_string())
}

/// 写入 zcode 的 provider 配置到运行时实际读取的位置。
/// `ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` 可指定独立文件；
/// `ZCODE_DATA_BASE_DIR` 会改变原生运行时的基目录（provider 与凭据随之迁移）。
pub fn write_zcode_config(
    provider_name: &str,
    protocol: &str,
    base_url: &str,
    api_key: &str,
    selected_models: &[String],
    supports_image: bool,
) -> Result<String, String> {
    let config_file = zcode_config_path()?;
    write_zcode_config_to_path(&config_file, provider_name, protocol, base_url, api_key, selected_models, supports_image)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_provider_config_openai() {
        let models = vec!["gpt-4o".to_string(), "gpt-4o-mini".to_string()];
        let val = build_provider_config("openai_test", "openai", "https://api.openai.com/v1", "key123", &models, false);
        assert_eq!(val["name"], "openai_test");
        assert_eq!(val["npm"], "@ai-sdk/openai-compatible");
        assert_eq!(val["options"]["baseURL"], "https://api.openai.com/v1");
        assert_eq!(val["options"]["apiKey"], "key123");
        assert_eq!(val["models"]["gpt-4o"]["modalities"]["input"], serde_json::json!(["text"]));
        assert_eq!(val["models"]["gpt-4o"]["modalities"]["output"], serde_json::json!(["text"]));
        assert!(val["models"]["gpt-4o-mini"].is_object());

        let resp_val = build_provider_config("openai_resp", "openai-responses", "https://api.openai.com/v1", "key123", &models, true);
        assert_eq!(resp_val["npm"], "@ai-sdk/openai");
        assert_eq!(resp_val["models"]["gpt-4o"]["modalities"]["input"], serde_json::json!(["text", "image"]));
        assert_eq!(resp_val["models"]["gpt-4o"]["modalities"]["output"], serde_json::json!(["text"]));
    }

    #[test]
    fn test_anthropic_protocol_rejected() {
        let models = vec!["gpt-4o".to_string()];
        assert!(fetch_models_blocking("https://api.example.com/v1", "key", Some("anthropic")).is_err());
        assert!(write_opencode_config("test", "anthropic", "https://api.example.com/v1", "key", &models, false).is_err());
        let tmp = tempfile::tempdir().unwrap();
        assert!(write_mcode_config_to_path(&tmp.path().join("config.yaml"), "test", "anthropic", "https://api.example.com/v1", "key", &models, false).is_err());
        assert!(write_zcode_config_to_path(&tmp.path().join("provider_config.json"), "test", "anthropic", "https://api.example.com/v1", "key", &models, false).is_err());
    }

    #[test]
    fn test_build_provider_config_gemini() {
        let models = vec!["gemini-1.5-pro".to_string()];
        let val = build_provider_config("gemini_test", "gemini", "https://generativelanguage.googleapis.com/v1beta", "key789", &models, true);
        assert_eq!(val["name"], "gemini_test");
        assert_eq!(val["npm"], "@ai-sdk/google");
        assert_eq!(val["options"]["baseURL"], "https://generativelanguage.googleapis.com/v1beta");
        assert_eq!(val["options"]["apiKey"], "key789");
        assert_eq!(val["models"]["gemini-1.5-pro"]["modalities"]["input"], serde_json::json!(["text", "image"]));
    }

    #[test]
    fn test_normalize_mcode_base_url() {
        assert_eq!(normalize_mcode_base_url(""), "");
        assert_eq!(normalize_mcode_base_url("   "), "");
        assert_eq!(normalize_mcode_base_url("https://api.deepseek.com"), "https://api.deepseek.com/v1");
        assert_eq!(normalize_mcode_base_url("https://api.deepseek.com/"), "https://api.deepseek.com/v1");
        assert_eq!(normalize_mcode_base_url("https://api.openai.com/v1"), "https://api.openai.com/v1");
        assert_eq!(normalize_mcode_base_url("https://api.openai.com/v1/"), "https://api.openai.com/v1");
        assert_eq!(normalize_mcode_base_url("https://generativelanguage.googleapis.com/v1beta"), "https://generativelanguage.googleapis.com/v1beta");
        assert_eq!(normalize_mcode_base_url("https://generativelanguage.googleapis.com/v1alpha/"), "https://generativelanguage.googleapis.com/v1alpha");
        assert_eq!(normalize_mcode_base_url("https://api.example.com/v2"), "https://api.example.com/v2");
        assert_eq!(normalize_mcode_base_url("https://api.deepseek.com/models"), "https://api.deepseek.com/v1");
        assert_eq!(normalize_mcode_base_url("https://api.deepseek.com/v1/models"), "https://api.deepseek.com/v1");
    }

    #[test]
    fn test_build_mcode_provider_config_openai() {
        let models = vec!["deepseek-chat".to_string(), "deepseek-reasoner".to_string()];
        let val = build_mcode_provider_config("deepseek", "openai", "https://api.deepseek.com", "sk-ds123", &models, false);
        let mapping = val.as_mapping().unwrap();
        assert_eq!(mapping.get(serde_yaml::Value::String("name".to_string())).unwrap().as_str().unwrap(), "deepseek");
        assert_eq!(mapping.get(serde_yaml::Value::String("kind".to_string())).unwrap().as_str().unwrap(), "custom");
        assert!(mapping.get(serde_yaml::Value::String("enabled".to_string())).unwrap().as_bool().unwrap());
        assert_eq!(mapping.get(serde_yaml::Value::String("api".to_string())).unwrap().as_str().unwrap(), "openai-completions");

        let options = mapping.get(serde_yaml::Value::String("options".to_string())).unwrap().as_mapping().unwrap();
        assert_eq!(options.get(serde_yaml::Value::String("baseURL".to_string())).unwrap().as_str().unwrap(), "https://api.deepseek.com/v1");
        assert_eq!(options.get(serde_yaml::Value::String("apiKey".to_string())).unwrap().as_str().unwrap(), "sk-ds123");
        assert_eq!(options.get(serde_yaml::Value::String("authMode".to_string())).unwrap().as_str().unwrap(), "api-key");

        let models_map = mapping.get(serde_yaml::Value::String("models".to_string())).unwrap().as_mapping().unwrap();
        assert!(models_map.contains_key(serde_yaml::Value::String("deepseek-chat".to_string())));
        assert!(models_map.contains_key(serde_yaml::Value::String("deepseek-reasoner".to_string())));

        let reasoner = models_map
            .get(serde_yaml::Value::String("deepseek-reasoner".to_string()))
            .unwrap()
            .as_mapping()
            .unwrap();
        let thinking = reasoner
            .get(serde_yaml::Value::String("thinking".to_string()))
            .unwrap()
            .as_mapping()
            .unwrap();
        assert_eq!(
            thinking.get(serde_yaml::Value::String("defaultEffort".to_string())).unwrap().as_str().unwrap(),
            "high"
        );
        let effort_options: Vec<&str> = thinking
            .get(serde_yaml::Value::String("effortOptions".to_string()))
            .unwrap()
            .as_sequence()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(effort_options, vec!["minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
        assert!(!thinking.contains_key(serde_yaml::Value::String("budgets".to_string())));
        assert!(!reasoner.get(serde_yaml::Value::String("attachment".to_string())).unwrap().as_bool().unwrap());
        let modalities = reasoner.get(serde_yaml::Value::String("modalities".to_string())).unwrap().as_mapping().unwrap();
        assert_eq!(
            modalities.get(serde_yaml::Value::String("input".to_string())).unwrap().as_sequence().unwrap().len(),
            1
        );

        let resp_val = build_mcode_provider_config("openai_resp", "openai-responses", "https://api.openai.com/v1", "sk-123", &models, true);
        let resp_map = resp_val.as_mapping().unwrap();
        assert_eq!(resp_map.get(serde_yaml::Value::String("api".to_string())).unwrap().as_str().unwrap(), "openai-responses");
        let resp_model = resp_map
            .get(serde_yaml::Value::String("models".to_string())).unwrap().as_mapping().unwrap()
            .get(serde_yaml::Value::String("deepseek-chat".to_string())).unwrap().as_mapping().unwrap();
        assert!(resp_model.get(serde_yaml::Value::String("attachment".to_string())).unwrap().as_bool().unwrap());
        let resp_inputs: Vec<&str> = resp_model
            .get(serde_yaml::Value::String("modalities".to_string())).unwrap().as_mapping().unwrap()
            .get(serde_yaml::Value::String("input".to_string())).unwrap().as_sequence().unwrap()
            .iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(resp_inputs, vec!["text", "image"]);
    }

    #[test]
    fn test_build_mcode_provider_config_ignores_anthropic() {
        let models = vec!["deepseek-reasoner".to_string()];
        let val = build_mcode_provider_config("custom", "anthropic", "https://api.example.com/v1", "sk-123", &models, false);
        let mapping = val.as_mapping().unwrap();
        assert_eq!(mapping.get(serde_yaml::Value::String("api".to_string())).unwrap().as_str().unwrap(), "openai-completions");
        let models_map = mapping.get(serde_yaml::Value::String("models".to_string())).unwrap().as_mapping().unwrap();
        let model_cfg = models_map
            .get(serde_yaml::Value::String("deepseek-reasoner".to_string()))
            .unwrap()
            .as_mapping()
            .unwrap();
        let thinking = model_cfg
            .get(serde_yaml::Value::String("thinking".to_string()))
            .unwrap()
            .as_mapping()
            .unwrap();
        assert_eq!(
            thinking.get(serde_yaml::Value::String("defaultEffort".to_string())).unwrap().as_str().unwrap(),
            "high"
        );
    }

    #[test]
    fn test_write_mcode_config_when_custom_provider_missing() {
        let tmp_dir = tempfile::tempdir().unwrap();
        let config_path = tmp_dir.path().join("config.yaml");

        // 初始为空文件或包含其他顶层字段（但不含 custom_provider）
        fs::write(&config_path, "defaultModel: minimax/MiniMax-M3\nversion: 1\n").unwrap();

        let models = vec!["gpt-4o".to_string()];
        let res = write_mcode_config_to_path(&config_path, "custom_test", "openai", "https://api.test.com", "key_abc", &models, false);
        assert!(res.is_ok());

        let written_content = fs::read_to_string(&config_path).unwrap();
        let parsed: serde_yaml::Value = serde_yaml::from_str(&written_content).unwrap();
        let root = parsed.as_mapping().unwrap();

        assert!(root.contains_key(serde_yaml::Value::String("defaultModel".to_string())));
        assert!(root.contains_key(serde_yaml::Value::String("custom_provider".to_string())));

        let custom_provider = root.get(serde_yaml::Value::String("custom_provider".to_string())).unwrap().as_mapping().unwrap();
        assert!(custom_provider.contains_key(serde_yaml::Value::String("custom_test".to_string())));
    }

    #[test]
    fn test_write_mcode_config_when_file_not_exist() {
        let tmp_dir = tempfile::tempdir().unwrap();
        let config_path = tmp_dir.path().join("nested").join("config.yaml");

        let models = vec!["gemini-2.0-flash".to_string()];
        let res = write_mcode_config_to_path(&config_path, "gemini_provider", "openai", "https://generativelanguage.googleapis.com", "key_gemini", &models, false);
        assert!(res.is_ok());

        let written_content = fs::read_to_string(&config_path).unwrap();
        let parsed: serde_yaml::Value = serde_yaml::from_str(&written_content).unwrap();
        let root = parsed.as_mapping().unwrap();

        let custom_provider = root.get(serde_yaml::Value::String("custom_provider".to_string())).unwrap().as_mapping().unwrap();
        assert!(custom_provider.contains_key(serde_yaml::Value::String("gemini_provider".to_string())));
    }

    #[test]
    fn test_resolve_models_request_gemini_with_v1beta() {
        let (url, is_gemini) = resolve_models_request("http://127.0.0.1:8045/v1beta", "sk-123", Some("gemini"));
        assert!(is_gemini);
        assert_eq!(url, "http://127.0.0.1:8045/v1beta/models?key=sk-123");
    }

    #[test]
    fn test_resolve_models_request_gemini_without_version() {
        let (url, is_gemini) = resolve_models_request("http://127.0.0.1:8045", "sk-123", Some("gemini"));
        assert!(is_gemini);
        assert_eq!(url, "http://127.0.0.1:8045/v1beta/models?key=sk-123");
    }

    #[test]
    fn test_resolve_models_request_openai_with_v1beta() {
        // Even if protocol is None/openai, entering /v1beta should not produce /v1beta/v1/models
        let (url, _) = resolve_models_request("http://127.0.0.1:8045/v1beta", "", None);
        assert_eq!(url, "http://127.0.0.1:8045/v1beta/models");
    }

    #[test]
    fn test_resolve_models_request_openai_with_v1() {
        let (url, _) = resolve_models_request("https://api.openai.com/v1", "sk-test", Some("openai"));
        assert_eq!(url, "https://api.openai.com/v1/models");
    }

    #[test]
    fn test_resolve_scoop_shim() {
        let tmp = tempfile::tempdir().unwrap();
        let target_exe = tmp.path().join("real_app.exe");
        fs::write(&target_exe, b"MZ").unwrap();

        let shim_exe = tmp.path().join("app.exe");
        let shim_file = tmp.path().join("app.shim");
        fs::write(&shim_file, format!("path = \"{}\"\r\n", target_exe.to_string_lossy())).unwrap();

        // 存在配套 .shim 时应解析为真实二进制路径
        let resolved = resolve_scoop_shim(&shim_exe.to_string_lossy());
        assert_eq!(resolved, target_exe.to_string_lossy());

        // 没有 .shim 时应保持原路径不变
        let non_shim = tmp.path().join("other.exe");
        assert_eq!(resolve_scoop_shim(&non_shim.to_string_lossy()), non_shim.to_string_lossy());
    }

    #[test]
    fn test_clean_base_url_comment() {
        assert_eq!(clean_base_url_comment(""), "");
        assert_eq!(clean_base_url_comment("   "), "");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("\"https://code.ai80.vip\""), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("`https://code.ai80.vip`"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("- https://code.ai80.vip"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip (站点根路径)"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip（官方推荐）"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip # 站点根"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip // 备注说明"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip/*备注*/"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip【推荐】"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip [官方]"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip - 官方中转"), "https://code.ai80.vip");
        assert_eq!(clean_base_url_comment("https://code.ai80.vip 官方推荐"), "https://code.ai80.vip");
    }

    #[test]
    fn test_discover_agents() {
        let overview = discover_agents();
        assert_eq!(overview.agents.len(), 4);
        // 展示顺序固定为 mcode → zcode → agy → opencode
        assert_eq!(overview.agents[0].name, "mcode");
        assert_eq!(overview.agents[0].install_command, "irm https://filecdn.minimax.chat/public/install.ps1 | iex");
        assert_eq!(overview.agents[1].name, "zcode");
        assert_eq!(overview.agents[1].install_command, "npm install -g zcode-app-cli@latest");
        assert_eq!(overview.agents[1].download_url, "https://www.npmjs.com/package/zcode-app-cli");
        assert_eq!(overview.agents[2].name, "agy");
        assert_eq!(overview.agents[2].download_url, "https://antigravity.google/product/antigravity-cli");
        assert_eq!(overview.agents[3].name, "opencode");
        assert_eq!(overview.agents[3].install_command, "npm install -g opencode-ai");
        #[cfg(target_os = "windows")]
        assert_eq!(overview.agents[2].install_command, "irm https://antigravity.google/cli/install.ps1 | iex");
    }

    #[test]
    fn test_build_zcode_api_type() {
        assert_eq!(build_zcode_api_type("openai"), "openai-chat-completions");
        assert_eq!(build_zcode_api_type("OpenAI"), "openai-chat-completions");
        assert_eq!(build_zcode_api_type("openai-responses"), "openai-responses");
        assert_eq!(build_zcode_api_type("responses"), "openai-responses");
        // 不再支持 Anthropic 或 Gemini 原生协议
        assert_eq!(build_zcode_api_type("anthropic"), "openai-chat-completions");
        assert_eq!(build_zcode_api_type("gemini"), "openai-chat-completions");
    }

    #[test]
    fn test_normalize_zcode_base_url() {
        assert_eq!(normalize_zcode_base_url(""), "");
        assert_eq!(normalize_zcode_base_url("   "), "");
        assert_eq!(normalize_zcode_base_url("https://api.example.com/v1"), "https://api.example.com/v1");
        assert_eq!(normalize_zcode_base_url("https://api.example.com/v1/models"), "https://api.example.com/v1");
        assert_eq!(normalize_zcode_base_url("https://api.example.com/v1 (兼容端点)"), "https://api.example.com/v1");
    }

    #[test]
    fn test_write_zcode_config_merge_existing() {
        let tmp_dir = tempfile::tempdir().unwrap();
        let config_path = tmp_dir.path().join("provider_config.json");

        // 模拟已存在的账号 Provider 与默认模型，验证写入时不丢失既有配置
        let initial_json = r#"{
  "schemaVersion": 1,
  "config": {
    "providerOrder": ["account:zai-individual-coding-plan"],
    "providerConfigRules": {
      "providerRules": [
        {
          "providerId": "account:zai-individual-coding-plan",
          "providerName": "Z.AI Coding Plan",
          "enabled": true,
          "config": { "group": "standard-personal" }
        }
      ]
    },
    "modelConfigRules": {
      "providerModelRules": [],
      "manualProviderModelRules": []
    },
    "defaultModelSelection": {
      "providerId": "account:zai-individual-coding-plan",
      "modelId": "GLM-5.3"
    }
  }
}"#;
        fs::write(&config_path, initial_json).unwrap();

        let models = vec!["gpt-4o".to_string(), "gpt-4o-mini".to_string()];
        let written = write_zcode_config_to_path(
            &config_path,
            "loom",
            "openai",
            "https://api.example.com/v1",
            "sk-test-key",
            &models,
            false,
        )
        .unwrap();
        assert_eq!(written, config_path.to_string_lossy().to_string());

        let content = fs::read_to_string(&config_path).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&content).unwrap();

        assert_eq!(parsed["schemaVersion"], 1);

        // 既有账号 Provider 必须保留
        let rules = parsed["config"]["providerConfigRules"]["providerRules"].as_array().unwrap();
        assert_eq!(rules.len(), 2);
        assert_eq!(rules[0]["providerId"], "account:zai-individual-coding-plan");

        // 新 Provider 字段符合官方 schema
        let zcode_rule = rules.iter().find(|r| r["providerId"] == "loom").unwrap();
        assert_eq!(zcode_rule["enabled"], true);
        assert_eq!(zcode_rule["config"]["group"], "standard-personal");
        assert_eq!(zcode_rule["config"]["access"]["type"], "api-key");
        assert_eq!(zcode_rule["config"]["access"]["apiKey"], "sk-test-key");
        assert_eq!(zcode_rule["config"]["api"]["type"], "openai-chat-completions");
        assert_eq!(zcode_rule["config"]["api"]["baseUrl"], "https://api.example.com/v1");
        assert_eq!(zcode_rule["config"]["visibility"], "visible");
        assert_eq!(zcode_rule["config"]["personalModelIds"], serde_json::json!(models));
        assert_eq!(zcode_rule["config"]["modelOrder"], serde_json::json!(models));

        // 每个模型都要有完整的手工模型配置，否则自定义模型不在内置目录中无法使用
        let manual = parsed["config"]["modelConfigRules"]["manualProviderModelRules"].as_array().unwrap();
        assert_eq!(manual.len(), 2);
        assert_eq!(manual[0]["providerId"], "loom");
        assert_eq!(manual[0]["modelId"], "gpt-4o");
        assert_eq!(manual[0]["config"]["enabled"], true);
        assert_eq!(manual[0]["config"]["properties"]["contextWindow"], 200000);
        assert_eq!(manual[0]["config"]["properties"]["inputFormat"]["supportsImage"], false);
        assert_eq!(manual[1]["modelId"], "gpt-4o-mini");

        // 手工模型配置的字段必须严格落在 zcode 允许的集合内，
        // 多写一个字段会让整个 provider_config.json 被严格 schema 拒绝，Provider 注册不上。
        let allowed_properties = ["contextWindow", "supportsJsonSchemaOutput", "supportsNativeWebSearch", "supportsMidConversationSystem", "inputFormat"];
        let allowed_input_format = ["supportsImage", "supportsVideo", "supportsPdf"];
        let allowed_option_specs = ["reasoningLevel", "maxOutputTokens"];
        for rule in manual {
            let cfg = rule.get("config").unwrap().as_object().unwrap();
            for key in cfg.keys() {
                assert!(
                    key == "enabled" || key == "properties" || key == "optionSpecs",
                    "手工模型配置出现非法字段: {}",
                    key
                );
            }
            let props = cfg.get("properties").unwrap().as_object().unwrap();
            for key in props.keys() {
                assert!(allowed_properties.contains(&key.as_str()), "properties 出现非法字段: {}", key);
            }
            let input_format = props.get("inputFormat").unwrap().as_object().unwrap();
            for key in input_format.keys() {
                assert!(allowed_input_format.contains(&key.as_str()), "inputFormat 出现非法字段: {}", key);
            }
            let option_specs = cfg.get("optionSpecs").unwrap().as_object().unwrap();
            for key in option_specs.keys() {
                assert!(allowed_option_specs.contains(&key.as_str()), "optionSpecs 出现非法字段: {}", key);
            }
            // maxOutputTokens 只允许 max，不允许 map
            let max_output = option_specs.get("maxOutputTokens").unwrap().as_object().unwrap();
            for key in max_output.keys() {
                assert_eq!(key.as_str(), "max", "maxOutputTokens 出现非法字段: {}", key);
            }
        }

        // providerOrder 置顶新 Provider，其余保持原序
        let order = parsed["config"]["providerOrder"].as_array().unwrap();
        assert_eq!(order[0], "loom");
        assert_eq!(order[1], "account:zai-individual-coding-plan");

        // 默认模型指向首个选中模型
        assert_eq!(parsed["config"]["defaultModelSelection"]["providerId"], "loom");
        assert_eq!(parsed["config"]["defaultModelSelection"]["modelId"], "gpt-4o");
    }

    #[test]
    fn test_write_zcode_config_overwrites_same_provider() {
        let tmp_dir = tempfile::tempdir().unwrap();
        let config_path = tmp_dir.path().join("provider_config.json");

        let models = vec!["gpt-4o".to_string()];
        write_zcode_config_to_path(&config_path, "loom", "openai", "https://a.example.com/v1", "k1", &models, false).unwrap();
        assert!(write_zcode_config_to_path(&config_path, "loom", "anthropic", "https://b.example.com", "k2", &models, false).is_err());
        write_zcode_config_to_path(&config_path, "loom", "openai-responses", "https://b.example.com/v1", "k2", &models, true).unwrap();

        let content = fs::read_to_string(&config_path).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&content).unwrap();
        let rules = parsed["config"]["providerConfigRules"]["providerRules"].as_array().unwrap();
        // 同名 Provider 只保留一条，且被新配置覆盖
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0]["config"]["api"]["type"], "openai-responses");
        assert_eq!(rules[0]["config"]["api"]["baseUrl"], "https://b.example.com/v1");
        assert_eq!(rules[0]["config"]["access"]["apiKey"], "k2");

        // 同名模型的规则也不应重复，且图片输入开关生效
        let manual = parsed["config"]["modelConfigRules"]["manualProviderModelRules"].as_array().unwrap();
        assert_eq!(manual.len(), 1);
        assert_eq!(manual[0]["config"]["properties"]["inputFormat"]["supportsImage"], true);
    }

    #[test]
    fn test_normalize_agy_base_url() {
        assert_eq!(normalize_agy_base_url(""), "");
        assert_eq!(normalize_agy_base_url("   "), "");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/v1beta"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/v1beta/"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/v1"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/v1/models"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/gemini"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/antigravity"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/gemini/v1beta"), "https://code.ai80.vip");
        // 测试用户附带各种备注的场景
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip (站点根路径)"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip（官方推荐）"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/v1beta (Gemini接口)"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip/v1 # 自动剥离"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip【推荐】/v1beta"), "https://code.ai80.vip");
        assert_eq!(normalize_agy_base_url("https://code.ai80.vip // 站点根"), "https://code.ai80.vip");
    }

    #[test]
    fn test_write_agy_config_merge_existing() {
        let tmp_dir = tempfile::tempdir().unwrap();
        let config_path = tmp_dir.path().join("settings.json");

        // 模拟已有 trustedWorkspaces 与既有模型
        let initial_json = r#"{
  "modelProvider": "gemini",
  "model": "gemini-1.5-pro",
  "trustedWorkspaces": ["C:\\test"],
  "customModelsConfig": {
    "customModels": {
      "gemini-1.5-pro": {
        "apiProvider": "API_PROVIDER_GOOGLE_GEMINI",
        "modelName": "gemini-1.5-pro"
      }
    }
  }
}"#;
        fs::write(&config_path, initial_json).unwrap();

        let new_models = vec!["gemini-4-argon".to_string(), "gemini-3.8-flash".to_string()];
        let res = write_agy_config_to_path(&config_path, &new_models, Some("gemini-4-argon"));
        assert!(res.is_ok());

        let content = fs::read_to_string(&config_path).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&content).unwrap();

        assert_eq!(parsed["modelProvider"], "gemini");
        assert_eq!(parsed["model"], "gemini-4-argon");
        assert_eq!(parsed["trustedWorkspaces"][0], "C:\\test");

        let custom_models = parsed["customModelsConfig"]["customModels"].as_object().unwrap();
        // 原有模型保留
        assert!(custom_models.contains_key("gemini-1.5-pro"));
        // 新增模型合入
        assert!(custom_models.contains_key("gemini-4-argon"));
        assert_eq!(custom_models["gemini-4-argon"]["apiProvider"], "API_PROVIDER_GOOGLE_GEMINI");
        assert!(custom_models.contains_key("gemini-3.8-flash"));
    }

    #[test]
    fn test_write_agy_config_to_paths_isolates_gemini_and_cleans_global_provider() {
        let tmp_dir = tempfile::tempdir().unwrap();
        let global_path = tmp_dir.path().join("settings.json");
        let gemini_path = tmp_dir.path().join("settings.gemini.json");

        // 模拟全局 settings.json 遗留了 modelProvider: "gemini"，同时还有 GCP 的 projectId 与 model
        let global_initial = r#"{
  "modelProvider": "gemini",
  "model": "Gemini 4 Hydrogen (Medium)",
  "projectId": "gen-lang-client-123",
  "trustedWorkspaces": ["D:\\Develop\\loom"]
}"#;
        fs::write(&global_path, global_initial).unwrap();

        let new_models = vec!["gemini-4-hydrogen-high".to_string()];
        let returned_path = write_agy_config_to_paths(
            &global_path,
            &gemini_path,
            &new_models,
            Some("gemini-4-hydrogen-high"),
        )
        .unwrap();
        assert_eq!(returned_path, gemini_path.to_string_lossy().to_string());

        // 1. settings.gemini.json 应包含 modelProvider: "gemini"、选中模型与 customModelsConfig
        let gemini_parsed: serde_json::Value = serde_json::from_str(&fs::read_to_string(&gemini_path).unwrap()).unwrap();
        assert_eq!(gemini_parsed["modelProvider"], "gemini");
        assert_eq!(gemini_parsed["model"], "gemini-4-hydrogen-high");
        assert_eq!(
            gemini_parsed["customModelsConfig"]["customModels"]["gemini-4-hydrogen-high"]["modelName"],
            "gemini-4-hydrogen-high"
        );

        // 2. 全局 settings.json 应移除 modelProvider，且保留 projectId / model / trustedWorkspaces
        let global_parsed: serde_json::Value = serde_json::from_str(&fs::read_to_string(&global_path).unwrap()).unwrap();
        assert!(global_parsed.get("modelProvider").is_none());
        assert_eq!(global_parsed["model"], "Gemini 4 Hydrogen (Medium)");
        assert_eq!(global_parsed["projectId"], "gen-lang-client-123");
        assert_eq!(global_parsed["trustedWorkspaces"][0], "D:\\Develop\\loom");
    }

    #[test]
    fn test_fetch_agent_latest_version_unsupported() {
        let res = fetch_agent_latest_version("unknown_agent");
        assert!(res.is_err());
    }

    #[test]
    fn test_fetch_agent_latest_version_agy() {
        if let Ok(ver) = fetch_agent_latest_version("agy") {
            assert!(!ver.is_empty());
            assert!(ver.contains('.'));
        }
    }

    #[test]
    fn test_get_agent_config_path_and_discover_config_paths() {
        let mcode_path = get_agent_config_path("mcode").unwrap();
        assert_eq!(mcode_path.file_name().unwrap(), "config.yaml");

        let zcode_path = get_agent_config_path("zcode").unwrap();
        assert_eq!(zcode_path.file_name().unwrap(), "provider_config.json");

        let agy_path = get_agent_config_path("agy").unwrap();
        assert_eq!(agy_path.file_name().unwrap(), "settings.json");

        let agy_gemini_path = get_agent_config_path("agy-gemini").unwrap();
        assert_eq!(agy_gemini_path.file_name().unwrap(), "settings.gemini.json");

        let opencode_path = get_agent_config_path("opencode").unwrap();
        assert_eq!(opencode_path.file_name().unwrap(), "opencode.json");

        assert!(get_agent_config_path("unknown").is_err());

        let overview = discover_agents();
        for agent in &overview.agents {
            assert!(agent.config_path.as_ref().is_some_and(|p| !p.is_empty()));
        }
        assert!(overview.agents[0].config_path.as_ref().unwrap().ends_with("config.yaml"));
        assert!(overview.agents[1].config_path.as_ref().unwrap().ends_with("provider_config.json"));
        assert!(overview.agents[2].config_path.as_ref().unwrap().ends_with("settings.json"));
        assert_eq!(overview.agents[2].extra_config_paths.len(), 1);
        assert!(overview.agents[2].extra_config_paths[0].path.ends_with("settings.gemini.json"));
        assert!(overview.agents[3].config_path.as_ref().unwrap().ends_with("opencode.json"));
    }

    #[test]
    fn test_parse_version_from_output() {
        assert_eq!(parse_version_from_output("1.2.3\n"), Some("1.2.3".to_string()));
        assert_eq!(parse_version_from_output("v1.19.3\r\n"), Some("1.19.3".to_string()));
        assert_eq!(
            parse_version_from_output("zcode-app-cli/3.18.2-47 win32-x64 node-v22.14.0"),
            Some("3.18.2-47".to_string())
        );
        assert_eq!(
            parse_version_from_output("agy version 1.5.9 (2026-12-12)"),
            Some("1.5.9".to_string())
        );
        assert_eq!(
            parse_version_from_output("\x1b[32mv2.4.1-beta.1+build.99\x1b[0m"),
            Some("2.4.1-beta.1".to_string())
        );
        assert_eq!(
            parse_version_from_output("Checking updates...\nopencode 1.20.0\n"),
            Some("1.20.0".to_string())
        );
        assert_eq!(parse_version_from_output("2026-12-12 no version here"), None);
        assert_eq!(parse_version_from_output("v1.2"), None);
    }

    #[test]
    fn test_detect_cli_version_by_command_script() {
        let tmp = tempfile::tempdir().unwrap();

        #[cfg(target_os = "windows")]
        let (script_flag, script_subcmd) = {
            let p1 = tmp.path().join("mock-agent-flag.cmd");
            fs::write(&p1, "@echo off\r\nif \"%1\"==\"--version\" (\r\n  echo v2.3.4\r\n  exit /b 0\r\n)\r\nexit /b 1\r\n").unwrap();

            let p2 = tmp.path().join("mock-agent-subcmd.cmd");
            fs::write(&p2, "@echo off\r\nif \"%1\"==\"--version\" exit /b 1\r\nif \"%1\"==\"version\" (\r\n  echo agent version 3.18.2-48\r\n  exit /b 0\r\n)\r\nexit /b 1\r\n").unwrap();
            (p1, p2)
        };

        #[cfg(not(target_os = "windows"))]
        let (script_flag, script_subcmd) = {
            use std::os::unix::fs::PermissionsExt;
            let p1 = tmp.path().join("mock-agent-flag.sh");
            fs::write(&p1, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n  echo \"v2.3.4\"\n  exit 0\nfi\nexit 1\n").unwrap();
            fs::set_permissions(&p1, fs::Permissions::from_mode(0o755)).unwrap();

            let p2 = tmp.path().join("mock-agent-subcmd.sh");
            fs::write(&p2, "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then\n  exit 1\nfi\nif [ \"$1\" = \"version\" ]; then\n  echo \"agent version 3.18.2-48\"\n  exit 0\nfi\nexit 1\n").unwrap();
            fs::set_permissions(&p2, fs::Permissions::from_mode(0o755)).unwrap();
            (p1, p2)
        };

        assert_eq!(
            detect_cli_version_by_command(&script_flag.to_string_lossy()),
            Some("2.3.4".to_string())
        );
        assert_eq!(
            detect_cli_version_by_command(&script_subcmd.to_string_lossy()),
            Some("3.18.2-48".to_string())
        );
    }

    #[test]
    fn test_search_dirs_deduplicates_entries() {
        let tmp = tempfile::tempdir().unwrap();
        let dir_a = tmp.path().join("bin_a");
        let dir_b = tmp.path().join("bin_b");
        fs::create_dir_all(&dir_a).unwrap();
        fs::create_dir_all(&dir_b).unwrap();

        #[cfg(target_os = "windows")]
        let bin_file = dir_a.join("my_tool.cmd");
        #[cfg(not(target_os = "windows"))]
        let bin_file = dir_a.join("my_tool");
        fs::write(&bin_file, "echo ok").unwrap();

        let dir_a_with_slash = PathBuf::from(format!("{}/", dir_a.to_string_lossy()));
        let mut raw = vec![
            PathBuf::new(),
            dir_a.clone(),
            dir_a_with_slash,
            dir_b.clone(),
        ];
        #[cfg(target_os = "windows")]
        raw.push(PathBuf::from(format!("{}\\", dir_a.to_string_lossy().to_uppercase())));

        let deduped = dedup_search_dirs(raw);
        assert_eq!(deduped.len(), 2);
        assert_eq!(deduped[0], dir_a);
        assert_eq!(deduped[1], dir_b);

        let found = check_executable_in_dirs("my_tool", &deduped);
        assert_eq!(found, Some(bin_file.to_string_lossy().to_string()));
    }

    #[test]
    fn test_compare_semver_ordering() {
        use std::cmp::Ordering;
        assert_eq!(compare_semver("1.0.0", "1.0.0"), Ordering::Equal);
        assert_eq!(compare_semver("v1.2.3", "1.2.3"), Ordering::Equal);
        assert_eq!(compare_semver("1.2.3", "1.2.4"), Ordering::Less);
        assert_eq!(compare_semver("1.10.0", "1.2.9"), Ordering::Greater);
        assert_eq!(compare_semver("1.0.0-alpha.1", "1.0.0"), Ordering::Less);
        assert_eq!(compare_semver("1.0.0-alpha.1", "1.0.0-alpha.2"), Ordering::Less);
        assert_eq!(compare_semver("1.0.0-alpha", "1.0.0-beta"), Ordering::Less);
        assert_eq!(compare_semver("1.0.0+build.1", "1.0.0+build.2"), Ordering::Equal);
        assert_eq!(compare_semver("1.2.3.1", "1.2.3.2"), Ordering::Less);
    }

    #[test]
    fn test_detect_agent_update_plan_sources() {
        let npm_mcode = detect_agent_update_plan(
            "mcode",
            Some(r"C:\Users\dev\AppData\Roaming\npm\mcode.cmd"),
            true,
        );
        assert_eq!(npm_mcode.install_source, "npm");
        assert_eq!(npm_mcode.display_command, "npm install -g @minimax-ai/code@latest");
        assert!(npm_mcode.requires_npm);

        let official_mcode = detect_agent_update_plan(
            "mcode",
            Some(r"C:\Users\dev\.minimax-code\bin\mcode.exe"),
            true,
        );
        assert_eq!(official_mcode.install_source, "official");
        assert!(!official_mcode.requires_npm);

        let scoop_opencode = detect_agent_update_plan(
            "opencode",
            Some(r"C:\Users\dev\scoop\shims\opencode.exe"),
            true,
        );
        assert_eq!(scoop_opencode.install_source, "scoop");
        assert_eq!(scoop_opencode.display_command, "scoop update opencode");

        let npm_opencode = detect_agent_update_plan(
            "opencode",
            Some(r"C:\Users\dev\AppData\Roaming\npm\opencode.cmd"),
            true,
        );
        assert_eq!(npm_opencode.install_source, "npm");
        assert_eq!(npm_opencode.display_command, "npm install -g opencode-ai@latest");

        let agy_scoop = detect_agent_update_plan(
            "agy",
            Some(r"C:\Users\dev\scoop\shims\agy.exe"),
            true,
        );
        assert_eq!(agy_scoop.install_source, "official");
        assert_eq!(agy_scoop.display_command, "agy update");

        let agy_npm = detect_agent_update_plan(
            "agy",
            Some("/usr/local/lib/node_modules/@google/antigravity-cli/bin/agy"),
            true,
        );
        assert_eq!(agy_npm.install_source, "npm");
        assert_eq!(agy_npm.display_command, "npm install -g @google/antigravity-cli@latest");

        let unknown = detect_agent_update_plan("claude", Some("/usr/bin/claude"), true);
        assert_eq!(unknown.install_source, "unknown");
        assert!(!unknown.auto_update_supported);
    }
}
