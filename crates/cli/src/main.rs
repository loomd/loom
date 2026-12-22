use std::collections::HashMap;
use std::env;
use std::error::Error;
use std::path::PathBuf;
use std::process;

use clap::{Args, CommandFactory, Parser, Subcommand};
use loom_core::automation_hub::{self, AutomationMode, AutomationRuleInput, ConflictPolicy};
use loom_core::mcp_hub::{self, HubServer};
use loom_core::mcp_registry;
use loom_core::plugin_hub::{self, HubPlugin};
use loom_core::skill_hub;
use loom_core::storage::{
    create_global_env_var, create_project, create_template, delete_global_env_var, delete_project,
    delete_template_by_name, get_cli_tools, get_global_env_vars, get_projects, get_templates,
    get_templates_for_cli, reorder_projects, reorder_templates, update_global_env_var,
    update_template, CliTool, StorageError,
};

#[derive(Debug, Parser)]
#[command(name = "loom", version, about = "多项目统一管理，多agent并行开发", propagate_version = true)]
struct Cli {
    #[command(subcommand)]
    command: Option<AppCommand>,
}

#[derive(Debug, Subcommand)]
enum AppCommand {
    /// 列出所有已注册的 CLI 工具
    List(ListArgs),
    /// 按名称或路径搜索已注册的 CLI 工具
    Search(SearchArgs),
    /// 兼容别名：管理 CLI 工具（支持 loom tool list / loom tool search）
    Tool(ToolArgs),
    /// 管理项目
    Project(ProjectArgs),
    /// 管理全局环境变量
    Env(EnvArgs),
    /// 管理 CLI 工具的运行模板
    Template(TemplateArgs),
    /// 管理 MCP 中转站（hub，spec 091）
    McpHub(McpHubArgs),
    /// 管理 Skill 中转站（hub，spec 095）
    SkillHub(SkillHubArgs),
    /// 管理 Plugin 插件中转站（hub，spec 107）
    PluginHub(PluginHubArgs),
    /// 管理本地定时自动化任务（hub，spec 086）
    Automation(AutomationArgs),
    #[cfg(debug_assertions)]
    #[command(hide = true)]
    MockRun(MockRunArgs),
}

#[derive(Debug, Args)]
struct ToolArgs {
    #[command(subcommand)]
    command: Option<ToolCommand>,
}

#[derive(Debug, Subcommand)]
enum ToolCommand {
    /// 列出所有已注册的 CLI 工具
    List(ListArgs),
    /// 按名称或路径搜索已注册的 CLI 工具
    Search(SearchArgs),
}

#[derive(Debug, Args)]
struct ListArgs {
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
    #[arg(long, value_name = "table|json", help = "指定输出格式")]
    format: Option<String>,
}

