// Tauri command wrappers — calls Rust backend via IPC
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
	CliTool,
	Category,
	Template,
	GlobalEnvVar,
	LogEvent,
	StatusEvent,
	Project,
	AgentInstance,
	ProjectSkill,
	AgentDoc,
	ScanResult,
	AgentDiscoveryStatus,
	AgentUpdateCheckReport,
	FetchedModel,
	PersistedTerminal,
	SplitWeights,
	AgentHistoryEntry,
	AgentHistoryPage,
	UiPluginView,
	UiPluginPermission,
	UiPluginDataRead,
	UiPluginDataWrite,
	UiPluginDirEntry,
	UiPluginHttpOptions,
	UiPluginHttpResponse,
	UiPluginHttpStreamStart,
	UiPluginDownloadOptions,
	UiPluginDownloadResult,
	UiPluginExecOptions,
	UiPluginExecResult,
	UiPluginSpawnOptions,
	UiPluginProcessInfo,
} from "./types";

// ─── CLI Tools ────────────────────────────────────────────
export const getCliTools = (): Promise<CliTool[]> => invoke("get_cli_tools");

export const importCliTool = (path: string): Promise<CliTool> =>
	invoke("import_cli_tool", { path });

export const syncKnownAgentTools = (): Promise<CliTool[]> =>
	invoke("sync_known_agent_tools");

export const resolveOrRegisterCliTool = (command: string): Promise<CliTool> =>
	invoke("resolve_or_register_cli_tool", { command });

export const scanPathEnv = (): Promise<CliTool[]> => invoke("scan_path_env");

export const scanDirectory = (path: string): Promise<CliTool[]> =>
	invoke("scan_directory", { path });

export const deleteCliTool = (cliId: string): Promise<void> =>
	invoke("delete_cli_tool", { cliId });

export const toggleCliToolAgent = (cliId: string): Promise<CliTool> =>
	invoke("toggle_cli_tool_agent", { cliId });

export const reorderCliTools = (ids: string[]): Promise<void> =>
	invoke("reorder_cli_tools", { ids });

export const updateCliEnv = (
	cliId: string,
	env: Record<string, string>,
): Promise<void> => invoke("update_cli_env", { cliId, env });

export const updateCliArgs = (cliId: string, args: string[]): Promise<void> =>
	invoke("update_cli_args", { cliId, args });

export const updateCliAlias = (
	cliId: string,
	alias: string | null,
): Promise<void> => invoke("update_cli_alias", { cliId, alias });

// ─── Categories ───────────────────────────────────────────
export const createCategory = (name: string, desc: string): Promise<Category> =>
	invoke("create_category", { name, desc });

export const deleteCategory = (catId: string): Promise<void> =>
	invoke("delete_category", { catId });

export const assignCliCategory = (
	cliId: string,
	catId: string | null,
): Promise<void> => invoke("assign_cli_category", { cliId, catId });

export const setTemplateColor = (
	templateId: string,
	color: string | null,
): Promise<void> => invoke("set_template_color", { templateId, color });

export const updateCategory = (
	catId: string,
	name: string,
	desc: string,
): Promise<Category> => invoke("update_category", { catId, name, desc });

export const smartClassify = (): Promise<[number, number]> =>
	invoke("smart_classify");

// ─── Global Environment Variables ─────────────────────────
export const getGlobalEnvVars = (): Promise<GlobalEnvVar[]> =>
	invoke("get_global_env_vars");

export const createGlobalEnvVar = (
	key: string,
	value: string,
	description: string,
): Promise<GlobalEnvVar> =>
	invoke("create_global_env_var", { key, value, description });

export const updateGlobalEnvVar = (
	id: string,
	key: string,
	value: string,
	description: string,
): Promise<GlobalEnvVar> =>
	invoke("update_global_env_var", { id, key, value, description });

export const deleteGlobalEnvVar = (id: string): Promise<void> =>
	invoke("delete_global_env_var", { id });

// ─── Templates ────────────────────────────────────────────
export const getTemplates = (): Promise<Template[]> => invoke("get_templates");

export const createTemplate = (
	cliId: string,
	name: string,
	args: string[],
	env: Record<string, string>,
	envVarIds: string[],
	pwd?: string,
	envMode?: "inherit" | "isolated",
): Promise<Template> =>
	invoke("create_template", {
		cliId,
		name,
		args,
		env,
		envVarIds,
		pwd,
		envMode,
	});

export const updateTemplate = (
	templateId: string,
	name: string,
	args: string[],
	env: Record<string, string>,
	envVarIds: string[],
	pwd?: string,
	envMode?: "inherit" | "isolated",
): Promise<Template> =>
	invoke("update_template", {
		templateId,
		name,
		args,
		env,
		envVarIds,
		pwd,
		envMode,
	});

