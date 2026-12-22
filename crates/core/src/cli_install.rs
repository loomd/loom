//! 内置 `loom` CLI 的注入逻辑：
//! 1. 接收 GUI 编译期内嵌的 CLI 字节（release 构建由 `crates/gui/src-tauri/build.rs` 注入）
//! 2. 启动时读取 `~/.loom/bin/.version` 与当前版本比对，一致则跳过，否则覆盖更新
//! 3. 写出到 `~/.loom/bin/`，Windows 上注册进用户级 PATH（`HKCU\Environment`）并广播 `WM_SETTINGCHANGE`

use crate::i18n;
use std::fs;
use std::path::{Path, PathBuf};

/// 安装目录下的 CLI 可执行文件名
fn cli_exe_name() -> String {
    "loom.exe".to_string()
}

/// 正式版 `~/.loom` 根目录（始终指向 Release 全局目录）
pub fn loom_release_home_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|home| home.join(".loom"))
}

/// Loom 工作区 / Hub 根目录：
/// 1. 优先读取非空环境变量 `LOOM_HOME_DIR`
/// 2. Debug（Dev）模式下返回 `~/.loom-dev`（与 `LoomDev/loom.json` 隔离对应）
/// 3. Release 模式下返回 `~/.loom`
pub fn loom_home_dir() -> Option<PathBuf> {
    if let Some(val) = std::env::var_os("LOOM_HOME_DIR") {
        if !val.is_empty() {
            return Some(PathBuf::from(val));
        }
    }
    dirs::home_dir().map(|home| {
        home.join(if cfg!(debug_assertions) {
            ".loom-dev"
        } else {
            ".loom"
        })
    })
}

/// `~/.loom/bin` 全局安装目录（Release CLI 统一安装位置，Dev 不向此处注入）
pub fn loom_bin_dir() -> Option<PathBuf> {
    loom_release_home_dir().map(|dir| dir.join("bin"))
}

/// 安装后的 CLI 完整路径
pub fn installed_cli_path() -> Option<PathBuf> {
    loom_bin_dir().map(|dir| dir.join(cli_exe_name()))
}