#[derive(Debug, Args)]
struct SearchArgs {
    /// 搜索关键词
    query: String,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct ProjectArgs {
    #[command(subcommand)]
    command: Option<ProjectCommand>,
}

#[derive(Debug, Subcommand)]
enum ProjectCommand {
    /// 列出所有项目
    List(ProjectListArgs),
    /// 创建新项目
    Add(ProjectAddArgs),
    /// 删除项目（按 ID 或名称）
    Delete(ProjectDeleteArgs),
    /// 对项目列表按指定 ID 顺序重新排序
    Reorder(ProjectReorderArgs),
}

#[derive(Debug, Args)]
struct ProjectListArgs {
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct ProjectAddArgs {
    /// 项目名称
    name: String,
    /// 项目根目录路径
    root_path: String,
}

#[derive(Debug, Args)]
struct ProjectDeleteArgs {
    /// 项目 ID 或名称
    id_or_name: String,
}

#[derive(Debug, Args)]
struct ProjectReorderArgs {
    /// 项目 ID 列表
    #[arg(required = true, num_args = 1..)]
    ids: Vec<String>,
}

#[derive(Debug, Args)]
struct EnvArgs {
    #[command(subcommand)]
    command: Option<EnvCommand>,
}

#[derive(Debug, Subcommand)]
enum EnvCommand {
    /// 列出全局环境变量
    List(EnvListArgs),
    /// 设置全局环境变量（创建或更新）
    Set(EnvSetArgs),
    /// 删除全局环境变量（按 ID 或 Key）
    Delete(EnvDeleteArgs),
}

#[derive(Debug, Args)]
struct EnvListArgs {
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct EnvSetArgs {
    /// 变量名 Key
    key: String,
    /// 变量值 Value
    value: String,
    /// 描述 Description
    description: Option<String>,
}

#[derive(Debug, Args)]
struct EnvDeleteArgs {
    /// 变量 ID 或 Key
    id_or_key: String,
}

#[derive(Debug, Args)]
struct TemplateArgs {
    #[command(subcommand)]
    command: Option<TemplateCommand>,
}

#[derive(Debug, Subcommand)]
enum TemplateCommand {
    /// 列出模板
    List(TemplateListArgs),
    /// 创建新模板
    Add(TemplateAddArgs),
    /// 编辑已有模板
    Edit(TemplateEditArgs),
    /// 删除模板
    Delete(TemplateDeleteArgs),
    /// 对模板列表按指定 ID 顺序重新排序
    Reorder(TemplateReorderArgs),
}

#[derive(Debug, Args)]
struct TemplateListArgs {
    #[arg(long, help = "按 agent 名称或 ID 过滤")]
    agent: Option<String>,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct TemplateAddArgs {
    #[arg(long, required = true, help = "Agent 名称或 ID")]
    agent: String,
    #[arg(long, required = true, help = "模板名称")]
    name: String,
    #[arg(long, action = clap::ArgAction::Append, num_args = 1, help = "命令行参数（可多次）")]
    arg: Vec<String>,
    #[arg(long, action = clap::ArgAction::Append, value_name = "KEY=VALUE", help = "环境变量（可多次）")]
    env: Vec<String>,
    #[arg(long, help = "工作目录")]
    pwd: Option<String>,
    #[arg(long, value_name = "inherit|isolated", help = "环境变量模式")]
    env_mode: Option<String>,
}

#[derive(Debug, Args)]
struct TemplateEditArgs {
    #[arg(long, required = true, help = "模板 ID")]
    id: String,
    #[arg(long, help = "新的模板名称")]
    name: Option<String>,
    #[arg(long, action = clap::ArgAction::Append, num_args = 1, help = "新的命令行参数（指定时完全覆盖）")]
    arg: Option<Vec<String>>,
    #[arg(long, action = clap::ArgAction::Append, value_name = "KEY=VALUE", help = "新的环境变量（指定时完全覆盖）")]
    env: Option<Vec<String>>,
    #[arg(long, help = "新的工作目录")]
    pwd: Option<String>,
    #[arg(long, value_name = "inherit|isolated", help = "环境变量模式")]
    env_mode: Option<String>,
}

#[derive(Debug, Args)]
struct TemplateDeleteArgs {
    #[arg(long, required = true, help = "Agent 名称或 ID")]
    agent: String,
    #[arg(long, required = true, help = "模板名称")]
    name: String,
}

#[derive(Debug, Args)]
struct TemplateReorderArgs {
    /// 模板 ID 列表
    #[arg(required = true, num_args = 1..)]
    ids: Vec<String>,
}

#[derive(Debug, Args)]
struct McpHubArgs {
    #[command(subcommand)]
    command: Option<McpHubCommand>,
}

#[derive(Debug, Subcommand)]
enum McpHubCommand {
    /// 列出 hub 条目与各 Agent 同步状态（env/headers 仅显示键名）
    List(McpHubListArgs),
    /// 新增或更新 hub 条目
    Add(McpHubAddArgs),
    /// 从 hub 移除条目（Agent 侧回收在下一次 sync 执行）
    Rm(McpHubRmArgs),
    /// 逐 server × Agent 展示三方差异
    Diff(McpHubJsonArgs),
    /// 将 hub 条目扇出同步到目标 Agent
    Sync(McpHubSyncArgs),
    /// 收集各 Agent 已注册的原生 MCP 条目导入 hub（只写 ~/.loom，不反写 Agent）
    Collect(McpHubJsonArgs),
    /// 对中转站条目执行握手测活（展开 $LOOM 引用后发起 initialize）
    Probe(McpHubProbeArgs),
    /// 搜索 MCP 商店目录（内置精选 / GitHub / Official / 自定义 Registry）
    Search(McpHubSearchArgs),
}

#[derive(Debug, Args)]
struct McpHubListArgs {
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct McpHubJsonArgs {
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct McpHubAddArgs {
    /// hub 条目名称
    name: String,
    #[arg(long, help = "stdio 命令行（字符串，与 --url 二选一）")]
    command: Option<String>,
    #[arg(long, action = clap::ArgAction::Append, num_args = 1, allow_hyphen_values = true, help = "命令参数（可多次，允许 -y 等连字符值）")]
    arg: Vec<String>,
    #[arg(long, help = "http/sse 端点（与 --command 二选一）")]
    url: Option<String>,
    #[arg(long, value_name = "stdio|http|sse", help = "传输类型（缺省按 command/url 推断）")]
    transport: Option<String>,
    #[arg(long, action = clap::ArgAction::Append, value_name = "KEY=VALUE", help = "环境变量（可多次；值 $LOOM:KEY 引用全局变量）")]
    env: Vec<String>,
    #[arg(long, action = clap::ArgAction::Append, value_name = "KEY=VALUE", help = "请求头（可多次；值 $LOOM:KEY 引用全局变量）")]
    header: Vec<String>,
    #[arg(long, action = clap::ArgAction::Append, value_name = "AGENT", help = "目标 Agent（可多次或逗号分隔；all 表示全部，缺省 all）")]
    target: Vec<String>,
    #[arg(long, help = "创建为停用状态（不参与投递）")]
    disabled: bool,
}

#[derive(Debug, Args)]
struct McpHubRmArgs {
    /// hub 条目名称
    name: String,
}

#[derive(Debug, Args)]
struct McpHubSyncArgs {
    #[arg(long, help = "强制覆盖 Agent 侧漂移/冲突条目")]
    force: bool,
    #[arg(long, help = "仅同步指定 Agent")]
    agent: Option<String>,
    #[arg(long, help = "仅同步指定中转站条目")]
    server: Option<String>,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct McpHubProbeArgs {
    /// hub 条目名称
    name: String,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct McpHubSearchArgs {
    /// 搜索关键字（可选）
    query: Option<String>,
    #[arg(long, default_value = "curated", value_name = "curated|github|official|custom", help = "商店数据源")]
    source: String,
    #[arg(long, value_name = "URL", help = "自定义 Registry 基地址（仅 --source custom 时使用）")]
    url: Option<String>,
    #[arg(long, help = "返回条目上限")]
    limit: Option<u32>,
    #[arg(long, help = "分页游标")]
    cursor: Option<String>,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct SkillHubArgs {
    #[command(subcommand)]
    command: Option<SkillHubCommand>,
}

#[derive(Debug, Subcommand)]
enum SkillHubCommand {
    /// 列出 Skill 中转站条目与各 Agent 同步状态
    List(McpHubJsonArgs),
    /// 新增或更新 Skill 中转站条目
    Add(SkillHubAddArgs),
    /// 从 Skill 中转站移除条目（Agent 侧回收在下一次 sync 执行）
    Rm(McpHubRmArgs),
    /// 逐 Skill × Agent 展示三方差异
    Diff(McpHubJsonArgs),
    /// 将 Skill 中转站条目扇出同步到目标 Agent
    Sync(SkillHubSyncArgs),
    /// 收集各 Agent 已启用的原生 Skill 导入中转站（只写 ~/.loom，不反写 Agent）
    Collect(McpHubJsonArgs),
    /// 批量设置或清空 Skill 的自定义分组
    Group(SkillHubGroupArgs),
    /// 重命名或解散 Skill 自定义分组
    GroupRename(SkillHubGroupRenameArgs),
    /// 批量启用 Skill（按名称列表或 --group 整组）
    Enable(SkillHubEnableArgs),
    /// 批量停用 Skill（按名称列表或 --group 整组）
    Disable(SkillHubEnableArgs),
}

#[derive(Debug, Args)]
struct SkillHubAddArgs {
    /// Skill 名称（目录名）
    name: String,
    #[arg(long, help = "Skill 描述（写入 SKILL.md frontmatter）")]
    description: Option<String>,
    #[arg(long, help = "Skill 正文 Markdown（写入 SKILL.md 正文）")]
    body: Option<String>,
    #[arg(long, help = "从已有 Skill 目录完整复制导入（含 references/scripts 等）")]
    from: Option<PathBuf>,
    #[arg(long, action = clap::ArgAction::Append, value_name = "AGENT", help = "目标 Agent（可多次或逗号分隔；all 表示全部，缺省 all）")]
    target: Vec<String>,
    #[arg(long, help = "创建为停用状态（不参与投递）")]
    disabled: bool,
    #[arg(long, help = "所属自定义分组名称（可选）")]
    group: Option<String>,
}

#[derive(Debug, Args)]
struct SkillHubGroupArgs {
    /// Skill 名称列表
    #[arg(required = true)]
    names: Vec<String>,
    #[arg(long, help = "设置目标分组名称（缺省或 --clear 表示清空分组）")]
    set: Option<String>,
    #[arg(long, help = "移出自定义分组（设为未分组）")]
    clear: bool,
}

#[derive(Debug, Args)]
struct SkillHubGroupRenameArgs {
    /// 原分组名称
    old_group: String,
    #[arg(long, help = "新分组名称")]
    to: Option<String>,
    #[arg(long, help = "解散该分组（组内 Skill 设为未分组）")]
    dissolve: bool,
}

#[derive(Debug, Args)]
struct SkillHubEnableArgs {
    /// Skill 名称列表（与 --group 至少指定其一）
    names: Vec<String>,
    #[arg(long, help = "按自定义分组整组操作")]
    group: Option<String>,
}

#[derive(Debug, Args)]
struct SkillHubSyncArgs {
    #[arg(long, help = "强制覆盖 Agent 侧漂移/冲突目录")]
    force: bool,
    #[arg(long, help = "仅同步指定 Agent")]
    agent: Option<String>,
    #[arg(long, help = "仅同步指定 Skill 名称")]
    skill: Option<String>,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct PluginHubArgs {
    #[command(subcommand)]
    command: Option<PluginHubCommand>,
}

#[derive(Debug, Subcommand)]
enum PluginHubCommand {
    /// 列出 Plugin 中转站条目与各 Agent 聚合扇出状态
    List(McpHubJsonArgs),
    /// 组合已有 MCP 与 Skill 创建或更新 Plugin
    Add(PluginHubAddArgs),
    /// 导入本地 Plugin 目录（兼容 plugin.json / .mcp.json / skills/）
    Import(PluginHubImportArgs),
    /// 从 Plugin 中转站移除插件
    Rm(PluginHubRmArgs),
    /// 逐 Plugin × Agent 展示聚合扇出差异
    Diff(McpHubJsonArgs),
    /// 将 Plugin 关联的 MCP 与 Skill 成套扇出同步到目标 Agent
    Sync(PluginHubSyncArgs),
}

#[derive(Debug, Args)]
struct PluginHubAddArgs {
    /// Plugin 名称
    name: String,
    #[arg(long, action = clap::ArgAction::Append, value_name = "MCP", help = "关联的 MCP 名称（可多次或逗号分隔）")]
    mcp: Vec<String>,
    #[arg(long, action = clap::ArgAction::Append, value_name = "SKILL", help = "关联的 Skill 名称（可多次或逗号分隔）")]
    skill: Vec<String>,
    #[arg(long, help = "Plugin 简短描述")]
    description: Option<String>,
    #[arg(long, help = "Plugin 版本号")]
    version: Option<String>,
    #[arg(long, action = clap::ArgAction::Append, value_name = "AGENT", help = "目标 Agent（可多次或逗号分隔；all 表示全部，缺省 all）")]
    target: Vec<String>,
    #[arg(long, help = "创建为停用状态（不参与投递）")]
    disabled: bool,
}

#[derive(Debug, Args)]
struct PluginHubImportArgs {
    /// 本地 Plugin 目录路径
    dir: PathBuf,
    #[arg(long, help = "覆盖插件名称（缺省读取 manifest 或目录名）")]
    name: Option<String>,
    #[arg(long, action = clap::ArgAction::Append, value_name = "AGENT", help = "目标 Agent（可多次或逗号分隔；all 表示全部，缺省 all）")]
    target: Vec<String>,
    #[arg(long, help = "导入为停用状态")]
    disabled: bool,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct PluginHubRmArgs {
    /// Plugin 名称
    name: String,
    #[arg(long, help = "同时移除不再被其他插件引用的独占 MCP 与 Skill")]
    purge_exclusive: bool,
}

#[derive(Debug, Args)]
struct PluginHubSyncArgs {
    #[arg(long, help = "强制覆盖 Agent 侧漂移/冲突条目")]
    force: bool,
    #[arg(long, help = "仅同步指定 Agent")]
    agent: Option<String>,
    #[arg(long, help = "仅同步指定 Plugin 名称")]
    plugin: Option<String>,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct AutomationArgs {
    #[command(subcommand)]
    command: Option<AutomationCommand>,
}

#[derive(Debug, Subcommand)]
enum AutomationCommand {
    /// 列出全部自动化规则与最近状态
    List(McpHubJsonArgs),
    /// 查看单条自动化规则与解析后命令预览
    Show(AutomationTargetArgs),
    /// 创建自动化规则（默认暂停，待核对或试跑后开启）
    Create(AutomationCreateArgs),
    /// 更新已有自动化规则
    Update(AutomationUpdateArgs),
    /// 删除自动化规则
    Rm(AutomationRmArgs),
    /// 启用指定规则
    Enable(AutomationTargetArgs),
    /// 停用指定规则
    Disable(AutomationTargetArgs),
    /// 全局暂停调度
    PauseAll(McpHubJsonArgs),
    /// 全局恢复调度
    ResumeAll(McpHubJsonArgs),
    /// 立即同步执行一次指定规则
    Run(AutomationRunArgs),
    /// 查看指定规则的运行历史
    Runs(AutomationTargetArgs),
    /// 读取指定规则最新或特定次运行的交付产物与日志
    Artifact(AutomationArtifactArgs),
}

#[derive(Debug, Args)]
struct AutomationTargetArgs {
    /// 自动化规则 ID 或名称
    target: String,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct AutomationCreateArgs {
    #[arg(long, help = "可选自定义 ID（仅限字母/数字/连字符/下划线）")]
    id: Option<String>,
    #[arg(long, help = "自动化规则名称")]
    name: String,
    #[arg(long, help = "可选描述")]
    description: Option<String>,
    #[arg(long, help = "绑定的项目 ID 或名称")]
    project: String,
    #[arg(long, help = "绑定的模板 ID 或名称")]
    template: String,
    #[arg(long, default_value = "agent_prompt", help = "执行模式: agent_prompt | command")]
    mode: String,
    #[arg(long, alias = "command", help = "无头提示词或纯脚本命令")]
    prompt: String,
    #[arg(long, help = "5 段 Cron 表达式或 @hourly/@daily/@weekly/@monthly")]
    cron: String,
    #[arg(long, default_value = "Local", help = "时区（如 Local / UTC / Asia/Shanghai / +08:00）")]
    timezone: String,
    #[arg(long, default_value_t = 600, help = "超时时间（秒）")]
    timeout: u64,
    #[arg(long, default_value = "skip", help = "并发冲突策略: skip | replace")]
    conflict: String,
    #[arg(long, default_value_t = false, help = "创建后立即启用（默认暂停供复核）")]
    enable: bool,
    #[arg(long, help = "禁用成功通知（仅失败/超时/拦截通知）")]
    no_success_notify: bool,
    #[arg(long, default_value_t = 20, help = "保留最近运行记录与产物数量")]
    retain: usize,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct AutomationUpdateArgs {
    /// 自动化规则 ID 或名称
    target: String,
    #[arg(long)]
    name: Option<String>,
    #[arg(long)]
    description: Option<String>,
    #[arg(long)]
    project: Option<String>,
    #[arg(long)]
    template: Option<String>,
    #[arg(long)]
    mode: Option<String>,
    #[arg(long, alias = "command")]
    prompt: Option<String>,
    #[arg(long)]
    cron: Option<String>,
    #[arg(long)]
    timezone: Option<String>,
    #[arg(long)]
    timeout: Option<u64>,
    #[arg(long)]
    conflict: Option<String>,
    #[arg(long)]
    notify_on_success: Option<bool>,
    #[arg(long)]
    retain: Option<usize>,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct AutomationRmArgs {
    /// 自动化规则 ID 或名称
    target: String,
    #[arg(long, help = "同时删除运行历史与产物目录")]
    purge_runs: bool,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct AutomationRunArgs {
    /// 自动化规则 ID 或名称
    target: String,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
struct AutomationArtifactArgs {
    /// 自动化规则 ID 或名称
    target: String,
    #[arg(long, help = "可选运行 ID（默认读取最新一次）")]
    run_id: Option<String>,
    #[arg(long, help = "输出 JSON 格式")]
    json: bool,
}

#[derive(Debug, Args)]
#[cfg(debug_assertions)]
struct MockRunArgs {
    #[arg(last = true, num_args = 0.., allow_hyphen_values = true)]
    args: Vec<String>,
}

#[derive(Debug)]
enum CliError {
    Storage(StorageError),
    Io(std::io::Error),
    UnknownTool(String),
    ToolExecFailed(String),
    InvalidInput(String),
}

impl std::fmt::Display for CliError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CliError::Storage(e) => write!(f, "{}", e),
            CliError::Io(e) => write!(f, "IO error: {}", e),
            CliError::UnknownTool(name) => {
                write!(f, "Unknown command '{}'. Try `loom list` or `loom --help`.", name)
            }
            CliError::ToolExecFailed(msg) => write!(f, "{}", msg),
            CliError::InvalidInput(msg) => write!(f, "Invalid input: {}", msg),
        }
    }
}

impl Error for CliError {}
impl From<StorageError> for CliError {
    fn from(e: StorageError) -> Self {
        CliError::Storage(e)
    }
}
impl From<std::io::Error> for CliError {
    fn from(e: std::io::Error) -> Self {
        CliError::Io(e)
    }
}

fn print_tool_table(tools: &[&CliTool]) {
    println!("{:<20} {:<50} {:<10} {:<15}", "Name", "Path", "Version", "Category");
    println!("{}", "-".repeat(100));
    for t in tools {
        let cat = t.category_id.as_deref().unwrap_or("None");
        println!("{:<20} {:<50} {:<10} {:<15}", t.name, t.path.display(), t.version, cat);
    }
}

fn print_help_text() {
    println!("{}", Cli::command().render_help());
}

fn list_tools(args: &ListArgs) -> Result<(), CliError> {
    let format_json = args.json || args.format.as_deref() == Some("json");
    if let Some(f) = &args.format {
        if f != "json" && f != "table" {
            return Err(CliError::InvalidInput(format!(
                "invalid format '{}'. Use 'table' or 'json'",
                f
            )));
        }
    }
    let tools = get_cli_tools()?;
    if format_json {
        println!("{}", serde_json::to_string_pretty(&tools).unwrap());
    } else {
        let refs: Vec<&CliTool> = tools.iter().collect();
        print_tool_table(&refs);
    }
    Ok(())
}

fn search_tools(args: &SearchArgs) -> Result<(), CliError> {
    let tools = get_cli_tools()?;
    let query_lower = args.query.to_lowercase();
    let matches: Vec<&CliTool> = tools
        .iter()
        .filter(|t| {
            t.name.to_lowercase().contains(&query_lower)
                || t.path.to_string_lossy().to_lowercase().contains(&query_lower)
        })
        .collect();
    if args.json {
        println!("{}", serde_json::to_string_pretty(&matches).unwrap());
    } else {
        print_tool_table(&matches);
    }
    Ok(())
}

fn cmd_tool(args: &ToolArgs) -> Result<(), CliError> {
    match &args.command {
        Some(ToolCommand::List(a)) => list_tools(a),
        Some(ToolCommand::Search(a)) => search_tools(a),
        None => {
            let default_list = ListArgs {
                json: false,
                format: None,
            };
            list_tools(&default_list)
        }
    }
}

fn cmd_project(args: &ProjectArgs) -> Result<(), CliError> {
    match &args.command {
        Some(ProjectCommand::List(a)) => project_list(a),
        Some(ProjectCommand::Add(a)) => project_add(a),
        Some(ProjectCommand::Delete(a)) => project_delete(a),
        Some(ProjectCommand::Reorder(a)) => project_reorder(a),
        None => {
            let default_list = ProjectListArgs { json: false };
            project_list(&default_list)
        }
    }
}

fn project_list(args: &ProjectListArgs) -> Result<(), CliError> {
    let projects = get_projects()?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&projects).unwrap());
    } else {
        println!("{:<36} {:<24} {:<40}", "ID", "Name", "Root Path");
        println!("{}", "-".repeat(102));
        for p in projects {
            println!(
                "{:<36} {:<24} {:<40}",
                p.id,
                p.name,
                p.root_path.display()
            );
        }
    }
    Ok(())
}

fn project_add(args: &ProjectAddArgs) -> Result<(), CliError> {
    let project = create_project(args.name.clone(), args.root_path.clone())?;
    println!("Project created: {} (id={})", project.name, project.id);
    println!("{}", serde_json::to_string_pretty(&project).unwrap());
    Ok(())
}

fn project_delete(args: &ProjectDeleteArgs) -> Result<(), CliError> {
    let projects = get_projects()?;
    let target_id = if let Some(p) = projects.iter().find(|p| p.id == args.id_or_name) {
        p.id.clone()
    } else if let Some(p) = projects.iter().find(|p| p.name == args.id_or_name) {
        p.id.clone()
    } else {
        args.id_or_name.clone()
    };
    delete_project(target_id)?;
    println!("Project '{}' deleted", args.id_or_name);
    Ok(())
}

fn project_reorder(args: &ProjectReorderArgs) -> Result<(), CliError> {
    reorder_projects(args.ids.clone())?;
    println!("Projects reordered successfully");
    Ok(())
}

fn cmd_env(args: &EnvArgs) -> Result<(), CliError> {
    match &args.command {
        Some(EnvCommand::List(a)) => env_list(a),
        Some(EnvCommand::Set(a)) => env_set(a),
        Some(EnvCommand::Delete(a)) => env_delete(a),
        None => {
            let default_list = EnvListArgs { json: false };
            env_list(&default_list)
        }
    }
}

fn env_list(args: &EnvListArgs) -> Result<(), CliError> {
    let env_vars = get_global_env_vars()?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&env_vars).unwrap());
    } else {
        println!("{:<36} {:<24} {:<30} {:<20}", "ID", "Key", "Value", "Description");
        println!("{}", "-".repeat(112));
        for ev in env_vars {
            println!(
                "{:<36} {:<24} {:<30} {:<20}",
                ev.id, ev.key, ev.value, ev.description
            );
        }
    }
    Ok(())
}

fn env_set(args: &EnvSetArgs) -> Result<(), CliError> {
    let env_vars = get_global_env_vars()?;
    let desc = args.description.clone().unwrap_or_default();
    if let Some(existing) = env_vars.iter().find(|ev| ev.key == args.key) {
        let updated = update_global_env_var(
            existing.id.clone(),
            args.key.clone(),
            args.value.clone(),
            desc,
        )?;
        println!("Environment variable updated: {}={}", updated.key, updated.value);
        println!("{}", serde_json::to_string_pretty(&updated).unwrap());
    } else {
        let created = create_global_env_var(args.key.clone(), args.value.clone(), desc)?;
        println!("Environment variable created: {}={}", created.key, created.value);
        println!("{}", serde_json::to_string_pretty(&created).unwrap());
    }
    Ok(())
}

fn env_delete(args: &EnvDeleteArgs) -> Result<(), CliError> {
    let env_vars = get_global_env_vars()?;
    let target_id = if let Some(ev) = env_vars.iter().find(|ev| ev.id == args.id_or_key) {
        ev.id.clone()
    } else if let Some(ev) = env_vars.iter().find(|ev| ev.key == args.id_or_key) {
        ev.id.clone()
    } else {
        args.id_or_key.clone()
    };
    delete_global_env_var(target_id)?;
    println!("Environment variable '{}' deleted", args.id_or_key);
    Ok(())
}

fn cmd_template(args: &TemplateArgs) -> Result<(), CliError> {
    match &args.command {
        Some(TemplateCommand::List(a)) => template_list(a),
        Some(TemplateCommand::Add(a)) => template_add(a),
        Some(TemplateCommand::Edit(a)) => template_edit(a),
        Some(TemplateCommand::Delete(a)) => template_delete(a),
        Some(TemplateCommand::Reorder(a)) => template_reorder(a),
        None => {
            eprintln!("Error: subcommand required (list/add/edit/delete/reorder)");
            eprintln!("Try 'loom template --help' for more information.");
            Ok(())
        }
    }
}

fn template_list(args: &TemplateListArgs) -> Result<(), CliError> {
    let templates = match &args.agent {
        Some(a) => get_templates_for_cli(&resolve_cli_id(a)?)?,
        None => get_templates()?,
    };
    if args.json {
        println!("{}", serde_json::to_string_pretty(&templates).unwrap());
    } else {
        println!("{:<24} {:<30} {:<16} {:<20}", "ID", "Name", "CLI ID", "Args");
        println!("{}", "-".repeat(92));
        for t in templates {
            println!(
                "{:<24} {:<30} {:<16} {:<20}",
                t.id, t.name, t.cli_id, t.args.join(" ")
            );
        }
    }
    Ok(())
}

fn template_add(args: &TemplateAddArgs) -> Result<(), CliError> {
    let cli_id = resolve_cli_id(&args.agent)?;
    let mut env: HashMap<String, String> = HashMap::new();
    for kv in &args.env {
        match kv.split_once('=') {
            Some((k, v)) => {
                env.insert(k.to_string(), v.to_string());
            }
            None => {
                return Err(CliError::InvalidInput(format!(
                    "--env expects KEY=VALUE, got '{}'",
                    kv
                )));
            }
        }
    }
    let tpl = create_template(
        cli_id,
        args.name.clone(),
        args.arg.clone(),
        env,
        vec![],
        args.pwd.clone(),
        args.env_mode.clone(),
    )?;
    println!("Template created: {} (id={})", tpl.name, tpl.id);
    println!("{}", serde_json::to_string_pretty(&tpl).unwrap());
    Ok(())
}

fn template_edit(args: &TemplateEditArgs) -> Result<(), CliError> {
    let templates = get_templates()?;
    let existing = templates
        .into_iter()
        .find(|t| t.id == args.id)
        .ok_or_else(|| StorageError::TemplateNotFound(args.id.clone()))?;

    let name = args.name.clone().unwrap_or(existing.name);
    let new_args = args.arg.clone().unwrap_or(existing.args);

    let env = if let Some(env_pairs) = &args.env {
        let mut parsed_env: HashMap<String, String> = HashMap::new();
        for kv in env_pairs {
            match kv.split_once('=') {
                Some((k, v)) => {
                    parsed_env.insert(k.to_string(), v.to_string());
                }
                None => {
                    return Err(CliError::InvalidInput(format!(
                        "--env expects KEY=VALUE, got '{}'",
                        kv
                    )));
                }
            }
        }
        parsed_env
    } else {
        existing.env
    };

    let pwd = if args.pwd.is_some() {
        args.pwd.clone()
    } else {
        existing.pwd.map(|p| p.to_string_lossy().to_string())
    };

    let env_mode = if args.env_mode.is_some() {
        args.env_mode.clone()
    } else {
        existing.env_mode
    };

    let updated = update_template(
        args.id.clone(),
        name,
        new_args,
        env,
        existing.env_var_ids,
        pwd,
        env_mode,
    )?;

    println!("Template updated: {} (id={})", updated.name, updated.id);
    println!("{}", serde_json::to_string_pretty(&updated).unwrap());
    Ok(())
}

fn template_delete(args: &TemplateDeleteArgs) -> Result<(), CliError> {
    let cli_id = resolve_cli_id(&args.agent)?;
    delete_template_by_name(&cli_id, &args.name)?;
    println!(
        "Template '{}' deleted for agent '{}'",
        args.name, args.agent
    );
    Ok(())
}

fn template_reorder(args: &TemplateReorderArgs) -> Result<(), CliError> {
    reorder_templates(args.ids.clone())?;
    println!("Templates reordered successfully");
    Ok(())
}

fn exec_tool(
    tool: &CliTool,
    default_args: &[String],
    extra_args: &[String],
) -> Result<i32, CliError> {
    let mut cmd = process::Command::new(&tool.path);
    cmd.args(default_args);
    cmd.args(extra_args);
    for (k, v) in &tool.custom_env {
        cmd.env(k, v);
    }
    cmd.stdin(process::Stdio::inherit());
    cmd.stdout(process::Stdio::inherit());
    cmd.stderr(process::Stdio::inherit());
    let status = cmd
        .status()
        .map_err(|e| CliError::ToolExecFailed(format!("Failed to execute '{}': {}", tool.path.display(), e)))?;
    Ok(status.code().unwrap_or(1))
}

fn try_run_tool(name: &str, extra_args: &[String]) -> Result<i32, CliError> {
    let tools = get_cli_tools()?;
    if let Some(tool) = tools.iter().find(|t| t.alias.as_deref() == Some(name)) {
        return exec_tool(tool, &tool.custom_args, extra_args);
    }
    if let Some(tool) = tools.iter().find(|t| t.name == name) {
        return exec_tool(tool, &[], extra_args);
    }
    Err(CliError::UnknownTool(name.to_string()))
}

#[allow(dead_code)]
fn resolve_cli_id(name_or_id: &str) -> Result<String, CliError> {
    let tools = get_cli_tools()?;
    if let Some(tool) = tools.iter().find(|t| t.id == name_or_id) {
        return Ok(tool.id.clone());
    }
    if let Some(tool) = tools.iter().find(|t| t.alias.as_deref() == Some(name_or_id)) {
        return Ok(tool.id.clone());
    }
    if let Some(tool) = tools.iter().find(|t| t.name.eq_ignore_ascii_case(name_or_id)) {
        return Ok(tool.id.clone());
    }
    Err(CliError::UnknownTool(name_or_id.to_string()))
}

#[allow(dead_code)]
fn resolve_tool(name: &str) -> Result<CliTool, CliError> {
    let tools = get_cli_tools()?;
    if let Some(tool) = tools.iter().find(|t| t.alias.as_deref() == Some(name)) {
        return Ok(tool.clone());
    }
    if let Some(tool) = tools.iter().find(|t| t.name == name) {
        return Ok(tool.clone());
    }
    Err(CliError::UnknownTool(name.to_string()))
}

#[cfg(debug_assertions)]
fn cmd_mock_run(args: &MockRunArgs) -> Result<i32, CliError> {
    let mut i = 0;
    while i < args.args.len() {
        match args.args[i].as_str() {
            "--print-env" => {
                if i + 1 >= args.args.len() {
                    return Err(CliError::InvalidInput("--print-env requires a name".into()));
                }
                let val = env::var(&args.args[i + 1]).unwrap_or_default();
                println!("{}", val);
                i += 2;
            }
            "--stdout" => {
                if i + 1 >= args.args.len() {
                    return Err(CliError::InvalidInput("--stdout requires text".into()));
                }
                println!("{}", args.args[i + 1]);
                i += 2;
            }
            "--stderr" => {
                if i + 1 >= args.args.len() {
                    return Err(CliError::InvalidInput("--stderr requires text".into()));
                }
                eprintln!("{}", args.args[i + 1]);
                i += 2;
            }
            "--stdout-loop" => {
                if i + 1 >= args.args.len() {
                    return Err(CliError::InvalidInput("--stdout-loop requires a count".into()));
                }
                let count: usize = args.args[i + 1].parse().unwrap_or(0);
                for line_num in 0..count {
                    println!("Line {}", line_num);
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                i += 2;
            }
            "--sleep" => {
                if i + 1 >= args.args.len() {
                    return Err(CliError::InvalidInput("--sleep requires milliseconds".into()));
                }
                let ms: u64 = args.args[i + 1].parse().unwrap_or(0);
                std::thread::sleep(std::time::Duration::from_millis(ms));
                i += 2;
            }
            "--exit" => {
                if i + 1 >= args.args.len() {
                    return Err(CliError::InvalidInput("--exit requires a code".into()));
                }
                let code: i32 = args.args[i + 1].parse().unwrap_or(0);
                return Ok(code);
            }
            "--spawn-child" => {
                let self_exe = env::current_exe().unwrap_or_else(|_| PathBuf::from("loom"));
                let mut cmd = process::Command::new(self_exe);
                cmd.arg("mock-run");
                for a in &args.args[i + 1..] {
                    cmd.arg(a);
                }
                let mut child = cmd.spawn().map_err(|e| {
                    CliError::ToolExecFailed(format!("failed to spawn child: {}", e))
                })?;
                let _ = child.wait();
                return Ok(0);
            }
            _ => {
                return Err(CliError::InvalidInput(format!(
                    "unknown mock-run option '{}'",
                    args.args[i]
                )));
            }
        }
    }
    Ok(0)
}

// ---------------------------------------------------------------------------
// mcp-hub: MCP 中转站（spec 091-087d）
// ---------------------------------------------------------------------------

fn cmd_mcp_hub(args: &McpHubArgs) -> Result<(), CliError> {
    match args.command.as_ref() {
        Some(McpHubCommand::List(a)) => mcp_hub_list(a),
        Some(McpHubCommand::Add(a)) => mcp_hub_add(a),
        Some(McpHubCommand::Rm(a)) => mcp_hub_rm(a),
        Some(McpHubCommand::Diff(a)) => mcp_hub_diff(a),
        Some(McpHubCommand::Sync(a)) => mcp_hub_sync(a),
        Some(McpHubCommand::Collect(a)) => mcp_hub_collect(a),
        Some(McpHubCommand::Probe(a)) => mcp_hub_probe(a),
        Some(McpHubCommand::Search(a)) => mcp_hub_search(a),
        None => Err(CliError::InvalidInput(
            "usage: loom mcp-hub <list|add|rm|diff|sync|collect|probe|search>".into(),
        )),
    }
}

fn parse_kv_items(items: &[String]) -> Result<std::collections::BTreeMap<String, String>, CliError> {
    let mut map = std::collections::BTreeMap::new();
    for item in items {
        let (k, v) = item
            .split_once('=')
            .ok_or_else(|| CliError::InvalidInput(format!("expected KEY=VALUE, got '{}'", item)))?;
        if k.trim().is_empty() {
            return Err(CliError::InvalidInput(format!("empty key in '{}'", item)));
        }
        map.insert(k.trim().to_string(), v.to_string());
    }
    Ok(map)
}

fn mcp_hub_add(args: &McpHubAddArgs) -> Result<(), CliError> {
    let has_command = args.command.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_some();
    let has_url = args.url.as_deref().map(str::trim).filter(|s| !s.is_empty()).is_some();
    if has_command == has_url {
        return Err(CliError::InvalidInput("exactly one of --command or --url is required".into()));
    }
    let transport = match args.transport.as_deref().map(|t| t.trim().to_ascii_lowercase()) {
        Some(t) if matches!(t.as_str(), "stdio" | "http" | "sse") => {
            if t == "stdio" && !has_command {
                return Err(CliError::InvalidInput("transport stdio requires --command".into()));
            }
            if t != "stdio" && !has_url {
                return Err(CliError::InvalidInput("http/sse transport requires --url".into()));
            }
            t
        }
        Some(t) => return Err(CliError::InvalidInput(format!("invalid transport '{}'", t))),
        None => {
            if has_command {
                "stdio".to_string()
            } else {
                "http".to_string()
            }
        }
    };
    let server = HubServer {
        transport,
        command: args.command.clone(),
        args: args.arg.clone(),
        env: parse_kv_items(&args.env)?,
        url: args.url.clone(),
        headers: parse_kv_items(&args.header)?,
        enabled: !args.disabled,
        targets: {
            let targets: Vec<String> = args
                .target
                .iter()
                .flat_map(|t| t.split(','))
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            if targets.is_empty() {
                vec!["all".to_string()]
            } else {
                targets
            }
        },
    };
    mcp_hub::hub_upsert_server(&args.name, server).map_err(CliError::ToolExecFailed)?;
    println!("Hub entry '{}' saved (run `loom mcp-hub sync` to fan out)", args.name.trim());
    Ok(())
}

fn mcp_hub_rm(args: &McpHubRmArgs) -> Result<(), CliError> {
    let removed = mcp_hub::hub_delete_server(&args.name).map_err(CliError::ToolExecFailed)?;
    if !removed {
        return Err(CliError::InvalidInput(format!("hub entry not found: {}", args.name)));
    }
    println!("Hub entry '{}' removed (run `loom mcp-hub sync` to reclaim agent-side copies)", args.name.trim());
    Ok(())
}

fn mcp_hub_list(args: &McpHubListArgs) -> Result<(), CliError> {
    let overview = mcp_hub::hub_overview().map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&overview).unwrap());
        return Ok(());
    }
    println!("Hub file: {}", overview.hub_file);
    if overview.servers.is_empty() {
        println!("(empty)");
        return Ok(());
    }
    println!("{:<20} {:<8} {:<24} {:<8} Sync", "Name", "Type", "Targets", "Enabled");
    println!("{}", "-".repeat(96));
    for s in &overview.servers {
        let sync = s
            .states
            .iter()
            .map(|st| format!("{}:{}", st.agent, st.state))
            .collect::<Vec<_>>()
            .join(" ");
        println!(
            "{:<20} {:<8} {:<24} {:<8} {}",
            s.name,
            if s.transport.is_empty() { "(deleted)" } else { &s.transport },
            s.targets.join(","),
            if s.enabled { "yes" } else { "no" },
            sync
        );
    }
    Ok(())
}

fn mcp_hub_diff(args: &McpHubJsonArgs) -> Result<(), CliError> {
    let diff = mcp_hub::hub_diff().map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&diff).unwrap());
        return Ok(());
    }
    let mut lines = 0usize;
    for entry in &diff {
        for st in &entry.states {
            if st.state == "synced" {
                continue;
            }
            let detail = if st.detail.is_empty() { String::new() } else { format!(" — {}", st.detail) };
            println!("{} → {}: {}{}", entry.name, st.agent, st.state, detail);
            lines += 1;
        }
    }
    if lines == 0 {
        println!("All hub entries are in sync.");
    }
    Ok(())
}

fn mcp_hub_sync(args: &McpHubSyncArgs) -> Result<(), CliError> {
    let report = mcp_hub::hub_sync_filtered(args.agent.as_deref(), args.server.as_deref(), args.force)
        .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&report).unwrap());
    } else {
        for a in &report.actions {
            let detail = if a.detail.is_empty() { String::new() } else { format!(" — {}", a.detail) };
            println!("{} → {}: {}{}", a.server, a.agent, a.action, detail);
        }
        println!(
            "Sync done: {} written, {} removed, {} skipped, {} failed",
            report.written, report.removed, report.skipped, report.failed
        );
    }
    // 结构化退出码：0 全部落定 / 2 存在待人工处理的冲突或引用缺失 / 3 执行失败
    if report.failed > 0 {
        process::exit(3);
    }
    if report.skipped > 0 {
        process::exit(2);
    }
    Ok(())
}

