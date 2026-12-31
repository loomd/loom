// TypeScript types matching Rust core models exactly
import type { AgentType } from './utils';

export type Page = "workspace" | "settings" | "hermes" | "console" | "automations";

export interface CliTool {
  id: string;
  name: string;
  path: string;
  version: string;
  category_id?: string;
  custom_env: Record<string, string>;
  custom_args?: string[];
  is_agent: boolean;
  alias?: string;
}

export interface Category {
  id: string;
  name: string;
  description: string;
}

export interface GlobalEnvVar {
  id: string;
  key: string;
  value: string;
  description: string;
}

export interface Template {
  id: string;
  cli_id: string;
  name: string;
  args: string[];
  env: Record<string, string>;
  env_var_ids: string[];
  pwd?: string;
  last_run?: string;
  env_mode?: 'inherit' | 'isolated';
  color?: string | null;
}

export interface ActiveInstance {
  instance_id: string;
  pid: number;
  template_id: string;
}

export type InstanceStatus = 'running' | 'stopped' | 'failed';

export interface LogEvent {
  instance_id: string;
  stream: 'stdout' | 'stderr';
  chunk: string;
}

export interface StatusEvent {
  instance_id: string;
  status: InstanceStatus;
  exit_code?: number;
}

export interface RunningInstance {
  instance_id: string;
  template: Template;
  tool: CliTool;
  status: InstanceStatus;
  logs: LogEvent[];
  exit_code?: number;
  started_at: Date;
}

export interface Project {
  id: string;
  name: string;
  root_path: string;
  env_profiles: Record<string, Record<string, string>>;
  quick_commands: Template[];
}

export interface ProjectSkill {
  name: string;
  enabled: boolean;
  scope: string;
  dir_path: string;
  skill_md_path?: string;
  description?: string;
  version?: string;
  file_count: number;
  in_hub: boolean;
}

export interface AgentDoc {
  relative_path: string;
  absolute_path: string;
  file_name: string;
}

export interface AgentInstance {
  id: string;
  project_id: string;
  command: string;
  arguments: string[];
  status: 'running' | 'success' | 'failed' | 'interrupted';
  env_mode: 'inherit' | 'isolated';
  custom_envs: Record<string, string>;
  start_time: string;
  end_time?: string;
  pid?: number;
}

export interface ScanResult {
  name: string;
  path: string;
  is_agent: boolean;
  provider: string | null;
  is_installed: boolean;
  is_registered: boolean;
  tool_id: string | null;
}

export type AgentState = 'thinking' | 'running' | 'waiting' | 'error' | 'agent_call' | 'question';

export interface AgentStateInfo {
  state: AgentState;
  session_id: string;
  session_title?: string;
  agent_type?: AgentType;
}

/** 后端在系统通知被点击时回传的定位信息 */
export interface AgentNotificationPayload {
	/** 触发通知的项目工作区根目录 */
	project_root: string;
	/** 触发通知的 PTY 会话 ID */
	pty_session_id: string;
	/** completed / question / error */
	trigger: 'completed' | 'question' | 'error';
	/** 通知标题，用于无法定位时的提示 */
	title: string;
}

export interface AgentConfigFile {
  label: string;
  path: string;
}

export interface SingleAgentDiscovery {
  name: string;
  installed: boolean;
  version?: string;
  executable_path?: string;
  config_path?: string;
  extra_config_paths?: AgentConfigFile[];
  install_command: string;
  download_url: string;
  install_source?: string;
  update_command?: string;
}

export interface AgentUpdateCheckItem {
  name: string;
  installed: boolean;
  current_version?: string | null;
  latest_version?: string | null;
  has_update: boolean;
  executable_path?: string | null;
  install_source: string;
  update_command: string;
  requires_npm: boolean;
  error?: string | null;
}

export interface AgentUpdateCheckReport {
  agents: AgentUpdateCheckItem[];
  npm_installed: boolean;
  checked_at: number;
}

export interface AgentDiscoveryStatus {
  agents: SingleAgentDiscovery[];
  npm_installed: boolean;
  npm_path?: string;
  node_install_command: string;
  node_download_url: string;
}

export interface CliInstallStatus {
  installed: boolean;
  version: string;
  bundled_version: string;
  bin_dir: string;
  cli_path: string;
  is_dev: boolean;
}

export interface FetchedModel {
  id: string;
  name: string;
}

export interface SplitWeights {
  col: number[];
  row: number[];
}