export const deleteTemplate = (templateId: string): Promise<void> =>
	invoke("delete_template", { templateId });

export const reorderTemplates = (ids: string[]): Promise<void> =>
	invoke("reorder_templates", { ids });

// ─── Process Lifecycle ────────────────────────────────────
export const runCliTemplate = (templateId: string): Promise<string> =>
	invoke("run_cli_template", { templateId });

export const killCliInstance = (instanceId: string): Promise<void> =>
	invoke("kill_cli_instance", { instanceId });

// ─── Event Listeners ──────────────────────────────────────
export const onLogEvent = (
	callback: (event: LogEvent) => void,
): Promise<() => void> =>
	listen<LogEvent>("cli-log-event", (e) => callback(e.payload));

export const onStatusEvent = (
	callback: (event: StatusEvent) => void,
): Promise<() => void> =>
	listen<StatusEvent>("cli-status-event", (e) => callback(e.payload));

// ─── Language ─────────────────────────────────────────────
export const getLanguage = (): Promise<string> => invoke("get_language");

export const setLanguage = (lang: string): Promise<void> =>
	invoke("set_language", { lang });

// ─── Theme Configurations ─────────────────────────────────
export const getTheme = (): Promise<string> => invoke("get_theme");

export const setTheme = (theme: string): Promise<void> =>
	invoke("set_theme", { theme });

export type WindowMaterial = "off" | "acrylic";

export const getWindowMaterial = (): Promise<WindowMaterial> =>
	invoke("get_window_material");

export const setWindowMaterial = (material: WindowMaterial): Promise<WindowMaterial> =>
	invoke("set_window_material", { material });

export const getWindowOpacity = (): Promise<number> =>
	invoke("get_window_opacity");

export const setWindowOpacity = (opacity: number): Promise<number> =>
	invoke("set_window_opacity", { opacity });

export const getProjectColumnAlign = (): Promise<string> =>
	invoke("get_project_column_align");

export const setProjectColumnAlign = (align: string): Promise<void> =>
	invoke("set_project_column_align", { align });

// ─── Font Configurations ──────────────────────────────────
export const getFontFamily = (): Promise<string> => invoke("get_font_family");

export const setFontFamily = (font: string): Promise<void> =>
  invoke("set_font_family", { font });

export const getFontSize = (): Promise<string> => invoke("get_font_size");

export const setFontSize = (size: string): Promise<void> =>
  invoke("set_font_size", { size });

export const getTerminalFontSize = (): Promise<string> =>
  invoke("get_terminal_font_size");

export const setTerminalFontSize = (size: string): Promise<void> =>
  invoke("set_terminal_font_size", { size });

export const getTerminalFontFamily = (): Promise<string> =>
  invoke("get_terminal_font_family");

export const setTerminalFontFamily = (family: string): Promise<void> =>
  invoke("set_terminal_font_family", { family });

export const getTerminalCjkFontFamily = (): Promise<string> =>
  invoke("get_terminal_cjk_font_family");

export const setTerminalCjkFontFamily = (family: string): Promise<void> =>
  invoke("set_terminal_cjk_font_family", { family });

// ─── Sidebar Width ─────────────────────────────────────────
export const getSidebarWidth = (): Promise<number> =>
  invoke("get_sidebar_width");

export const setSidebarWidth = (width: number): Promise<void> =>
  invoke("set_sidebar_width", { width });

// ─── Floating Sidebar Configurations ────────────────────────
export const getFloatingSidebarEnabled = (): Promise<boolean> =>
  invoke("get_floating_sidebar_enabled");

export const setFloatingSidebarEnabled = (enabled: boolean): Promise<void> =>
  invoke("set_floating_sidebar_enabled", { enabled });

export const getFloatingSidebarPosition = (): Promise<string> =>
  invoke("get_floating_sidebar_position");

export const setFloatingSidebarPosition = (position: string): Promise<void> =>
  invoke("set_floating_sidebar_position", { position });

// ─── Bottom Panel Configurations ────────────────────────────
export const getBottomPanelMode = (): Promise<string> =>
  invoke("get_bottom_panel_mode");

export const setBottomPanelMode = (mode: string): Promise<void> =>
  invoke("set_bottom_panel_mode", { mode });

export const getBottomPanelHeight = (): Promise<number> =>
  invoke("get_bottom_panel_height");

export const setBottomPanelHeight = (height: number): Promise<void> =>
  invoke("set_bottom_panel_height", { height });

// ─── Fixed Panel Configurations ─────────────────────────────
export const getLeftPanelEnabled = (): Promise<boolean> =>
  invoke("get_left_panel_enabled");

export const setLeftPanelEnabled = (enabled: boolean): Promise<void> =>
  invoke("set_left_panel_enabled", { enabled });

export const getRightPanelEnabled = (): Promise<boolean> =>
  invoke("get_right_panel_enabled");