fn mcp_hub_collect(args: &McpHubJsonArgs) -> Result<(), CliError> {
    let report = mcp_hub::hub_collect().map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&report).unwrap());
        return Ok(());
    }
    for name in &report.names {
        println!("imported: {}", name);
    }
    println!(
        "Collect done: {} imported, {} already in hub, {} disabled, {} name-conflict, {} unrecognized",
        report.imported, report.skipped_existing, report.skipped_disabled, report.conflicts, report.failed
    );
    if report.imported > 0 {
        println!("Run `loom mcp-hub sync` to align agent-side entries with the hub.");
    }
    Ok(())
}

fn mcp_hub_probe(args: &McpHubProbeArgs) -> Result<(), CliError> {
    let res = mcp_hub::hub_probe_server(&args.name).map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&res).unwrap());
    } else {
        let extra = if !res.detail.is_empty() {
            format!(" — {}", res.detail)
        } else if !res.code.is_empty() {
            format!(" — {}", res.code)
        } else {
            String::new()
        };
        println!("{}: {} ({}ms){}", res.name, res.state, res.latency_ms, extra);
    }
    if res.state != "alive" {
        process::exit(1);
    }
    Ok(())
}

fn mcp_hub_search(args: &McpHubSearchArgs) -> Result<(), CliError> {
    let page = mcp_registry::search_registry(
        &args.source,
        args.query.as_deref(),
        args.cursor.as_deref(),
        args.limit,
        args.url.as_deref(),
    )
    .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&page).unwrap());
        return Ok(());
    }
    println!(
        "Source: {} (runtimes: {})",
        page.source,
        if page.available_runtimes.is_empty() {
            "none".to_string()
        } else {
            page.available_runtimes.join(", ")
        }
    );
    if page.items.is_empty() {
        println!("(no results)");
        return Ok(());
    }
    println!(
        "{:<24} {:<12} {:<8} {:<18} Description",
        "Name", "Category", "Stars", "Runtime/Kind"
    );
    println!("{}", "-".repeat(104));
    for item in &page.items {
        let first_opt = item
            .install_options
            .first()
            .map(|o| o.label.as_str())
            .unwrap_or("-");
        let stars_label = item
            .stars
            .filter(|&s| s > 0)
            .map(format_compact_stars)
            .unwrap_or_else(|| "-".to_string());
        println!(
            "{:<24} {:<12} {:<8} {:<18} {}",
            item.suggested_name, item.category, stars_label, first_opt, item.description
        );
    }
    if let Some(cursor) = &page.next_cursor {
        println!("\nNext cursor: {}", cursor);
    }
    Ok(())
}