export interface PersistedTerminal {
  id: string;
  title: string;
  cwd: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  is_opencode?: boolean;
  opencode_session_id?: string;
  initial_command?: string;
  tab_type?: 'terminal' | 'plugin' | 'model-config' | 'agents-skills' | 'files';
  plugin_id?: string;
  plugin_scope?: 'global' | 'project';
  plugin_project_id?: string | null;
}

export interface AgentHistoryEntry {
  session_id: string;
  title: string;
  session_title?: string;
  agent_type: string; // "mcode" | "opencode" | "agy" | "zcode" | "traecli"
  cwd: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  last_seen: number; // Unix 秒
}

export interface AgentHistoryPage {
  items: AgentHistoryEntry[];
  total: number;
  has_more: boolean;
}

export interface GitProjectStatus {
  is_git: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  is_dirty: boolean;
  last_checked: number;
  error: string | null;
}

export interface GitPullResult {
  success: boolean;
  message: string;
  status: GitProjectStatus | null;
}

export interface McodeAuthInfo {
  isLoggedIn: boolean;
  region: string | null;
  status: string;
  expiresAtMs: number | null;
}

export interface ProjectWindowInitData {
  projectId: string;
  windowType: 'project';
}

/**
 * 文件读取失败时后端返回的结构化错误（对应 Rust `FileReadError`）。
 * `code` 与语言无关，用于程序化判断；`message` 为已本地化的可展示文案。
 */
export interface FileReadError {
  code: 'file_not_found' | 'is_directory' | 'io_error';
  message: string;
}

// ─── MCP / Skill 控制台（spec 088/090，对齐 loom-core::mcp / skill_console）───

export type McpTransport = 'stdio' | 'http' | 'unknown';

export interface McpSourceView {
  path: string;
  role: 'primary' | 'fallback' | 'legacy';
  read_state: 'ok' | 'missing' | 'parse_error' | 'bad_shape';
  active: boolean;
  writable: boolean;
  entry_count: number;
}

export interface McpEntryView {
  name: string;
  transport: McpTransport;
  target: string;
  enabled: boolean | null;
  source_path: string;
  raw: Record<string, unknown>;
}

export interface AgentMcpStatus {
  agent: string;
  capability: 'writable' | 'unsupported';
  toggle_supported: boolean;
  sources: McpSourceView[];
  entries: McpEntryView[];
  note_code: string | null;
  note_detail: string | null;
}

export interface McpProbeResult {
  agent: string;
  name: string;
  /** "alive" | "dead" */
  state: 'alive' | 'dead';
  /** 结构化原因码（alive 时为空串） */
  code: string;
  /** 技术细节：alive 为 serverInfo 摘要，dead 为原始错误 */
  detail: string;
  latency_ms: number;
}

// ─── MCP 中转站（hub，spec 091/092）──────────────────────────

export interface HubServer {
  /** "stdio" | "http" | "sse" */
  transport: string;
  command: string | null;
  args: string[];
  env: Record<string, string>;
  url: string | null;
  headers: Record<string, string>;
  enabled: boolean;
  /** 目标 Agent 名数组；["all"] 表示全部已适配 Agent */
  targets: string[];
}

export interface AgentSyncState {
  agent: string;
  /** synced | pending | pending_update | conflict | env_missing | invalid | pending_remove | clean */
  state: string;
  detail: string;
}

export interface HubServerView {
  name: string;
  transport: string;
  command: string | null;
  args: string[];
  url: string | null;
  enabled: boolean;
  targets: string[];
  /** 敏感值仅露键名（088 遮蔽惯例） */
  env_keys: string[];
  header_keys: string[];
  states: AgentSyncState[];
}

export interface HubOverview {
  hub_file: string;
  ledger_file: string;
  servers: HubServerView[];
}

export interface HubServerDiff {
  name: string;
  states: AgentSyncState[];
}

export interface HubSyncAction {
  server: string;
  agent: string;
  /** written | forced | removed | skipped | failed */
  action: string;
  state: string;
  detail: string;
}

export interface HubSyncReport {
  actions: HubSyncAction[];
  written: number;
  removed: number;
  skipped: number;
  failed: number;
}

/** 收集结果（spec 093-087f）：仅计数与条目名，不含明文值。 */
export interface HubCollectReport {
  imported: number;
  names: string[];
  skipped_existing: number;
  skipped_disabled: number;
  conflicts: number;
  failed: number;
}

// ─── MCP 商店（registry，spec 106）──────────────────────────

export type RegistrySource = 'curated' | 'github' | 'official' | 'custom';
export type RegistrySortBy = 'default' | 'stars' | 'recent' | 'name';

export interface RegistrySettings {
  default_source: RegistrySource;
  custom_url: string | null;
  last_sync_targets: string[];
  detected_runtimes?: string[] | null;
}