export const setRightPanelEnabled = (enabled: boolean): Promise<void> =>
  invoke("set_right_panel_enabled", { enabled });

export const getTopPanelEnabled = (): Promise<boolean> =>
  invoke("get_top_panel_enabled");

export const setTopPanelEnabled = (enabled: boolean): Promise<void> =>
  invoke("set_top_panel_enabled", { enabled });

export const getBottomPanelEnabled = (): Promise<boolean> =>
  invoke("get_bottom_panel_enabled");

export const setBottomPanelEnabled = (enabled: boolean): Promise<void> =>
  invoke("set_bottom_panel_enabled", { enabled });

export const getRightSidebarWidth = (): Promise<number> =>
  invoke("get_right_sidebar_width");

export const setRightSidebarWidth = (width: number): Promise<void> =>
  invoke("set_right_sidebar_width", { width });

// ─── Projects ─────────────────────────────────────────────
export const getProjects = (): Promise<Project[]> => invoke("get_projects");

export const createProject = (
	name: string,
	rootPath: string,
): Promise<Project> => invoke("create_project", { name, rootPath });

export const deleteProject = (id: string): Promise<void> =>
	invoke("delete_project", { id });

export const renameProject = (
	id: string,
	newName: string,
): Promise<Project> => invoke("rename_project", { id, newName });

export const getProjectAgents = (projectId: string): Promise<AgentInstance[]> =>
	invoke("get_project_agents", { projectId });

export const spawnProjectAgent = (
	projectId: string,
	command: string,
	args: string[],
	envMode: "inherit" | "isolated",
	customEnvs: Record<string, string>,
	pwd?: string,
): Promise<string> =>
	invoke("spawn_project_agent", {
		projectId,
		command,
		args,
		envMode,
		customEnvs,
		pwd,
	});

export const getAgentLogs = (instanceId: string): Promise<string[]> =>
	invoke("get_agent_logs", { instanceId });

export const killAgentProcess = (instanceId: string): Promise<void> =>
	invoke("kill_agent_process", { instanceId });

export const bringAgentToForeground = (instanceId: string): Promise<boolean> =>
	invoke("bring_agent_to_foreground", { instanceId });

export const selectDirectory = (): Promise<string | null> =>
	invoke("select_directory");

export const reorderProjects = (ids: string[]): Promise<void> =>
	invoke("reorder_projects", { ids });

export const getProjectSkills = (projectId: string): Promise<ProjectSkill[]> =>
	invoke("get_project_skills", { projectId });

export const toggleProjectSkill = (
	projectId: string,
	skillName: string,
	enabled: boolean,
	scope?: string,
): Promise<void> =>
	invoke("toggle_project_skill", {
		projectId,
		skillName,
		enabled,
		scope: scope ?? null,
	});

export const importHubSkillToProject = (
	projectId: string,
	skillName: string,
): Promise<ProjectSkill> =>
	invoke("import_hub_skill_to_project", { projectId, skillName });

export const promoteProjectSkillToHub = (
	projectId: string,
	skillName: string,
	scope?: string,
): Promise<string> =>
	invoke("promote_project_skill_to_hub", {
		projectId,
		skillName,
		scope: scope ?? null,
	});

export const deleteProjectSkill = (
	projectId: string,
	skillName: string,
	scope?: string,
): Promise<void> =>
	invoke("delete_project_skill", {
		projectId,
		skillName,
		scope: scope ?? null,
	});

export const scanProjectAgentDocs = (projectId: string): Promise<AgentDoc[]> =>
	invoke("scan_project_agent_docs", { projectId });

export const createProjectAgentDoc = (
	projectId: string,
	relativePath: string,
	docType: string,
): Promise<AgentDoc> =>
	invoke("create_project_agent_doc", { projectId, relativePath, docType });

// ─── Autostart Configurations ──────────────────────────────
export const getAutostart = (): Promise<boolean> => invoke("get_autostart");

export const setAutostart = (enabled: boolean): Promise<void> =>
	invoke("set_autostart", { enabled });

// ─── File Explorer ────────────────────────────────────────
export interface FileEntry {
	name: string;
	path: string;
	is_dir: boolean;
	size: number;
}

export const listProjectFiles = (dirPath: string): Promise<FileEntry[]> =>
	invoke("list_project_files", { dirPath });

export const openFileWithSystem = (filePath: string): Promise<void> =>
	invoke("open_file_with_system", { filePath });
export const openInManager = (itemPath: string): Promise<void> =>
	invoke("open_in_manager", { itemPath });

export const deleteFileEntry = (
	filePath: string,
	isDir: boolean,
): Promise<void> => invoke("delete_file_entry", { filePath, isDir });

export const readTextFile = (filePath: string): Promise<string> =>
	invoke("read_text_file", { filePath });