fn format_compact_stars(stars: u64) -> String {
    if stars >= 1_000_000 {
        let v = stars as f64 / 1_000_000.0;
        format!("{}m", format!("{v:.1}").trim_end_matches('0').trim_end_matches('.'))
    } else if stars >= 1_000 {
        let v = stars as f64 / 1_000.0;
        format!("{}k", format!("{v:.1}").trim_end_matches('0').trim_end_matches('.'))
    } else {
        stars.to_string()
    }
}

// ---------------------------------------------------------------------------
// skill-hub: Skill 中转站（spec 095-087h）
// ---------------------------------------------------------------------------

fn cmd_skill_hub(args: &SkillHubArgs) -> Result<(), CliError> {
    match args.command.as_ref() {
        Some(SkillHubCommand::List(a)) => skill_hub_list(a),
        Some(SkillHubCommand::Add(a)) => skill_hub_add(a),
        Some(SkillHubCommand::Rm(a)) => skill_hub_rm(a),
        Some(SkillHubCommand::Diff(a)) => skill_hub_diff(a),
        Some(SkillHubCommand::Sync(a)) => skill_hub_sync(a),
        Some(SkillHubCommand::Collect(a)) => skill_hub_collect(a),
        Some(SkillHubCommand::Group(a)) => skill_hub_group(a),
        Some(SkillHubCommand::GroupRename(a)) => skill_hub_group_rename(a),
        Some(SkillHubCommand::Enable(a)) => skill_hub_set_enabled(a, true),
        Some(SkillHubCommand::Disable(a)) => skill_hub_set_enabled(a, false),
        None => Err(CliError::InvalidInput(
            "usage: loom skill-hub <list|add|rm|diff|sync|collect|group|group-rename|enable|disable>".into(),
        )),
    }
}

fn parse_targets_flag(raw: &[String]) -> Vec<String> {
    let targets: Vec<String> = raw
        .iter()
        .flat_map(|t| t.split(','))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if targets.is_empty() {
        vec!["all".to_string()]
    } else {
        targets
    }
}

fn skill_hub_list(args: &McpHubJsonArgs) -> Result<(), CliError> {
    let overview = skill_hub::skill_hub_overview().map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&overview).unwrap());
        return Ok(());
    }
    println!("Skill hub dir: {}", overview.skills_dir);
    if overview.skills.is_empty() {
        println!("(empty)");
        return Ok(());
    }
    println!("{:<22} {:<14} {:<8} {:<24} {:<8} Sync", "Name", "Group", "Files", "Targets", "Enabled");
    println!("{}", "-".repeat(110));
    for s in &overview.skills {
        let sync = s
            .states
            .iter()
            .map(|st| format!("{}:{}", st.agent, st.state))
            .collect::<Vec<_>>()
            .join(" ");
        println!(
            "{:<22} {:<14} {:<8} {:<24} {:<8} {}",
            s.name,
            s.group.as_deref().unwrap_or("-"),
            if s.dir_path.is_empty() { "-".to_string() } else { s.file_count.to_string() },
            s.targets.join(","),
            if s.enabled { "yes" } else { "no" },
            sync
        );
    }
    Ok(())
}

fn skill_hub_add(args: &SkillHubAddArgs) -> Result<(), CliError> {
    let targets = parse_targets_flag(&args.target);
    let md_path = skill_hub::skill_hub_upsert(
        &args.name,
        args.description.as_deref(),
        args.body.as_deref(),
        args.from.as_deref(),
        targets,
        !args.disabled,
    )
    .map_err(CliError::ToolExecFailed)?;
    if let Some(group) = args.group.as_deref() {
        let resolved_name = std::path::Path::new(&md_path)
            .parent()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| args.name.trim().to_string());
        skill_hub::skill_hub_set_group(&[resolved_name], Some(group)).map_err(CliError::ToolExecFailed)?;
    }
    println!("Skill '{}' saved at {} (run `loom skill-hub sync` to fan out)", args.name.trim(), md_path);
    Ok(())
}

fn skill_hub_group(args: &SkillHubGroupArgs) -> Result<(), CliError> {
    let target_group = if args.clear {
        None
    } else {
        args.set.as_deref()
    };
    let updated = skill_hub::skill_hub_set_group(&args.names, target_group).map_err(CliError::ToolExecFailed)?;
    match target_group.map(str::trim).filter(|s| !s.is_empty()) {
        Some(g) => println!("Updated {} skill(s) into group '{}'.", updated, g),
        None => println!("Cleared group on {} skill(s).", updated),
    }
    Ok(())
}