/// 安装目录下记录已安装 CLI 版本的元数据文件
fn version_file() -> Option<PathBuf> {
    loom_bin_dir().map(|dir| dir.join(".version"))
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct CliInstallStatus {
    pub installed: bool,
    /// 已安装 CLI 的版本（读自 `~/.loom/bin/.version`，未安装为空）
    pub version: String,
    /// 当前应用内置的 CLI 版本（用于比对判断是否需要更新）
    pub bundled_version: String,
    pub bin_dir: String,
    pub cli_path: String,
    /// 是否为 dev 构建（dev 不内嵌 CLI，界面应禁用操作）
    pub is_dev: bool,
}

/// 查询当前 CLI 安装状态（只读，不做任何写入）
pub fn get_loom_cli_status() -> CliInstallStatus {
    let cli_path = installed_cli_path();
    let installed = cli_path.as_deref().map(|p| p.is_file()).unwrap_or(false);
    let version = version_file()
        .and_then(|p| fs::read_to_string(p).ok())
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    CliInstallStatus {
        installed,
        version,
        bundled_version: env!("CARGO_PKG_VERSION").to_string(),
        bin_dir: loom_bin_dir()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        cli_path: cli_path
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        is_dev: cfg!(debug_assertions),
    }
}

/// 计算二进制内容的 FNV-1a 64-bit 指纹（取前 12 位小写十六进制），
/// 用于识别同版本号重新构建后的 `loom.exe` 变更。
pub fn content_hash_12(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")[..12].to_string()
}

/// 生成写入 `.version` 的版本指纹：`<version>+<hash12>`。
pub fn format_version_stamp(version: &str, embedded: &[u8]) -> String {
    let trimmed = version.trim();
    if trimmed.contains('+') {
        trimmed.to_string()
    } else {
        format!("{trimmed}+{}", content_hash_12(embedded))
    }
}

/// 执行 CLI 注入：比对 `<version>+<hash>` 指纹 -> 需要时原子覆盖 `~/.loom/bin/loom.exe` -> 注册用户 PATH。
/// 版本与内容指纹均一致时幂等跳过，返回当前状态。
pub fn install_loom_cli(embedded: &[u8], version: &str) -> Result<CliInstallStatus, String> {
    let Some(bin_dir) = loom_bin_dir() else {
        return Err(i18n::msg("cli_install.home_unresolved"));
    };
    install_loom_cli_at(&bin_dir, embedded, version, true)
}

fn install_loom_cli_at(
    bin_dir: &Path,
    embedded: &[u8],
    version: &str,
    register_path: bool,
) -> Result<CliInstallStatus, String> {
    if embedded.is_empty() {
        return Err(i18n::msg("cli_install.not_embedded"));
    }

    fs::create_dir_all(bin_dir).map_err(|e| {
        i18n::msgf(
            "cli_install.create_dir_failed",
            &[
                ("path", &bin_dir.display().to_string()),
                ("detail", &e.to_string()),
            ],
        )
    })?;

    let dest = bin_dir.join(cli_exe_name());
    let ver_file = bin_dir.join(".version");
    let version_stamp = format_version_stamp(version, embedded);

    // 版本+内容指纹比对：已安装且完全一致则跳过，否则执行安装/更新（兼容同版本号重发布）
    let up_to_date = dest.is_file()
        && fs::read_to_string(&ver_file)
            .ok()
            .map(|v| v.trim() == version_stamp)
            .unwrap_or(false);
    if !up_to_date {
        write_cli(&dest, embedded)?;
        write_version(bin_dir, &version_stamp)?;
    }

    #[cfg(target_os = "windows")]
    if register_path {
        add_to_user_path(bin_dir)?;
    }
    #[cfg(not(target_os = "windows"))]
    let _ = register_path;

    Ok(CliInstallStatus {
        installed: true,
        version: version_stamp.clone(),
        bundled_version: version_stamp,
        bin_dir: bin_dir.to_string_lossy().to_string(),
        cli_path: dest.to_string_lossy().to_string(),
        is_dev: cfg!(debug_assertions),
    })
}

/// 原子写出 CLI：先写临时文件，再替换目标（Windows 上 rename 不能覆盖已存在文件，先移除）。
fn write_cli(dest: &Path, embedded: &[u8]) -> Result<(), String> {
    let tmp = dest.with_extension("exe.tmp");
    fs::write(&tmp, embedded).map_err(|e| {
        i18n::msgf(
            "cli_install.write_temp_failed",
            &[
                ("path", &tmp.display().to_string()),
                ("detail", &e.to_string()),
            ],
        )
    })?;
    let _ = fs::remove_file(dest);
    fs::rename(&tmp, dest).map_err(|e| {
        i18n::msgf(
            "cli_install.replace_failed",
            &[
                ("path", &dest.display().to_string()),
                ("detail", &e.to_string()),
            ],
        )
    })?;
    Ok(())
}

/// 记录已安装版本到 `~/.loom/bin/.version`
fn write_version(bin_dir: &Path, version: &str) -> Result<(), String> {
    let path = bin_dir.join(".version");
    fs::write(&path, format!("{version}\n")).map_err(|e| {
        i18n::msgf(
            "cli_install.write_version_failed",
            &[
                ("path", &path.display().to_string()),
                ("detail", &e.to_string()),
            ],
        )
    })
}

/// 把 `dir` 追加到用户级 PATH（`HKCU\Environment\Path`）并广播环境变更。
/// 已存在时视为成功（幂等）。
#[cfg(target_os = "windows")]
pub fn add_to_user_path(dir: &Path) -> Result<(), String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
    use winreg::RegKey;

    let dir_str = dir.to_string_lossy().to_string();
    let env_key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags("Environment", KEY_READ | KEY_WRITE)
        .map_err(|e| i18n::msgf("cli_install.open_registry_failed", &[("detail", &e.to_string())]))?;

    let current: String = env_key.get_value("Path").unwrap_or_default();
    let mut entries: Vec<String> = current
        .split(';')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();

    let normalized = dir_str.trim_end_matches('\\').to_string();
    let already_present = entries
        .iter()
        .any(|e| e.trim_end_matches('\\').eq_ignore_ascii_case(&normalized));
    if already_present {
        return Ok(());
    }

    entries.push(dir_str);
    let new_path = entries.join(";");
    env_key
        .set_value("Path", &new_path)
        .map_err(|e| i18n::msgf("cli_install.write_path_failed", &[("detail", &e.to_string())]))?;

    broadcast_env_change();
    Ok(())
}