export const writeTextFile = (
	filePath: string,
	content: string,
): Promise<void> => invoke("write_text_file", { filePath, content });

export const watchEditorFile = (filePath: string): Promise<void> =>
	invoke("editor_watch_file", { filePath });

export const unwatchEditorFile = (filePath: string): Promise<void> =>
	invoke("editor_unwatch_file", { filePath });

export const openUrl = (url: string): Promise<void> =>
	invoke("open_url", { url });

export const getSkippedVersion = (): Promise<string | null> =>
	invoke("get_skipped_version");

export const setSkippedVersion = (version: string | null): Promise<void> =>
	invoke("set_skipped_version", { version });

export const getUpdateCheckInterval = (): Promise<string> =>
	invoke("get_update_check_interval");

export const setUpdateCheckInterval = (interval: string): Promise<void> =>
	invoke("set_update_check_interval", { interval });

export const getLastVersion = (): Promise<string | null> =>
	invoke("get_last_version");

export const setLastVersion = (version: string | null): Promise<void> =>
	invoke("set_last_version", { version });

export const getWhatsNewAggregate = (lastVersion: string, currentVersion: string): Promise<Array<[string, string]>> =>
	invoke("get_whats_new_aggregate", { lastVersion, currentVersion });

export const getWhatsNewAll = (): Promise<Array<[string, string]>> =>
	invoke("get_whats_new_all");

export const isWhatsNewForced = (): Promise<boolean> =>
	invoke("is_whats_new_forced");

// ─── AI Agent Classification ────────────────────────────────
export const scanAndClassifyAgents = (): Promise<ScanResult[]> =>
	invoke("scan_and_classify_agents");

export const createAgentTemplates = (
	agents: Array<[string, string]>,
): Promise<Template[]> =>
	invoke("create_agent_templates", { agents });

export const getAgentSkillMap = (): Promise<Record<string, string>> =>
	invoke("get_agent_skill_map");

export const setAgentSkillMap = (
	skillMap: Record<string, string>,
): Promise<void> => invoke("set_agent_skill_map", { skillMap });

// ─── Agent Status Monitor ───────────────────────────────────
import type { AgentStateInfo, CliInstallStatus } from "./types";

export const pollAgentState = (
	workspaceDir: string,
	ptySessionId?: string,
	agentType?: string,
	projectName?: string,
	terminalTitle?: string,
	isWindowFocused?: boolean,
): Promise<AgentStateInfo | null> => {
	const focused =
		isWindowFocused ??
		(typeof document !== "undefined"
			? document.hasFocus() && document.visibilityState === "visible"
			: undefined);
	return invoke("poll_agent_state", {
		workspaceDir,
		ptySessionId: ptySessionId ?? null,
		agentType: agentType ?? null,
		projectName: projectName ?? null,
		terminalTitle: terminalTitle ?? null,
		isWindowFocused: focused ?? null,
	});
};

// ─── Agent Discovery & Skill Injection ─────────────────────
export const triggerInjectLoomSkills = (): Promise<number> =>
	invoke("trigger_inject_loom_skills");

export const getInjectedSkillPaths = (): Promise<string[]> =>
	invoke("get_injected_skill_paths");

export const getLoomSkillVersion = (): Promise<string> =>
	invoke("get_loom_skill_version");

export const installLoomCli = (): Promise<CliInstallStatus> =>
	invoke("install_loom_cli");

export const getLoomCliStatus = (): Promise<CliInstallStatus> =>
	invoke("get_loom_cli_status");

export const getLoomHomeDir = (): Promise<string> =>
	invoke("get_loom_home_dir");

export const getAgentDiscoveryStatus = (): Promise<AgentDiscoveryStatus> =>
	invoke("get_agent_discovery_status");

export const getAgentConfigPath = (agentName: string): Promise<string> =>
	invoke("get_agent_config_path", { agentName });

export const checkAgentLatestVersion = (agentName: string): Promise<string> =>
	invoke("check_agent_latest_version", { agentName });

export const checkAgentUpdates = (): Promise<AgentUpdateCheckReport> =>
	invoke("check_agent_updates");

export const getSkippedAgentVersions = (): Promise<Record<string, string>> =>
	invoke("get_skipped_agent_versions");

export const skipAgentVersions = (
	entries: Record<string, string>,
): Promise<Record<string, string>> =>
	invoke("skip_agent_versions", { entries });

export const fetchProviderModels = (
	baseUrl: string,
	apiKey: string,
	protocol?: string,
): Promise<FetchedModel[]> =>
	invoke("fetch_provider_models", { baseUrl, apiKey, protocol });

export const configureOpencodeProvider = (
	providerId: string,
	baseUrl: string,
	apiKey: string,
	selectedModels: string[],
	protocol?: string,
	supportsImage?: boolean,
): Promise<void> =>
	invoke("configure_opencode_provider", { providerId, baseUrl, apiKey, selectedModels, protocol, supportsImage });