export interface RegistryInputVar {
  name: string;
  label: string;
  description: string;
  required: boolean;
  secret: boolean;
  default_value: string | null;
  value_template: string | null;
  placeholder: string | null;
  kind: 'arg' | 'env' | 'header' | 'url_var' | string;
  suggested_loom_key: string | null;
}

export interface RegistryInstallOption {
  id: string;
  label: string;
  kind: 'stdio' | 'http' | 'sse' | string;
  runtime: string | null;
  package_type: string | null;
  command: string | null;
  args_template: string[];
  env_template: Record<string, string>;
  url_template: string | null;
  headers_template: Record<string, string>;
  inputs: RegistryInputVar[];
}

export interface RegistryServerItem {
  id: string;
  suggested_name: string;
  title: string;
  description: string;
  description_zh: string | null;
  category: string;
  source: RegistrySource | string;
  version: string | null;
  official_verified: boolean;
  stars: number | null;
  updated_at?: string | null;
  website_url: string | null;
  repository_url: string | null;
  install_options: RegistryInstallOption[];
}

export interface RegistryPage {
  source: RegistrySource | string;
  items: RegistryServerItem[];
  next_cursor: string | null;
  total_count: number | null;
  available_runtimes: string[];
}

export interface SkillView {
  name: string;
  dir_path: string;
  skill_md_path: string | null;
  state: 'enabled' | 'disabled' | 'missing_md';
  description: string | null;
  version: string | null;
}

export interface AgentSkillStatus {
  agent: string;
  root_path: string;
  root_exists: boolean;
  editable: boolean;
  skills: SkillView[];
}

export interface HubSkillView {
  name: string;
  dir_path: string;
  skill_md_path: string | null;
  description: string | null;
  version: string | null;
  enabled: boolean;
  targets: string[];
  group?: string | null;
  file_count: number;
  states: AgentSyncState[];
}

export interface SkillFileEntry {
  rel_path: string;
  abs_path: string;
  size: number;
  is_main: boolean;
}

export interface SkillInspectDetail {
  name: string;
  dir_path: string;
  state: 'enabled' | 'disabled' | 'missing_md' | string;
  description: string | null;
  version: string | null;
  files: SkillFileEntry[];
}

export interface SkillHubOverview {
  hub_file: string;
  ledger_file: string;
  skills_dir: string;
  skills: HubSkillView[];
}

// ─── Plugin 中转站（plugin_hub, spec 107）──────────────────────────

export interface HubPlugin {
  description?: string | null;
  version?: string | null;
  mcps: string[];
  skills: string[];
  enabled: boolean;
  targets: string[];
}

export interface HubPluginView {
  name: string;
  description: string | null;
  version: string | null;
  mcps: string[];
  skills: string[];
  missing_mcps: string[];
  missing_skills: string[];
  enabled: boolean;
  targets: string[];
  states: AgentSyncState[];
}

export interface PluginHubOverview {
  hub_file: string;
  plugins: HubPluginView[];
}

export interface PluginDeleteReport {
  removed: boolean;
  purged_mcps: string[];
  purged_skills: string[];
}

export interface PluginImportReport {
  name: string;
  imported_mcps: string[];
  imported_skills: string[];
}

export interface PluginSyncReport {
  mcp: HubSyncReport;
  skill: HubSyncReport;
  written: number;
  removed: number;
  skipped: number;
  failed: number;
}

// ─── Automations 中转站与进程内调度 (spec 086) ─────────────

export type AutomationMode = "agent_prompt" | "command";

export type ConflictPolicy = "skip" | "replace";

export type AutomationRunStatus =
  | "running"
  | "success"
  | "failed"
  | "timeout"
  | "blocked"
  | "cancelled";

export interface AutomationRule {
  id: string;
  name: string;
  description?: string | null;
  enabled: boolean;
  project_id: string;
  template_id: string;
  mode: AutomationMode;
  payload: string;
  cron: string;
  timezone: string;
  timeout_secs: number;
  conflict_policy: ConflictPolicy;
  notify_on_success: boolean;
  retain_runs: number;
  created_at: string;
  updated_at: string;
}

export interface AutomationRuleInput {
  id?: string | null;
  name: string;
  description?: string | null;
  enabled?: boolean | null;
  project_id: string;
  template_id: string;
  mode?: AutomationMode | null;
  payload: string;
  cron: string;
  timezone?: string | null;
  timeout_secs?: number | null;
  conflict_policy?: ConflictPolicy | null;
  notify_on_success?: boolean | null;
  retain_runs?: number | null;
}