fn skill_hub_group_rename(args: &SkillHubGroupRenameArgs) -> Result<(), CliError> {
    let next = if args.dissolve {
        None
    } else {
        args.to.as_deref()
    };
    if !args.dissolve && next.map(str::trim).unwrap_or("").is_empty() {
        return Err(CliError::InvalidInput(
            "specify --to <NEW_GROUP> or --dissolve".into(),
        ));
    }
    let updated = skill_hub::skill_hub_rename_group(&args.old_group, next)
        .map_err(CliError::ToolExecFailed)?;
    match next.map(str::trim).filter(|s| !s.is_empty()) {
        Some(g) => println!("Renamed group '{}' -> '{}' ({} skill(s) updated).", args.old_group.trim(), g, updated),
        None => println!("Dissolved group '{}' ({} skill(s) moved to ungrouped).", args.old_group.trim(), updated),
    }
    Ok(())
}

fn skill_hub_set_enabled(args: &SkillHubEnableArgs, enabled: bool) -> Result<(), CliError> {
    let mut target_names = args.names.clone();
    if let Some(group_name) = args.group.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let overview = skill_hub::skill_hub_overview().map_err(CliError::ToolExecFailed)?;
        for s in overview.skills {
            if s.group.as_deref() == Some(group_name) && !target_names.contains(&s.name) {
                target_names.push(s.name);
            }
        }
    }
    if target_names.is_empty() {
        return Err(CliError::InvalidInput(
            "provide skill names or --group <GROUP> matching at least one skill".into(),
        ));
    }
    let updated = skill_hub::skill_hub_set_enabled_batch(&target_names, enabled)
        .map_err(CliError::ToolExecFailed)?;
    println!(
        "{} {} skill(s) (updated {}, run `loom skill-hub sync` to take effect).",
        if enabled { "Enabled" } else { "Disabled" },
        target_names.len(),
        updated
    );
    Ok(())
}

fn skill_hub_rm(args: &McpHubRmArgs) -> Result<(), CliError> {
    let removed = skill_hub::skill_hub_delete(&args.name).map_err(CliError::ToolExecFailed)?;
    if !removed {
        return Err(CliError::InvalidInput(format!("skill hub entry not found: {}", args.name)));
    }
    println!("Skill '{}' removed (run `loom skill-hub sync` to reclaim agent-side copies)", args.name.trim());
    Ok(())
}

fn skill_hub_diff(args: &McpHubJsonArgs) -> Result<(), CliError> {
    let diff = skill_hub::skill_hub_diff().map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&diff).unwrap());
        return Ok(());
    }
    let mut lines = 0usize;
    for entry in &diff {
        for st in &entry.states {
            if st.state == "synced" {
                continue;
            }
            let detail = if st.detail.is_empty() { String::new() } else { format!(" — {}", st.detail) };
            println!("{} → {}: {}{}", entry.name, st.agent, st.state, detail);
            lines += 1;
        }
    }
    if lines == 0 {
        println!("All skill hub entries are in sync.");
    }
    Ok(())
}

fn skill_hub_sync(args: &SkillHubSyncArgs) -> Result<(), CliError> {
    let report = skill_hub::skill_hub_sync_filtered(args.agent.as_deref(), args.skill.as_deref(), args.force)
        .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&report).unwrap());
    } else {
        for a in &report.actions {
            let detail = if a.detail.is_empty() { String::new() } else { format!(" — {}", a.detail) };
            println!("{} → {}: {}{}", a.server, a.agent, a.action, detail);
        }
        println!(
            "Sync done: {} written, {} removed, {} skipped, {} failed",
            report.written, report.removed, report.skipped, report.failed
        );
    }
    if report.failed > 0 {
        process::exit(3);
    }
    if report.skipped > 0 {
        process::exit(2);
    }
    Ok(())
}

fn skill_hub_collect(args: &McpHubJsonArgs) -> Result<(), CliError> {
    let report = skill_hub::skill_hub_collect().map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&report).unwrap());
        return Ok(());
    }
    for name in &report.names {
        println!("imported: {}", name);
    }
    println!(
        "Collect done: {} imported, {} already in hub, {} disabled, {} name-conflict, {} unrecognized",
        report.imported, report.skipped_existing, report.skipped_disabled, report.conflicts, report.failed
    );
    if report.imported > 0 {
        println!("Run `loom skill-hub sync` to align agent-side skills with the hub.");
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// plugin-hub: Plugin 中转站（spec 107）
// ---------------------------------------------------------------------------

fn cmd_plugin_hub(args: &PluginHubArgs) -> Result<(), CliError> {
    match args.command.as_ref() {
        Some(PluginHubCommand::List(a)) => plugin_hub_list(a),
        Some(PluginHubCommand::Add(a)) => plugin_hub_add(a),
        Some(PluginHubCommand::Import(a)) => plugin_hub_import(a),
        Some(PluginHubCommand::Rm(a)) => plugin_hub_rm(a),
        Some(PluginHubCommand::Diff(a)) => plugin_hub_diff(a),
        Some(PluginHubCommand::Sync(a)) => plugin_hub_sync(a),
        None => Err(CliError::InvalidInput(
            "usage: loom plugin-hub <list|add|import|rm|diff|sync>".into(),
        )),
    }
}

fn parse_comma_list(raw: &[String]) -> Vec<String> {
    raw.iter()
        .flat_map(|t| t.split(','))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn plugin_hub_list(args: &McpHubJsonArgs) -> Result<(), CliError> {
    let overview = plugin_hub::plugin_hub_overview().map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&overview).unwrap());
        return Ok(());
    }
    println!("Plugin hub file: {}", overview.hub_file);
    if overview.plugins.is_empty() {
        println!("(empty)");
        return Ok(());
    }
    println!("{:<20} {:<16} {:<16} {:<16} {:<8} Sync", "Name", "MCPs", "Skills", "Targets", "Enabled");
    println!("{}", "-".repeat(104));
    for p in &overview.plugins {
        let sync = p
            .states
            .iter()
            .map(|st| format!("{}:{}", st.agent, st.state))
            .collect::<Vec<_>>()
            .join(" ");
        println!(
            "{:<20} {:<16} {:<16} {:<16} {:<8} {}",
            p.name,
            if p.mcps.is_empty() { "-".to_string() } else { p.mcps.join(",") },
            if p.skills.is_empty() { "-".to_string() } else { p.skills.join(",") },
            p.targets.join(","),
            if p.enabled { "yes" } else { "no" },
            sync
        );
    }
    Ok(())
}

fn plugin_hub_add(args: &PluginHubAddArgs) -> Result<(), CliError> {
    let plugin = HubPlugin {
        description: args.description.clone(),
        version: args.version.clone(),
        mcps: parse_comma_list(&args.mcp),
        skills: parse_comma_list(&args.skill),
        enabled: !args.disabled,
        targets: parse_targets_flag(&args.target),
    };
    plugin_hub::plugin_hub_upsert(&args.name, plugin).map_err(CliError::ToolExecFailed)?;
    println!(
        "Plugin '{}' saved (run `loom plugin-hub sync --plugin {}` to fan out)",
        args.name.trim(),
        args.name.trim()
    );
    Ok(())
}

fn plugin_hub_import(args: &PluginHubImportArgs) -> Result<(), CliError> {
    let targets = parse_targets_flag(&args.target);
    let report = plugin_hub::plugin_hub_import_dir(
        &args.dir,
        args.name.as_deref(),
        targets,
        !args.disabled,
    )
    .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&report).unwrap());
        return Ok(());
    }
    println!(
        "Plugin '{}' imported ({} MCPs, {} Skills; run `loom plugin-hub sync --plugin {}` to fan out)",
        report.name,
        report.imported_mcps.len(),
        report.imported_skills.len(),
        report.name
    );
    Ok(())
}

fn plugin_hub_rm(args: &PluginHubRmArgs) -> Result<(), CliError> {
    let report = plugin_hub::plugin_hub_delete(&args.name, args.purge_exclusive)
        .map_err(CliError::ToolExecFailed)?;
    if !report.removed {
        return Err(CliError::InvalidInput(format!("plugin hub entry not found: {}", args.name)));
    }
    if args.purge_exclusive {
        println!(
            "Plugin '{}' removed (purged {} MCPs, {} Skills; run `loom plugin-hub sync` to reclaim agent-side copies)",
            args.name.trim(),
            report.purged_mcps.len(),
            report.purged_skills.len()
        );
    } else {
        println!("Plugin '{}' dissolved (underlying MCPs & Skills preserved in hub)", args.name.trim());
    }
    Ok(())
}

fn plugin_hub_diff(args: &McpHubJsonArgs) -> Result<(), CliError> {
    let diff = plugin_hub::plugin_hub_diff().map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&diff).unwrap());
        return Ok(());
    }
    let mut lines = 0usize;
    for entry in &diff {
        for st in &entry.states {
            if st.state == "synced" || st.state == "clean" {
                continue;
            }
            let detail = if st.detail.is_empty() { String::new() } else { format!(" — {}", st.detail) };
            println!("{} → {}: {}{}", entry.name, st.agent, st.state, detail);
            lines += 1;
        }
    }
    if lines == 0 {
        println!("All plugin hub entries are in sync.");
    }
    Ok(())
}

fn plugin_hub_sync(args: &PluginHubSyncArgs) -> Result<(), CliError> {
    let report = plugin_hub::plugin_hub_sync_filtered(
        args.agent.as_deref(),
        args.plugin.as_deref(),
        args.force,
    )
    .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&report).unwrap());
    } else {
        for a in &report.mcp.actions {
            let detail = if a.detail.is_empty() { String::new() } else { format!(" — {}", a.detail) };
            println!("[MCP] {} → {}: {}{}", a.server, a.agent, a.action, detail);
        }
        for a in &report.skill.actions {
            let detail = if a.detail.is_empty() { String::new() } else { format!(" — {}", a.detail) };
            println!("[Skill] {} → {}: {}{}", a.server, a.agent, a.action, detail);
        }
        println!(
            "Sync done: {} written, {} removed, {} skipped, {} failed",
            report.written, report.removed, report.skipped, report.failed
        );
    }
    if report.failed > 0 {
        process::exit(3);
    }
    if report.skipped > 0 {
        process::exit(2);
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Automation Hub 命令（spec 086）
// ---------------------------------------------------------------------------

fn parse_automation_mode(raw: &str) -> Result<AutomationMode, CliError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "agent_prompt" | "agent-prompt" | "prompt" | "agent" => Ok(AutomationMode::AgentPrompt),
        "command" | "cmd" | "shell" => Ok(AutomationMode::Command),
        other => Err(CliError::InvalidInput(format!(
            "未知执行模式 '{}'（可选: agent_prompt | command）",
            other
        ))),
    }
}

fn parse_conflict_policy(raw: &str) -> Result<ConflictPolicy, CliError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "skip" => Ok(ConflictPolicy::Skip),
        "replace" => Ok(ConflictPolicy::Replace),
        other => Err(CliError::InvalidInput(format!(
            "未知冲突策略 '{}'（可选: skip | replace）",
            other
        ))),
    }
}

fn cmd_automation(args: &AutomationArgs) -> Result<(), CliError> {
    match args.command.as_ref() {
        Some(AutomationCommand::List(a)) => automation_list(a),
        Some(AutomationCommand::Show(a)) => automation_show(a),
        Some(AutomationCommand::Create(a)) => automation_create(a),
        Some(AutomationCommand::Update(a)) => automation_update(a),
        Some(AutomationCommand::Rm(a)) => automation_rm(a),
        Some(AutomationCommand::Enable(a)) => automation_toggle(a, true),
        Some(AutomationCommand::Disable(a)) => automation_toggle(a, false),
        Some(AutomationCommand::PauseAll(a)) => automation_set_global_paused(true, a.json),
        Some(AutomationCommand::ResumeAll(a)) => automation_set_global_paused(false, a.json),
        Some(AutomationCommand::Run(a)) => automation_run(a),
        Some(AutomationCommand::Runs(a)) => automation_runs(a),
        Some(AutomationCommand::Artifact(a)) => automation_artifact(a),
        None => Err(CliError::InvalidInput(
            "usage: loom automation <list|show|create|update|rm|enable|disable|pause-all|resume-all|run|runs|artifact>"
                .into(),
        )),
    }
}