export const configureMcodeProvider = (
	providerId: string,
	baseUrl: string,
	apiKey: string,
	selectedModels: string[],
	protocol?: string,
	supportsImage?: boolean,
): Promise<void> =>
	invoke("configure_mcode_provider", { providerId, baseUrl, apiKey, selectedModels, protocol, supportsImage });

export const configureAgyProvider = (
	providerId: string,
	baseUrl: string,
	apiKey: string,
	selectedModels: string[],
	protocol?: string,
): Promise<string> =>
	invoke("configure_agy_provider", { providerId, baseUrl, apiKey, selectedModels, protocol });

export const configureZcodeProvider = (
	providerId: string,
	baseUrl: string,
	apiKey: string,
	selectedModels: string[],
	protocol?: string,
	supportsImage?: boolean,
): Promise<void> =>
	invoke("configure_zcode_provider", { providerId, baseUrl, apiKey, selectedModels, protocol, supportsImage });

export const getSelectedProjectId = (): Promise<string | null> =>
	invoke("get_selected_project_id");

export const saveSelectedProjectId = (projectId: string | null): Promise<void> =>
	invoke("save_selected_project_id", { projectId });

export const getProjectTerminals = (projectId: string): Promise<PersistedTerminal[]> =>
	invoke("get_project_terminals", { projectId });

export const saveProjectTerminals = (projectId: string, terminals: PersistedTerminal[]): Promise<void> =>
	invoke("save_project_terminals", { projectId, terminals });

export const getProjectLayout = (projectId: string): Promise<string | null> =>
	invoke("get_project_layout", { projectId });

export const saveProjectLayout = (projectId: string, layout: string | null): Promise<void> =>
	invoke("save_project_layout", { projectId, layout });

export const getProjectTerminalSlots = (projectId: string): Promise<(string | null)[]> =>
	invoke("get_project_terminal_slots", { projectId });

export const saveProjectTerminalSlots = (projectId: string, slots: (string | null)[]): Promise<void> =>
	invoke("save_project_terminal_slots", { projectId, slots });

export const getProjectSplitWeights = (projectId: string): Promise<Record<string, SplitWeights>> =>
	invoke("get_project_split_weights", { projectId });

export const saveProjectSplitWeights = (projectId: string, weights: Record<string, SplitWeights>): Promise<void> =>
	invoke("save_project_split_weights", { projectId, weights });

export const clearProjectTerminals = (projectId: string): Promise<void> =>
	invoke("clear_project_terminals", { projectId });

export const getRestoreTerminals = (): Promise<boolean> =>
	invoke("get_restore_terminals");

export const setRestoreTerminals = (enabled: boolean): Promise<void> =>
	invoke("set_restore_terminals", { enabled });

export const getProjectAgentHistory = (
	projectId: string,
	offset = 0,
	limit = 20
): Promise<AgentHistoryPage> =>
	invoke("get_project_agent_history", { projectId, offset, limit });

export const saveProjectAgentHistory = (projectId: string, entry: AgentHistoryEntry): Promise<void> =>
	invoke("save_project_agent_history", { projectId, entry });

export const deleteProjectAgentHistory = (projectId: string, sessionId: string): Promise<void> =>
	invoke("delete_project_agent_history", { projectId, sessionId });

export const getShellBorderEnabled = (): Promise<boolean> =>
	invoke("get_shell_border_enabled");

export const setShellBorderEnabled = (enabled: boolean): Promise<void> =>
	invoke("set_shell_border_enabled", { enabled });

export const getShellBorderColor = (): Promise<string> =>
	invoke("get_shell_border_color");

export const setShellBorderColor = (color: string): Promise<void> =>
	invoke("set_shell_border_color", { color });

export const getShellBorderWidth = (): Promise<string> =>
	invoke("get_shell_border_width");

export const setShellBorderWidth = (width: string): Promise<void> =>
	invoke("set_shell_border_width", { width });

export const openProjectWindow = (projectId: string, title: string): Promise<void> =>
	invoke("open_project_window", { projectId, title });

export const getOpenProjectWindows = (): Promise<string[]> =>
	invoke("get_open_project_windows");

export const getAgentNotificationEnabled = (): Promise<boolean> =>
	invoke("get_agent_notification_enabled");

export const setAgentNotificationEnabled = (enabled: boolean): Promise<void> =>
	invoke("set_agent_notification_enabled", { enabled });

// ─── Git Project Sync ──────────────────────────────────────
import type { GitProjectStatus, GitPullResult } from "./types";

export const getGitStatus = (
	projectPath: string,
	fetch: boolean = true,
): Promise<GitProjectStatus> =>
	invoke("get_git_status", { projectPath, fetch });

export const pullGitProject = (
	projectPath: string,
): Promise<GitPullResult> =>
	invoke("pull_git_project", { projectPath });


