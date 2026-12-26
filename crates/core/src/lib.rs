pub mod agent_config;
pub mod automation_hub;
pub mod cli_install;
pub mod git;
pub mod i18n;
pub mod mcp;
pub mod mcp_hub;
pub mod mcp_registry;
pub mod plugin_hub;
pub mod skill_console;
pub mod skill_hub;
pub mod skills;
pub mod storage;
pub mod ui_plugins;

/// 进程级环境变量锁：所有修改 `LOOM_*` / `MINIMAX_DATA_DIR` / `ZCODE_DATA_BASE_DIR`
/// 等环境变量的单元测试必须共用此锁，防止跨模块并发跑单测时相互污染。
#[cfg(test)]
pub(crate) static ENV_TEST_MUTEX: std::sync::Mutex<()> = std::sync::Mutex::new(());