fn automation_list(args: &McpHubJsonArgs) -> Result<(), CliError> {
    let overview = automation_hub::build_overview(&[]).map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&overview).unwrap());
        return Ok(());
    }
    println!(
        "Automations file: {} (global_paused={})",
        overview.hub_file, overview.global_paused
    );
    if overview.rules.is_empty() {
        println!("(empty)");
        return Ok(());
    }
    println!(
        "{:<22} {:<8} {:<16} {:<18} {:<16} Last",
        "ID", "Enabled", "Project", "Template", "Cron"
    );
    println!("{}", "-".repeat(100));
    for r in &overview.rules {
        let last = r
            .last_run
            .as_ref()
            .map(|lr| format!("{:?}", lr.status))
            .unwrap_or_else(|| "-".to_string());
        println!(
            "{:<22} {:<8} {:<16} {:<18} {:<16} {}",
            r.rule.id,
            if r.rule.enabled { "yes" } else { "paused" },
            r.project_name.as_deref().unwrap_or("?"),
            r.template_name.as_deref().unwrap_or("?"),
            r.rule.cron,
            last
        );
    }
    Ok(())
}

fn automation_show(args: &AutomationTargetArgs) -> Result<(), CliError> {
    let rule = automation_hub::get_rule(&args.target).map_err(CliError::ToolExecFailed)?;
    let preview = automation_hub::preview_rule(&rule).ok();
    if args.json {
        let out = serde_json::json!({
            "rule": rule,
            "preview": preview,
        });
        println!("{}", serde_json::to_string_pretty(&out).unwrap());
        return Ok(());
    }
    println!("ID:       {}", rule.id);
    println!("Name:     {}", rule.name);
    println!("Enabled:  {}", rule.enabled);
    println!("Project:  {}", rule.project_id);
    println!("Template: {}", rule.template_id);
    println!("Mode:     {:?}", rule.mode);
    println!("Cron:     {} ({})", rule.cron, rule.timezone);
    println!("Timeout:  {}s", rule.timeout_secs);
    println!("Conflict: {:?}", rule.conflict_policy);
    if let Some(p) = preview {
        println!("Preview:  {}", p);
    }
    println!("Payload:  {}", rule.payload);
    Ok(())
}

fn automation_create(args: &AutomationCreateArgs) -> Result<(), CliError> {
    let mode = parse_automation_mode(&args.mode)?;
    let conflict = parse_conflict_policy(&args.conflict)?;
    let created = automation_hub::create_rule(AutomationRuleInput {
        id: args.id.clone(),
        name: args.name.clone(),
        description: args.description.clone(),
        enabled: Some(args.enable),
        project_id: args.project.clone(),
        template_id: args.template.clone(),
        mode: Some(mode),
        payload: args.prompt.clone(),
        cron: args.cron.clone(),
        timezone: Some(args.timezone.clone()),
        timeout_secs: Some(args.timeout),
        conflict_policy: Some(conflict),
        notify_on_success: Some(!args.no_success_notify),
        retain_runs: Some(args.retain),
    })
    .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&created).unwrap());
    } else {
        println!(
            "Created automation '{}' (id={}, enabled={})",
            created.name, created.id, created.enabled
        );
    }
    Ok(())
}

fn automation_update(args: &AutomationUpdateArgs) -> Result<(), CliError> {
    let prev = automation_hub::get_rule(&args.target).map_err(CliError::ToolExecFailed)?;
    let mode = match args.mode.as_deref() {
        Some(m) => Some(parse_automation_mode(m)?),
        None => Some(prev.mode),
    };
    let conflict = match args.conflict.as_deref() {
        Some(c) => Some(parse_conflict_policy(c)?),
        None => Some(prev.conflict_policy),
    };
    let updated = automation_hub::upsert_rule(AutomationRuleInput {
        id: Some(prev.id.clone()),
        name: args.name.clone().unwrap_or(prev.name),
        description: args.description.clone().or(prev.description),
        enabled: Some(prev.enabled),
        project_id: args.project.clone().unwrap_or(prev.project_id),
        template_id: args.template.clone().unwrap_or(prev.template_id),
        mode,
        payload: args.prompt.clone().unwrap_or(prev.payload),
        cron: args.cron.clone().unwrap_or(prev.cron),
        timezone: Some(args.timezone.clone().unwrap_or(prev.timezone)),
        timeout_secs: Some(args.timeout.unwrap_or(prev.timeout_secs)),
        conflict_policy: conflict,
        notify_on_success: Some(args.notify_on_success.unwrap_or(prev.notify_on_success)),
        retain_runs: Some(args.retain.unwrap_or(prev.retain_runs)),
    })
    .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&updated).unwrap());
    } else {
        println!("Updated automation '{}'", updated.id);
    }
    Ok(())
}

fn automation_rm(args: &AutomationRmArgs) -> Result<(), CliError> {
    let removed = automation_hub::delete_rule(&args.target, args.purge_runs)
        .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!(
            "{}",
            serde_json::to_string_pretty(&serde_json::json!({ "removed": removed })).unwrap()
        );
    } else if removed {
        println!("Removed automation '{}'", args.target);
    } else {
        println!("Automation '{}' not found", args.target);
    }
    Ok(())
}

fn automation_toggle(args: &AutomationTargetArgs, enabled: bool) -> Result<(), CliError> {
    let rule = automation_hub::set_rule_enabled(&args.target, enabled)
        .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&rule).unwrap());
    } else {
        println!(
            "Automation '{}' {}",
            rule.id,
            if enabled { "enabled" } else { "paused" }
        );
    }
    Ok(())
}

fn automation_set_global_paused(paused: bool, as_json: bool) -> Result<(), CliError> {
    let state = automation_hub::set_global_paused(paused).map_err(CliError::ToolExecFailed)?;
    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&serde_json::json!({ "global_paused": state })).unwrap()
        );
    } else {
        println!("Automations global_paused={}", state);
    }
    Ok(())
}

fn automation_run(args: &AutomationRunArgs) -> Result<(), CliError> {
    let rule = automation_hub::get_rule(&args.target).map_err(CliError::ToolExecFailed)?;
    let run = automation_hub::execute_rule_sync(
        &rule,
        "cli",
        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        None::<fn(&std::process::Child)>,
    )
    .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&run).unwrap());
    } else {
        println!(
            "Run {} finished: status={:?} exit_code={:?} artifact={}",
            run.id, run.status, run.exit_code, run.has_artifact
        );
        if !run.summary.is_empty() {
            println!("Summary: {}", run.summary);
        }
    }
    if run.status != automation_hub::AutomationRunStatus::Success {
        process::exit(if run.status == automation_hub::AutomationRunStatus::Blocked {
            2
        } else {
            1
        });
    }
    Ok(())
}

fn automation_runs(args: &AutomationTargetArgs) -> Result<(), CliError> {
    let rule = automation_hub::get_rule(&args.target).map_err(CliError::ToolExecFailed)?;
    let runs = automation_hub::load_runs(&rule.id).map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&runs).unwrap());
        return Ok(());
    }
    if runs.is_empty() {
        println!("(no runs)");
        return Ok(());
    }
    for r in runs {
        println!(
            "{}  {:<10}  trigger={}  exit={:?}  artifact={}  {}",
            r.id,
            format!("{:?}", r.status),
            r.trigger,
            r.exit_code,
            r.has_artifact,
            r.started_at
        );
    }
    Ok(())
}