// ─── MCP / Skill / Plugin 控制台 (spec 088/090/091/106/107) ──────────────────────────
import type {
	AgentMcpStatus,
	AgentSkillStatus,
	HubCollectReport,
	HubOverview,
	HubPlugin,
	HubServer,
	HubServerDiff,
	HubSyncReport,
	McpProbeResult,
	PluginDeleteReport,
	PluginHubOverview,
	PluginImportReport,
	PluginSyncReport,
	AutomationHubOverview,
	AutomationRule,
	AutomationRuleInput,
	AutomationRun,
	AutomationArtifactView,
	RegistryPage,
	RegistrySettings,
	RegistrySource,
	SkillHubOverview,
} from "./types";

export const mcpOverview = (): Promise<AgentMcpStatus[]> =>
	invoke("mcp_overview");

export const mcpUpsertEntry = (
	agent: string,
	name: string,
	entry: Record<string, unknown>,
): Promise<string> =>
	invoke("mcp_upsert_entry", { agent, name, entry });

export const mcpDeleteEntry = (agent: string, name: string): Promise<string[]> =>
	invoke("mcp_delete_entry", { agent, name });

export const mcpSetEnabled = (
	agent: string,
	name: string,
	enabled: boolean,
): Promise<string> =>
	invoke("mcp_set_enabled", { agent, name, enabled });

export const mcpProbeEntry = (agent: string, name: string): Promise<McpProbeResult> =>
	invoke("mcp_probe_entry", { agent, name });

// ─── MCP 中转站 (hub, spec 091-087d) ──────────────────────────

export const hubOverview = (): Promise<HubOverview> =>
	invoke("hub_overview");

/** 编辑回填专用：返回含 env/headers 明文值的完整条目（列表面勿用）。 */
export const hubGet = (name: string): Promise<HubServer> =>
	invoke("hub_get", { name });

export const hubUpsert = (name: string, server: HubServer): Promise<void> =>
	invoke("hub_upsert", { name, server });

export const hubDelete = (name: string): Promise<boolean> =>
	invoke("hub_delete", { name });

export const hubSync = (
	agent: string | null = null,
	force: boolean = false,
	server: string | null = null,
): Promise<HubSyncReport> =>
	invoke("hub_sync", { agent, server, force });

export const hubProbeEntry = (name: string): Promise<McpProbeResult> =>
	invoke("hub_probe_entry", { name });

/** 一键收集各 Agent 已注册的原生条目入 hub（spec 093-087f，只写 ~/.loom）。 */
export const hubCollect = (): Promise<HubCollectReport> =>
	invoke("hub_collect");

// ─── MCP 商店 (registry, spec 106) ──────────────────────────

export const mcpRegistryGetSettings = (): Promise<RegistrySettings> =>
	invoke("mcp_registry_get_settings");

export const mcpRegistrySaveSettings = (
	settings: RegistrySettings,
): Promise<RegistrySettings> =>
	invoke("mcp_registry_save_settings", { settings });

export const mcpRegistrySearch = (
	source: RegistrySource,
	query: string | null = null,
	cursor: string | null = null,
	limit: number | null = null,
	customUrl: string | null = null,
): Promise<RegistryPage> =>
	invoke("mcp_registry_search", { source, query, cursor, limit, customUrl });

export const mcpRegistryRefreshRuntimes = (): Promise<string[]> =>
	invoke("mcp_registry_refresh_runtimes");

export const skillsOverview = (): Promise<AgentSkillStatus[]> =>
	invoke("skills_overview");

export const skillSetEnabled = (
	agent: string,
	name: string,
	enabled: boolean,
): Promise<string> =>
	invoke("skill_set_enabled", { agent, name, enabled });

export const skillInspectDir = (
	dirPath: string,
): Promise<import("./types").SkillInspectDetail> =>
	invoke("skill_inspect_dir", { dirPath });

// ─── Skill 中转站 (spec 095-087h) ──────────────────────────

export const skillHubOverview = (): Promise<SkillHubOverview> =>
	invoke("skill_hub_overview");

export const skillHubUpsert = (
	name: string,
	targets: string[],
	enabled: boolean,
	description?: string | null,
	body?: string | null,
	fromDir?: string | null,
): Promise<string> =>
	invoke("skill_hub_upsert", {
		name,
		description: description ?? null,
		body: body ?? null,
		fromDir: fromDir ?? null,
		targets,
		enabled,
	});

export const skillHubDelete = (name: string): Promise<boolean> =>
	invoke("skill_hub_delete", { name });

export const skillHubDiff = (): Promise<HubServerDiff[]> =>
	invoke("skill_hub_diff");

export const skillHubSync = (
	agent: string | null = null,
	force: boolean = false,
	skill: string | null = null,
): Promise<HubSyncReport> =>
	invoke("skill_hub_sync", { agent, skill, force });