export interface AutomationRun {
  id: string;
  automation_id: string;
  trigger: string;
  status: AutomationRunStatus;
  started_at: string;
  finished_at?: string | null;
  duration_ms?: number | null;
  exit_code?: number | null;
  summary: string;
  has_artifact: boolean;
  run_dir: string;
  error?: string | null;
}

export interface AutomationRuleView extends AutomationRule {
  project_name: string | null;
  project_root: string | null;
  template_name: string | null;
  cli_name: string | null;
  cli_path: string | null;
  agent_kind: string | null;
  resolved_preview: string | null;
  next_run_at: string | null;
  last_run: AutomationRun | null;
  run_count: number;
  is_running: boolean;
  config_error: string | null;
}

export interface AutomationHubOverview {
  hub_file: string;
  feature_enabled: boolean;
  global_paused: boolean;
  rules: AutomationRuleView[];
}

export interface AutomationArtifactView {
  run_id: string;
  automation_id: string;
  run_dir: string;
  result_md: string | null;
  output_log: string;
  result_truncated: boolean;
  log_truncated: boolean;
}

export type UiPluginPermission =
  | 'net'
  | 'openUrl'
  | 'exec'
  | 'spawn'
  | 'fs:all'
  | 'kv';

export type UiPluginScope = 'global' | 'project';

export interface UiPluginView {
  id: string;
  name: string;
  description: string | null;
  entry: string;
  icon: string | null;
  version: string | null;
  dirPath: string;
  entryPath: string;
  entryExists: boolean;
  dataRoots: string[];
  projectIds: string[];
  permissions: UiPluginPermission[];
  manifestError: string | null;
  scope?: UiPluginScope;
  projectId?: string | null;
  projectName?: string | null;
}

export interface UiPluginHttpOptions {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  responseType?: 'auto' | 'text' | 'base64';
  timeoutMs?: number;
  followRedirects?: boolean;
  useCookieJar?: boolean;
  requestId?: string;
}

export interface UiPluginHttpResponse {
  requestId: string;
  status: number;
  statusText: string;
  url: string;
  headers: Record<string, string>;
  setCookies: string[];
  body: string;
  isBase64: boolean;
}

export interface UiPluginHttpStreamStart {
  requestId: string;
}

export interface UiPluginHttpChunkEvent {
  pluginId: string;
  projectId?: string | null;
  requestId: string;
  event: 'meta' | 'chunk' | 'done' | 'error';
  status?: number;
  statusText?: string;
  url?: string;
  headers?: Record<string, string>;
  data?: string;
  isBase64?: boolean;
  cancelled?: boolean;
  error?: string;
}

export interface UiPluginDownloadOptions {
  url: string;
  savePath: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: string;
  timeoutMs?: number;
  followRedirects?: boolean;
  useCookieJar?: boolean;
  requestId?: string;
}

export interface UiPluginDownloadResult {
  requestId: string;
  path: string;
  bytes: number;
  status: number;
  url: string;
  contentType: string | null;
}

export interface UiPluginDownloadProgressEvent {
  pluginId: string;
  projectId?: string | null;
  requestId: string;
  received: number;
  total: number | null;
  done: boolean;
  cancelled: boolean;
}

export interface UiPluginExecOptions {
  cmd: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  requestId?: string;
}

export interface UiPluginExecResult {
  requestId: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
}

export interface UiPluginSpawnOptions {
  cmd: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  procId?: string;
}

export interface UiPluginProcessInfo {
  procId: string;
  pid: number;
  cmd: string;
  args: string[];
  startedAtMs: number;
}

export interface UiPluginProcOutputEvent {
  pluginId: string;
  projectId?: string | null;
  procId: string;
  stream: 'stdout' | 'stderr';
  data: string;
}

export interface UiPluginProcExitEvent {
  pluginId: string;
  projectId?: string | null;
  procId: string;
  exitCode: number | null;
}

export interface UiPluginDataRead {
  path: string;
  content: string;
  mtimeMs: number;
}

export interface UiPluginDataWrite {
  path: string;
  mtimeMs: number;
}

export interface UiPluginDirEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mtimeMs: number;
}

export interface UiPluginsChangedEvent {
  pluginIds: string[];
  projectId?: string | null;
  manifestChanged: boolean;
  assetChanged: boolean;
  dataPaths: string[];
}

export interface UiPluginDataChangedEvent {
  pluginIds: string[];
  projectId?: string | null;
  paths: string[];
}

declare global {
  interface Window {
    __LOOM_PROJECT_WINDOW__?: ProjectWindowInitData;
  }
}