/// 向系统广播 `WM_SETTINGCHANGE`，让已运行的进程（含新终端）刷新环境变量。
#[cfg(target_os = "windows")]
fn broadcast_env_change() {
    use winapi::um::winuser::{SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE};

    let msg: Vec<u16> = "Environment\0".encode_utf16().collect();
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            msg.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            5000,
            std::ptr::null_mut(),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ENV_TEST_MUTEX;
    use tempfile::TempDir;

    #[test]
    fn test_cli_exe_name() {
        assert_eq!(cli_exe_name(), "loom.exe");
    }

    #[test]
    fn test_installed_cli_path_under_home() {
        let path = installed_cli_path().expect("home dir should resolve");
        let comps: Vec<_> = path.components().map(|c| c.as_os_str()).collect();
        assert!(comps.iter().any(|c| {
            *c == std::ffi::OsStr::new(".loom") || *c == std::ffi::OsStr::new(".loom-dev")
        }));
        assert!(comps.iter().any(|c| *c == std::ffi::OsStr::new("bin")));
        assert_eq!(path.file_name().unwrap().to_string_lossy(), cli_exe_name());
    }

    #[test]
    fn test_loom_home_dir_isolation_and_override() {
        let _guard = ENV_TEST_MUTEX.lock().unwrap_or_else(|e| e.into_inner());
        let saved = std::env::var_os("LOOM_HOME_DIR");
        std::env::remove_var("LOOM_HOME_DIR");

        let home = loom_home_dir().expect("home dir should resolve");
        let expected_leaf = if cfg!(debug_assertions) {
            ".loom-dev"
        } else {
            ".loom"
        };
        assert_eq!(home.file_name().unwrap().to_string_lossy(), expected_leaf);
        assert_eq!(
            loom_release_home_dir()
                .expect("release home should resolve")
                .file_name()
                .unwrap()
                .to_string_lossy(),
            ".loom"
        );

        let tmp = TempDir::new().unwrap();
        std::env::set_var("LOOM_HOME_DIR", tmp.path());
        assert_eq!(loom_home_dir().unwrap(), tmp.path());

        match saved {
            Some(v) => std::env::set_var("LOOM_HOME_DIR", v),
            None => std::env::remove_var("LOOM_HOME_DIR"),
        }
    }

    #[test]
    fn test_install_loom_cli_replaces_on_same_version_hash_change() {
        let tmp = TempDir::new().unwrap();
        let bin_dir = tmp.path().join("bin");

        let s1 = install_loom_cli_at(&bin_dir, b"binary-v1", "0.9.14", false).unwrap();
        assert!(s1.version.starts_with("0.9.14+"));
        let dest = bin_dir.join(cli_exe_name());
        assert_eq!(fs::read(&dest).unwrap(), b"binary-v1");

        // 同版本同字节：幂等不重写
        let s2 = install_loom_cli_at(&bin_dir, b"binary-v1", "0.9.14", false).unwrap();
        assert_eq!(s2.version, s1.version);

        // 同版本但二进制内容变化：必须覆盖替换并更新 .version 指纹
        let s3 = install_loom_cli_at(&bin_dir, b"binary-v2-with-automation", "0.9.14", false).unwrap();
        assert_ne!(s3.version, s1.version);
        assert_eq!(fs::read(&dest).unwrap(), b"binary-v2-with-automation");
        assert_eq!(
            fs::read_to_string(bin_dir.join(".version")).unwrap().trim(),
            s3.version
        );
    }
}