export const skillHubCollect = (): Promise<HubCollectReport> =>
	invoke("skill_hub_collect");

export const skillHubSetGroup = (
	names: string[],
	group: string | null,
): Promise<number> =>
	invoke("skill_hub_set_group", { names, group });

export const skillHubRenameGroup = (
	oldGroup: string,
	newGroup: string | null,
): Promise<number> =>
	invoke("skill_hub_rename_group", { oldGroup, newGroup });

export const skillHubSetEnabledBatch = (
	names: string[],
	enabled: boolean,
): Promise<number> =>
	invoke("skill_hub_set_enabled_batch", { names, enabled });

// ─── Plugin 中转站 (spec 107) ──────────────────────────

export const pluginHubOverview = (): Promise<PluginHubOverview> =>
	invoke("plugin_hub_overview");

export const pluginHubGet = (name: string): Promise<HubPlugin> =>
	invoke("plugin_hub_get", { name });

export const pluginHubUpsert = (name: string, plugin: HubPlugin): Promise<void> =>
	invoke("plugin_hub_upsert", { name, plugin });

export const pluginHubDelete = (
	name: string,
	purgeExclusive: boolean = false,
): Promise<PluginDeleteReport> =>
	invoke("plugin_hub_delete", { name, purgeExclusive });

export const pluginHubImportDir = (
	dir: string,
	name: string | null = null,
	targets: string[] = ["all"],
	enabled: boolean = true,
): Promise<PluginImportReport> =>
	invoke("plugin_hub_import_dir", { dir, name, targets, enabled });

export const pluginHubDiff = (): Promise<HubServerDiff[]> =>
	invoke("plugin_hub_diff");

export const pluginHubSync = (
	agent: string | null = null,
	force: boolean = false,
	plugin: string | null = null,
): Promise<PluginSyncReport> =>
	invoke("plugin_hub_sync", { agent, plugin, force });

// ─── Automations 中转站与调度 (spec 086) ──────────────────

export const automationHubOverview = (): Promise<AutomationHubOverview> =>
	invoke("automation_hub_overview");

export const automationUpsert = (input: AutomationRuleInput): Promise<AutomationRule> =>
	invoke("automation_upsert", { input });

export const automationDelete = (
	id: string,
	purgeRuns: boolean = false,
): Promise<boolean> =>
	invoke("automation_delete", { id, purgeRuns });

export const automationSetEnabled = (
	id: string,
	enabled: boolean,
): Promise<AutomationRule> =>
	invoke("automation_set_enabled", { id, enabled });

export const automationReorder = (ids: string[]): Promise<void> =>
	invoke("automation_reorder", { ids });

export const automationSetGlobalPaused = (paused: boolean): Promise<boolean> =>
	invoke("automation_set_global_paused", { paused });

export const automationSetFeatureEnabled = (enabled: boolean): Promise<boolean> =>
	invoke("automation_set_feature_enabled", { enabled });

export const automationRunNow = (id: string): Promise<boolean> =>
	invoke("automation_run_now", { id });

export const automationCancelRun = (id: string): Promise<boolean> =>
	invoke("automation_cancel_run", { id });

export const automationListRuns = (id: string): Promise<AutomationRun[]> =>
	invoke("automation_list_runs", { id });

export const automationReadArtifact = (
	id: string,
	runId: string | null = null,
): Promise<AutomationArtifactView> =>
	invoke("automation_read_artifact", { id, runId });

export const automationOpenRunDir = (
	id: string,
	runId: string | null = null,
): Promise<void> =>
	invoke("automation_open_run_dir", { id, runId });

// ─── Loom Plugins ─────────────────────────────────────────
export const listUiPlugins = (): Promise<UiPluginView[]> =>
	invoke("ui_plugin_list");

export const createUiPlugin = (
	id: string,
	name: string,
	description?: string | null,
	dataRoots?: string[],
	projectIds?: string[],
	permissions?: UiPluginPermission[],
	projectId?: string | null,
): Promise<UiPluginView> =>
	invoke("ui_plugin_create", {
		id,
		name,
		description: description ?? null,
		dataRoots: dataRoots ?? [],
		projectIds: projectIds ?? [],
		permissions: permissions ?? [],
		projectId: projectId ?? null,
	});

export const updateUiPlugin = (
	id: string,
	name: string,
	description?: string | null,
	entry?: string | null,
	dataRoots?: string[],
	projectIds?: string[],
	permissions?: UiPluginPermission[],
	projectId?: string | null,
): Promise<UiPluginView> =>
	invoke("ui_plugin_update", {
		id,
		name,
		description: description ?? null,
		entry: entry ?? null,
		dataRoots: dataRoots ?? [],
		projectIds: projectIds ?? [],
		permissions: permissions ?? [],
		projectId: projectId ?? null,
	});