fn automation_artifact(args: &AutomationArtifactArgs) -> Result<(), CliError> {
    let rule = automation_hub::get_rule(&args.target).map_err(CliError::ToolExecFailed)?;
    let art = automation_hub::read_run_artifact(&rule.id, args.run_id.as_deref())
        .map_err(CliError::ToolExecFailed)?;
    if args.json {
        println!("{}", serde_json::to_string_pretty(&art).unwrap());
        return Ok(());
    }
    println!("Run: {} ({})", art.run_id, art.run_dir);
    if let Some(md) = art.result_md {
        println!("\n--- result.md ---\n{}", md);
    }
    if !art.output_log.is_empty() {
        println!("\n--- output.log ---\n{}", art.output_log);
    }
    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        print_help_text();
        process::exit(0);
    }
    match Cli::try_parse_from(&args) {
        Ok(cli) => {
            let result: Result<(), CliError> = match cli.command {
                Some(AppCommand::List(a)) => list_tools(&a),
                Some(AppCommand::Search(a)) => search_tools(&a),
                Some(AppCommand::Tool(a)) => cmd_tool(&a),
                Some(AppCommand::Project(a)) => cmd_project(&a),
                Some(AppCommand::Env(a)) => cmd_env(&a),
                Some(AppCommand::Template(a)) => cmd_template(&a),
                Some(AppCommand::McpHub(a)) => cmd_mcp_hub(&a),
                Some(AppCommand::SkillHub(a)) => cmd_skill_hub(&a),
                Some(AppCommand::PluginHub(a)) => cmd_plugin_hub(&a),
                Some(AppCommand::Automation(a)) => cmd_automation(&a),
                #[cfg(debug_assertions)]
                Some(AppCommand::MockRun(a)) => cmd_mock_run(&a).map(|_| ()),
                None => {
                    print_help_text();
                    process::exit(0);
                }
            };
            if let Err(e) = result {
                eprintln!("Error: {}", e);
                process::exit(1);
            }
        }
        Err(e) => {
            if matches!(
                e.kind(),
                clap::error::ErrorKind::DisplayHelp | clap::error::ErrorKind::DisplayVersion
            ) {
                println!("{}", e.render());
                process::exit(0);
            }
            // 如果第一个参数是已知子命令（但参数解析失败，例如缺少必填参数），直接打印错误信息
            let known_subcommands = ["list", "search", "tool", "project", "env", "template", "mcp-hub", "skill-hub", "plugin-hub", "automation"];
            if known_subcommands.contains(&args[1].as_str()) {
                eprintln!("{}", e.render());
                process::exit(1);
            }
            let name = &args[1];
            let extra: Vec<String> = args[2..].to_vec();
            match try_run_tool(name, &extra) {
                Ok(code) => process::exit(code),
                Err(err) => {
                    eprintln!("Error: {}", err);
                    print_help_text();
                    process::exit(1);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use loom_core::storage::models::LoomStorage;
    use loom_core::storage::Template;
    use std::io::Write;
    use std::sync::Mutex;

    static TEST_MUTEX: Mutex<()> = Mutex::new(());

    struct TestGuard {
        _guard: std::sync::MutexGuard<'static, ()>,
        _temp_dir: tempfile::TempDir,
    }

    impl TestGuard {
        fn new(config: &LoomStorage) -> Self {
            let guard = TEST_MUTEX.lock().unwrap();
            let tmp_dir = tempfile::tempdir().expect("create temp dir");
            let config_path = tmp_dir.path().join("loom.json");
            env::set_var("LOOM_CONFIG_PATH", config_path.to_str().unwrap());
            let mut file = std::fs::File::create(&config_path).unwrap();
            file.write_all(
                serde_json::to_string_pretty(config)
                    .expect("serialize config")
                    .as_bytes(),
            )
            .unwrap();
            file.sync_all().unwrap();
            drop(file);
            Self {
                _guard: guard,
                _temp_dir: tmp_dir,
            }
        }

        fn with_tools(tools: Vec<CliTool>) -> Self {
            let config = LoomStorage {
                cli_tools: tools,
                ..LoomStorage::default()
            };
            Self::new(&config)
        }

        fn with_tools_and_templates(tools: Vec<CliTool>, templates: Vec<Template>) -> Self {
            let config = LoomStorage {
                cli_tools: tools,
                templates,
                ..LoomStorage::default()
            };
            Self::new(&config)
        }
    }

    impl Drop for TestGuard {
        fn drop(&mut self) {
            env::remove_var("LOOM_CONFIG_PATH");
        }
    }

    fn make_tool(
        name: &str,
        path: &str,
        version: &str,
        alias: Option<&str>,
    ) -> CliTool {
        CliTool {
            id: uuid::Uuid::new_v4().to_string(),
            name: name.to_string(),
            path: PathBuf::from(path),
            version: version.to_string(),
            category_id: None,
            custom_env: HashMap::new(),
            custom_args: vec![],
            is_agent: false,
            alias: alias.map(|a| a.to_string()),
        }
    }

    // ===== Argument Parsing Tests =====

    mod arg_parsing {
        use super::*;

        #[test]
        fn list_command_basic() {
            let cli = Cli::try_parse_from(["loom", "list"]).unwrap();
            assert!(matches!(cli.command, Some(AppCommand::List(_))));
        }

        #[test]
        fn list_command_json_flag() {
            let cli = Cli::try_parse_from(["loom", "list", "--json"]).unwrap();
            match cli.command {
                Some(AppCommand::List(a)) => assert!(a.json),
                _ => panic!("expected List"),
            }
        }

        #[test]
        fn list_command_format_json() {
            let cli = Cli::try_parse_from(["loom", "list", "--format", "json"]).unwrap();
            match cli.command {
                Some(AppCommand::List(a)) => assert_eq!(a.format, Some("json".to_string())),
                _ => panic!("expected List"),
            }
        }

        #[test]
        fn search_command_with_query() {
            let cli = Cli::try_parse_from(["loom", "search", "cargo"]).unwrap();
            match cli.command {
                Some(AppCommand::Search(a)) => assert_eq!(a.query, "cargo"),
                _ => panic!("expected Search"),
            }
        }

        #[test]
        fn search_command_json() {
            let cli = Cli::try_parse_from(["loom", "search", "cargo", "--json"]).unwrap();
            match cli.command {
                Some(AppCommand::Search(a)) => {
                    assert_eq!(a.query, "cargo");
                    assert!(a.json);
                }
                _ => panic!("expected Search"),
            }
        }

        #[test]
        fn template_list_command() {
            let cli = Cli::try_parse_from(["loom", "template", "list"]).unwrap();
            assert!(matches!(
                cli.command,
                Some(AppCommand::Template(TemplateArgs {
                    command: Some(TemplateCommand::List(_)),
                }))
            ));
        }

        #[test]
        fn template_add_command() {
            let cli = Cli::try_parse_from([
                "loom", "template", "add", "--agent", "tool1", "--name", "t1",
            ])
            .unwrap();
            match cli.command {
                Some(AppCommand::Template(TemplateArgs {
                    command: Some(TemplateCommand::Add(a)),
                })) => {
                    assert_eq!(a.agent, "tool1");
                    assert_eq!(a.name, "t1");
                }
                _ => panic!("expected template add"),
            }
        }

        #[test]
        fn template_add_with_env() {
            let cli = Cli::try_parse_from([
                "loom", "template", "add", "--agent", "t", "--name", "n", "--env", "KEY=VAL",
            ])
            .unwrap();
            match cli.command {
                Some(AppCommand::Template(TemplateArgs {
                    command: Some(TemplateCommand::Add(a)),
                })) => {
                    assert_eq!(a.env, vec!["KEY=VAL".to_string()]);
                }
                _ => panic!("expected template add"),
            }
        }

        #[test]
        fn template_add_missing_agent_rejects() {
            let err = Cli::try_parse_from(["loom", "template", "add", "--name", "t1"]).unwrap_err();
            assert!(err.kind() == clap::error::ErrorKind::MissingRequiredArgument);
        }

        #[test]
        fn skill_hub_group_and_enable_commands() {
            let cli = Cli::try_parse_from([
                "loom", "skill-hub", "group", "s1", "s2", "--set", "Workflow",
            ])
            .unwrap();
            assert!(matches!(
                cli.command,
                Some(AppCommand::SkillHub(SkillHubArgs {
                    command: Some(SkillHubCommand::Group(_)),
                }))
            ));

            let cli2 = Cli::try_parse_from([
                "loom", "skill-hub", "group-rename", "Workflow", "--to", "Core",
            ])
            .unwrap();
            assert!(matches!(
                cli2.command,
                Some(AppCommand::SkillHub(SkillHubArgs {
                    command: Some(SkillHubCommand::GroupRename(_)),
                }))
            ));

            let cli3 = Cli::try_parse_from([
                "loom", "skill-hub", "disable", "--group", "Core",
            ])
            .unwrap();
            assert!(matches!(
                cli3.command,
                Some(AppCommand::SkillHub(SkillHubArgs {
                    command: Some(SkillHubCommand::Disable(_)),
                }))
            ));
        }

        #[test]
        fn template_delete_command() {
            let cli = Cli::try_parse_from([
                "loom", "template", "delete", "--agent", "t", "--name", "n",
            ])
            .unwrap();
            match cli.command {
                Some(AppCommand::Template(TemplateArgs {
                    command: Some(TemplateCommand::Delete(a)),
                })) => {
                    assert_eq!(a.agent, "t");
                    assert_eq!(a.name, "n");
                }
                _ => panic!("expected template delete"),
            }
        }

        #[test]
        fn template_edit_command() {
            let cli = Cli::try_parse_from([
                "loom", "template", "edit", "--id", "t-123", "--name", "new-name", "--env", "FOO=BAR",
            ])
            .unwrap();
            match cli.command {
                Some(AppCommand::Template(TemplateArgs {
                    command: Some(TemplateCommand::Edit(a)),
                })) => {
                    assert_eq!(a.id, "t-123");
                    assert_eq!(a.name, Some("new-name".to_string()));
                    assert_eq!(a.env, Some(vec!["FOO=BAR".to_string()]));
                }
                _ => panic!("expected template edit"),
            }
        }

        #[test]
        fn template_reorder_command() {
            let cli = Cli::try_parse_from([
                "loom", "template", "reorder", "id1", "id2", "id3",
            ])
            .unwrap();
            match cli.command {
                Some(AppCommand::Template(TemplateArgs {
                    command: Some(TemplateCommand::Reorder(a)),
                })) => {
                    assert_eq!(a.ids, vec!["id1".to_string(), "id2".to_string(), "id3".to_string()]);
                }
                _ => panic!("expected template reorder"),
            }
        }

        #[test]
        fn project_list_command() {
            let cli = Cli::try_parse_from(["loom", "project", "list", "--json"]).unwrap();
            match cli.command {
                Some(AppCommand::Project(ProjectArgs {
                    command: Some(ProjectCommand::List(a)),
                })) => {
                    assert!(a.json);
                }
                _ => panic!("expected project list"),
            }
        }

        #[test]
        fn project_add_command() {
            let cli = Cli::try_parse_from(["loom", "project", "add", "my-app", "/path/to/app"]).unwrap();
            match cli.command {
                Some(AppCommand::Project(ProjectArgs {
                    command: Some(ProjectCommand::Add(a)),
                })) => {
                    assert_eq!(a.name, "my-app");
                    assert_eq!(a.root_path, "/path/to/app");
                }
                _ => panic!("expected project add"),
            }
        }

        #[test]
        fn project_delete_command() {
            let cli = Cli::try_parse_from(["loom", "project", "delete", "my-app"]).unwrap();
            match cli.command {
                Some(AppCommand::Project(ProjectArgs {
                    command: Some(ProjectCommand::Delete(a)),
                })) => {
                    assert_eq!(a.id_or_name, "my-app");
                }
                _ => panic!("expected project delete"),
            }
        }

        #[test]
        fn project_reorder_command() {
            let cli = Cli::try_parse_from(["loom", "project", "reorder", "p1", "p2"]).unwrap();
            match cli.command {
                Some(AppCommand::Project(ProjectArgs {
                    command: Some(ProjectCommand::Reorder(a)),
                })) => {
                    assert_eq!(a.ids, vec!["p1".to_string(), "p2".to_string()]);
                }
                _ => panic!("expected project reorder"),
            }
        }

        #[test]
        fn env_list_command() {
            let cli = Cli::try_parse_from(["loom", "env", "list", "--json"]).unwrap();
            match cli.command {
                Some(AppCommand::Env(EnvArgs {
                    command: Some(EnvCommand::List(a)),
                })) => {
                    assert!(a.json);
                }
                _ => panic!("expected env list"),
            }
        }

        #[test]
        fn env_set_command() {
            let cli = Cli::try_parse_from(["loom", "env", "set", "API_KEY", "secret", "API token"]).unwrap();
            match cli.command {
                Some(AppCommand::Env(EnvArgs {
                    command: Some(EnvCommand::Set(a)),
                })) => {
                    assert_eq!(a.key, "API_KEY");
                    assert_eq!(a.value, "secret");
                    assert_eq!(a.description, Some("API token".to_string()));
                }
                _ => panic!("expected env set"),
            }
        }

        #[test]
        fn env_delete_command() {
            let cli = Cli::try_parse_from(["loom", "env", "delete", "API_KEY"]).unwrap();
            match cli.command {
                Some(AppCommand::Env(EnvArgs {
                    command: Some(EnvCommand::Delete(a)),
                })) => {
                    assert_eq!(a.id_or_key, "API_KEY");
                }
                _ => panic!("expected env delete"),
            }
        }

        #[test]
        fn tool_list_command() {
            let cli = Cli::try_parse_from(["loom", "tool", "list", "--json"]).unwrap();
            match cli.command {
                Some(AppCommand::Tool(ToolArgs {
                    command: Some(ToolCommand::List(a)),
                })) => {
                    assert!(a.json);
                }
                _ => panic!("expected tool list"),
            }
        }

        #[test]
        fn tool_search_command() {
            let cli = Cli::try_parse_from(["loom", "tool", "search", "cargo", "--json"]).unwrap();
            match cli.command {
                Some(AppCommand::Tool(ToolArgs {
                    command: Some(ToolCommand::Search(a)),
                })) => {
                    assert_eq!(a.query, "cargo");
                    assert!(a.json);
                }
                _ => panic!("expected tool search"),
            }
        }

        #[test]
        fn unknown_command_is_error() {
            let err = Cli::try_parse_from(["loom", "foo"]).unwrap_err();
            assert_ne!(err.kind(), clap::error::ErrorKind::DisplayHelp);
        }

        #[test]
        fn no_args_gives_none() {
            let cli = Cli::try_parse_from(["loom"]).unwrap();
            assert!(cli.command.is_none());
        }

        #[test]
        fn version_flag() {
            let err = Cli::try_parse_from(["loom", "--version"]).unwrap_err();
            assert!(matches!(
                err.kind(),
                clap::error::ErrorKind::DisplayVersion
            ));
        }
    }

    // ===== List Command Tests =====

    mod list_command {
        use super::*;

        #[test]
        fn list_empty_table() {
            let _g = TestGuard::with_tools(vec![]);
            let args = ListArgs {
                json: false,
                format: None,
            };
            let result = list_tools(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn list_with_tools_table() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let args = ListArgs {
                json: false,
                format: None,
            };
            let result = list_tools(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn list_json_output() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                Some("cgo"),
            )]);
            let args = ListArgs {
                json: true,
                format: None,
            };
            let result = list_tools(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn list_invalid_format_error() {
            let _g = TestGuard::with_tools(vec![]);
            let args = ListArgs {
                json: false,
                format: Some("xml".to_string()),
            };
            let result = list_tools(&args);
            assert!(matches!(result, Err(CliError::InvalidInput(_))));
        }

        #[test]
        fn list_format_table_is_valid() {
            let _g = TestGuard::with_tools(vec![]);
            let args = ListArgs {
                json: false,
                format: Some("table".to_string()),
            };
            let result = list_tools(&args);
            assert!(result.is_ok());
        }
    }

    // ===== Search Command Tests =====

    mod search_command {
        use super::*;

        #[test]
        fn search_matches_name() {
            let _g = TestGuard::with_tools(vec![
                make_tool("cargo", "/usr/bin/cargo", "1.70", None),
                make_tool("rustc", "/usr/bin/rustc", "1.70", None),
            ]);
            let args = SearchArgs {
                query: "cargo".to_string(),
                json: false,
            };
            let result = search_tools(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn search_matches_path() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let args = SearchArgs {
                query: "/usr/bin/cargo".to_string(),
                json: false,
            };
            let result = search_tools(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn search_partial_match() {
            let _g = TestGuard::with_tools(vec![
                make_tool("cargo", "/usr/bin/cargo", "1.70", None),
                make_tool("make", "/usr/bin/make", "3.81", None),
            ]);
            let args = SearchArgs {
                query: "car".to_string(),
                json: false,
            };
            let result = search_tools(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn search_case_insensitive() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "Cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let args = SearchArgs {
                query: "CARGO".to_string(),
                json: false,
            };
            let result = search_tools(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn search_no_match() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let args = SearchArgs {
                query: "nonexistent".to_string(),
                json: false,
            };
            let result = search_tools(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn search_json_output() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let args = SearchArgs {
                query: "cargo".to_string(),
                json: true,
            };
            let result = search_tools(&args);
            assert!(result.is_ok());
        }
    }

    // ===== Template Command Tests =====

    mod template_command {
        use super::*;

        #[test]
        fn template_list_empty() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let args = TemplateListArgs {
                agent: None,
                json: false,
            };
            let result = template_list(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn template_add_basic() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let args = TemplateAddArgs {
                agent: "cargo".to_string(),
                name: "build".to_string(),
                arg: vec!["--release".to_string()],
                env: vec![],
                pwd: None,
                env_mode: None,
            };
            let result = template_add(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn template_add_with_env() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let args = TemplateAddArgs {
                agent: "cargo".to_string(),
                name: "test".to_string(),
                arg: vec![],
                env: vec!["RUST_LOG=debug".to_string()],
                pwd: None,
                env_mode: Some("isolated".to_string()),
            };
            let result = template_add(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn template_add_invalid_env_format() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let args = TemplateAddArgs {
                agent: "cargo".to_string(),
                name: "bad".to_string(),
                arg: vec![],
                env: vec!["no_equals_sign".to_string()],
                pwd: None,
                env_mode: None,
            };
            let result = template_add(&args);
            assert!(matches!(result, Err(CliError::InvalidInput(_))));
        }

        #[test]
        fn template_add_unknown_agent() {
            let _g = TestGuard::with_tools(vec![]);
            let args = TemplateAddArgs {
                agent: "nonexistent".to_string(),
                name: "t".to_string(),
                arg: vec![],
                env: vec![],
                pwd: None,
                env_mode: None,
            };
            let result = template_add(&args);
            assert!(result.is_err());
        }

        #[test]
        fn template_delete_cmd() {
            let tool = make_tool("cargo", "/usr/bin/cargo", "1.70", None);
            let tid = uuid::Uuid::new_v4().to_string();
            let tpl = Template {
                id: tid.clone(),
                cli_id: tool.id.clone(),
                name: "build".to_string(),
                args: vec![],
                env: HashMap::new(),
                env_var_ids: vec![],
                pwd: None,
                last_run: None,
                env_mode: None,
                color: None,
            };
            let _g = TestGuard::with_tools_and_templates(vec![tool], vec![tpl]);

            let args = TemplateDeleteArgs {
                agent: "cargo".to_string(),
                name: "build".to_string(),
            };
            let result = template_delete(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn template_edit_cmd() {
            let tmp_pwd = tempfile::tempdir().expect("create pwd temp dir");
            let tool = make_tool("cargo", "/usr/bin/cargo", "1.70", None);
            let tid = uuid::Uuid::new_v4().to_string();
            let tpl = Template {
                id: tid.clone(),
                cli_id: tool.id.clone(),
                name: "dev-build".to_string(),
                args: vec![],
                env: HashMap::new(),
                env_var_ids: vec![],
                pwd: None,
                last_run: None,
                env_mode: None,
                color: None,
            };
            let _g = TestGuard::with_tools_and_templates(vec![tool], vec![tpl]);

            let args = TemplateEditArgs {
                id: tid.clone(),
                name: Some("release-build".to_string()),
                arg: Some(vec!["--release".to_string()]),
                env: Some(vec!["RUST_LOG=info".to_string()]),
                pwd: Some(tmp_pwd.path().to_string_lossy().to_string()),
                env_mode: Some("isolated".to_string()),
            };
            let result = template_edit(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn template_reorder_cmd() {
            let tool = make_tool("cargo", "/usr/bin/cargo", "1.70", None);
            let tid1 = uuid::Uuid::new_v4().to_string();
            let tid2 = uuid::Uuid::new_v4().to_string();
            let tpl1 = Template {
                id: tid1.clone(),
                cli_id: tool.id.clone(),
                name: "build1".to_string(),
                args: vec![],
                env: HashMap::new(),
                env_var_ids: vec![],
                pwd: None,
                last_run: None,
                env_mode: None,
                color: None,
            };
            let tpl2 = Template {
                id: tid2.clone(),
                cli_id: tool.id.clone(),
                name: "build2".to_string(),
                args: vec![],
                env: HashMap::new(),
                env_var_ids: vec![],
                pwd: None,
                last_run: None,
                env_mode: None,
                color: None,
            };
            let _g = TestGuard::with_tools_and_templates(vec![tool], vec![tpl1, tpl2]);

            let args = TemplateReorderArgs {
                ids: vec![tid2.clone(), tid1.clone()],
            };
            let result = template_reorder(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn template_list_with_agent_filter() {
            let _g = TestGuard::with_tools(vec![
                make_tool("cargo", "/usr/bin/cargo", "1.70", None),
                make_tool("rustc", "/usr/bin/rustc", "1.70", None),
            ]);
            let args = TemplateListArgs {
                agent: Some("cargo".to_string()),
                json: false,
            };
            let result = template_list(&args);
            assert!(result.is_ok());
        }
    }

    // ===== Project Command Tests =====

    mod project_command {
        use super::*;
        use loom_core::storage::models::Project;
        use std::path::PathBuf;

        #[test]
        fn project_list_empty() {
            let _g = TestGuard::new(&LoomStorage::default());
            let args = ProjectListArgs { json: false };
            let result = project_list(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn project_list_json() {
            let project = Project {
                id: "p1".to_string(),
                name: "proj1".to_string(),
                root_path: PathBuf::from("/tmp/proj1"),
                env_profiles: HashMap::new(),
                quick_commands: vec![],
            };
            let config = LoomStorage {
                projects: vec![project],
                ..LoomStorage::default()
            };
            let _g = TestGuard::new(&config);
            let args = ProjectListArgs { json: true };
            let result = project_list(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn project_add_and_delete() {
            let tmp_root = tempfile::tempdir().expect("create project root dir");
            let _g = TestGuard::new(&LoomStorage::default());
            let add_args = ProjectAddArgs {
                name: "my-app".to_string(),
                root_path: tmp_root.path().to_string_lossy().to_string(),
            };
            let add_res = project_add(&add_args);
            assert!(add_res.is_ok());

            let del_args = ProjectDeleteArgs {
                id_or_name: "my-app".to_string(),
            };
            let del_res = project_delete(&del_args);
            assert!(del_res.is_ok());
        }

        #[test]
        fn project_reorder_cmd() {
            let p1 = Project {
                id: "p1".to_string(),
                name: "proj1".to_string(),
                root_path: PathBuf::from("/tmp/proj1"),
                env_profiles: HashMap::new(),
                quick_commands: vec![],
            };
            let p2 = Project {
                id: "p2".to_string(),
                name: "proj2".to_string(),
                root_path: PathBuf::from("/tmp/proj2"),
                env_profiles: HashMap::new(),
                quick_commands: vec![],
            };
            let config = LoomStorage {
                projects: vec![p1, p2],
                ..LoomStorage::default()
            };
            let _g = TestGuard::new(&config);
            let args = ProjectReorderArgs {
                ids: vec!["p2".to_string(), "p1".to_string()],
            };
            let result = project_reorder(&args);
            assert!(result.is_ok());
        }
    }

    // ===== Env Command Tests =====

    mod env_command {
        use super::*;

        #[test]
        fn env_list_empty() {
            let _g = TestGuard::new(&LoomStorage::default());
            let args = EnvListArgs { json: false };
            let result = env_list(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn env_set_and_delete() {
            let _g = TestGuard::new(&LoomStorage::default());
            let set_args = EnvSetArgs {
                key: "API_KEY".to_string(),
                value: "12345".to_string(),
                description: Some("test key".to_string()),
            };
            let set_res = env_set(&set_args);
            assert!(set_res.is_ok());

            let del_args = EnvDeleteArgs {
                id_or_key: "API_KEY".to_string(),
            };
            let del_res = env_delete(&del_args);
            assert!(del_res.is_ok());
        }

        #[test]
        fn env_delete_not_found() {
            let _g = TestGuard::new(&LoomStorage::default());
            let del_args = EnvDeleteArgs {
                id_or_key: "NON_EXISTENT".to_string(),
            };
            let del_res = env_delete(&del_args);
            assert!(del_res.is_err());
        }
    }

    // ===== Tool Command Tests =====

    mod tool_command {
        use super::*;

        #[test]
        fn tool_list_cmd() {
            let _g = TestGuard::with_tools(vec![make_tool("cargo", "/usr/bin/cargo", "1.70", None)]);
            let args = ListArgs {
                json: true,
                format: None,
            };
            let result = list_tools(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn tool_search_cmd() {
            let _g = TestGuard::with_tools(vec![make_tool("cargo", "/usr/bin/cargo", "1.70", None)]);
            let args = SearchArgs {
                query: "car".to_string(),
                json: false,
            };
            let result = search_tools(&args);
            assert!(result.is_ok());
        }
    }

    // ===== Tool Resolution Tests =====

    mod try_run_tool {
        use super::*;

        #[test]
        fn alias_match() {
            let tool = make_tool("cargo", "/usr/bin/cargo", "1.70", Some("cgo"));
            let _g = TestGuard::with_tools(vec![tool]);
            let result = resolve_tool("cgo");
            assert!(result.is_ok());
            assert_eq!(result.unwrap().name, "cargo");
        }

        #[test]
        fn name_match() {
            let tool = make_tool("cargo", "/usr/bin/cargo", "1.70", None);
            let _g = TestGuard::with_tools(vec![tool]);
            let result = resolve_tool("cargo");
            assert!(result.is_ok());
        }

        #[test]
        fn unknown_tool_error() {
            let _g = TestGuard::with_tools(vec![make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                None,
            )]);
            let result = resolve_tool("nonexistent");
            assert!(matches!(result, Err(CliError::UnknownTool(_))));
        }

        #[test]
        fn alias_takes_priority_over_name() {
            let t1 = make_tool(
                "cargo",
                "/usr/bin/cargo",
                "1.70",
                Some("mytool"),
            );
            let t2 = make_tool(
                "mytool",
                "/usr/bin/other",
                "2.0",
                None,
            );
            let _g = TestGuard::with_tools(vec![t1, t2]);
            let tool = resolve_tool("mytool").unwrap();
            assert_eq!(tool.name, "cargo");
        }

        #[test]
        fn tool_with_custom_args() {
            let mut tool = make_tool("cargo", "/usr/bin/cargo", "1.70", Some("cgo"));
            tool.custom_args = vec!["--locked".to_string()];
            let _g = TestGuard::with_tools(vec![tool]);
            let resolved = resolve_tool("cgo").unwrap();
            assert_eq!(resolved.custom_args, vec!["--locked".to_string()]);
        }
    }

    // ===== CliError Display Tests =====

    mod cli_error_display {
        use super::*;

        #[test]
        fn unknown_tool_error_message() {
            let err = CliError::UnknownTool("foo".to_string());
            assert!(format!("{}", err).contains("foo"));
            assert!(format!("{}", err).contains("loom list"));
        }

        #[test]
        fn invalid_input_error_message() {
            let err = CliError::InvalidInput("bad value".to_string());
            assert!(format!("{}", err).contains("bad value"));
        }

        #[test]
        fn io_error_message() {
            let err = CliError::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "file not found",
            ));
            assert!(format!("{}", err).contains("file not found"));
        }
    }

    // ===== PrintToolTable Tests =====

    mod print_tool_table {
        use super::*;

        #[test]
        fn empty_table_has_header() {
            let _g = TestGuard::with_tools(vec![]);
            let tools = get_cli_tools().unwrap();
            let refs: Vec<&CliTool> = tools.iter().collect();
            print_tool_table(&refs);
        }

        #[test]
        fn table_with_category() {
            let mut tool = make_tool("cargo", "/usr/bin/cargo", "1.70", None);
            tool.category_id = Some("build".to_string());
            let _g = TestGuard::with_tools(vec![tool]);
            let tools = get_cli_tools().unwrap();
            let refs: Vec<&CliTool> = tools.iter().collect();
            print_tool_table(&refs);
        }

        #[test]
        fn table_without_category_shows_none() {
            let tool = make_tool("cargo", "/usr/bin/cargo", "1.70", None);
            let _g = TestGuard::with_tools(vec![tool]);
            let tools = get_cli_tools().unwrap();
            let refs: Vec<&CliTool> = tools.iter().collect();
            print_tool_table(&refs);
        }
    }

    // ===== MockRun Tests =====

    #[cfg(debug_assertions)]
    mod mock_run {
        use super::*;

        #[test]
        fn mock_run_stdout() {
            let args = MockRunArgs {
                args: vec!["--stdout".to_string(), "hello".to_string()],
            };
            let result = cmd_mock_run(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn mock_run_exit_code() {
            let args = MockRunArgs {
                args: vec!["--exit".to_string(), "42".to_string()],
            };
            let result = cmd_mock_run(&args);
            assert_eq!(result.ok(), Some(42));
        }

        #[test]
        fn mock_run_print_env() {
            env::set_var("LOOM_TEST_ENV", "test_value");
            let args = MockRunArgs {
                args: vec!["--print-env".to_string(), "LOOM_TEST_ENV".to_string()],
            };
            let result = cmd_mock_run(&args);
            assert!(result.is_ok());
            env::remove_var("LOOM_TEST_ENV");
        }

        #[test]
        fn mock_run_sleep_zero() {
            let args = MockRunArgs {
                args: vec!["--sleep".to_string(), "0".to_string()],
            };
            let result = cmd_mock_run(&args);
            assert!(result.is_ok());
        }

        #[test]
        fn mock_run_stdout_loop() {
            let args = MockRunArgs {
                args: vec![
                    "--stdout-loop".to_string(),
                    "3".to_string(),
                ],
            };
            let result = cmd_mock_run(&args);
            assert!(result.is_ok());
        }
    }
}