export const deleteUiPlugin = (
	id: string,
	projectId?: string | null,
): Promise<void> =>
	invoke("ui_plugin_delete", { id, projectId: projectId ?? null });

export const readUiPluginData = (
	id: string,
	path: string,
	projectId?: string | null,
): Promise<UiPluginDataRead> =>
	invoke("ui_plugin_read_data", { id, path, projectId: projectId ?? null });

export const writeUiPluginData = (
	id: string,
	path: string,
	content: string,
	expectedMtimeMs?: number | null,
	projectId?: string | null,
): Promise<UiPluginDataWrite> =>
	invoke("ui_plugin_write_data", {
		id,
		path,
		content,
		expectedMtimeMs: expectedMtimeMs ?? null,
		projectId: projectId ?? null,
	});

export const listUiPluginDir = (
	id: string,
	path?: string | null,
	projectId?: string | null,
): Promise<UiPluginDirEntry[]> =>
	invoke("ui_plugin_list_dir", { id, path: path ?? null, projectId: projectId ?? null });

export const syncUiPluginWatches = (): Promise<void> =>
	invoke("ui_plugin_watch_sync");

export const openUiPluginDir = (
	id: string,
	projectId?: string | null,
): Promise<void> =>
	invoke("ui_plugin_open_dir", { id, projectId: projectId ?? null });

export const openUiPluginUrl = (
	id: string,
	url: string,
	projectId?: string | null,
): Promise<void> =>
	invoke("ui_plugin_open_url", { id, url, projectId: projectId ?? null });

export const kvGetUiPlugin = (
	id: string,
	key: string,
	projectId?: string | null,
): Promise<unknown> =>
	invoke("ui_plugin_kv_get", { id, key, projectId: projectId ?? null });

export const kvSetUiPlugin = (
	id: string,
	key: string,
	value: unknown,
	projectId?: string | null,
): Promise<void> =>
	invoke("ui_plugin_kv_set", { id, key, value, projectId: projectId ?? null });

export const kvDeleteUiPlugin = (
	id: string,
	key: string,
	projectId?: string | null,
): Promise<boolean> =>
	invoke("ui_plugin_kv_delete", { id, key, projectId: projectId ?? null });

export const kvKeysUiPlugin = (
	id: string,
	projectId?: string | null,
): Promise<string[]> =>
	invoke("ui_plugin_kv_keys", { id, projectId: projectId ?? null });

export const httpRequestUiPlugin = (
	id: string,
	options: UiPluginHttpOptions,
	projectId?: string | null,
): Promise<UiPluginHttpResponse> =>
	invoke("ui_plugin_http_request", { id, options, projectId: projectId ?? null });

export const httpStreamUiPlugin = (
	id: string,
	options: UiPluginHttpOptions,
	projectId?: string | null,
): Promise<UiPluginHttpStreamStart> =>
	invoke("ui_plugin_http_stream", { id, options, projectId: projectId ?? null });

export const downloadToFileUiPlugin = (
	id: string,
	options: UiPluginDownloadOptions,
	projectId?: string | null,
): Promise<UiPluginDownloadResult> =>
	invoke("ui_plugin_download_to_file", { id, options, projectId: projectId ?? null });

export const abortRequestUiPlugin = (
	id: string,
	requestId: string,
	projectId?: string | null,
): Promise<boolean> =>
	invoke("ui_plugin_abort_request", { id, requestId, projectId: projectId ?? null });

export const clearCookiesUiPlugin = (
	id: string,
	domain?: string | null,
	projectId?: string | null,
): Promise<number> =>
	invoke("ui_plugin_clear_cookies", { id, domain: domain ?? null, projectId: projectId ?? null });

export const execUiPlugin = (
	id: string,
	options: UiPluginExecOptions,
	projectId?: string | null,
): Promise<UiPluginExecResult> =>
	invoke("ui_plugin_exec", { id, options, projectId: projectId ?? null });

export const spawnUiPlugin = (
	id: string,
	options: UiPluginSpawnOptions,
	projectId?: string | null,
): Promise<UiPluginProcessInfo> =>
	invoke("ui_plugin_spawn", { id, options, projectId: projectId ?? null });

export const killProcessUiPlugin = (
	id: string,
	procId: string,
	projectId?: string | null,
): Promise<boolean> =>
	invoke("ui_plugin_kill_process", { id, procId, projectId: projectId ?? null });

export const listProcessesUiPlugin = (
	id: string,
	projectId?: string | null,
): Promise<UiPluginProcessInfo[]> =>
	invoke("ui_plugin_list_processes", { id, projectId: projectId ?? null });

export const cleanupUiPlugin = (
	id: string,
	projectId?: string | null,
): Promise<void> =>
	invoke("ui_plugin_cleanup", { id, projectId: projectId ?? null });
