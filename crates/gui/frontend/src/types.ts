// TypeScript types matching Rust core models exactly

export type Page = "workspace" | "settings" | "agents" | "hermes";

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
  source: string;
  skill_path: string;
  computed_hash: string;
}

export interface AgentDoc {
  relative_path: string;
  absolute_path: string;
  file_name: string;
}

export interface GlobalSkillTemplate {
  id: string;
  name: string;
  description: string;
  content: string;
  files: Record<string, string>;
}

export interface GlobalDocTemplate {
  id: string;
  alias: string;
  default_filename: string;
  content: string;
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

export type AgentState = 'running' | 'waiting' | 'error' | 'agent_call' | 'question';

export interface AgentStateInfo {
  state: AgentState;
  session_id: string;
  session_title?: string;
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
}

export interface AgentHistoryEntry {
  session_id: string;
  title: string;
  session_title?: string;
  agent_type: string; // "mcode" | "opencode"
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

export interface LeaderCandidate {
  ref_id: string;
  display_name: string;
  kind: 'template' | 'tool' | string;
  cli_name: string;
  acp_args: string[];
}

export interface LoomAgentConfig {
  leader_ref: string;
  system_prompt?: string | null;
  worker_timeout_secs: number;
}

export interface LoomAgentPermissionOption {
  option_id: string;
  name: string;
  kind: string;
}

export interface LoomAgentPendingPermission {
  request_id: string;
  tool_name: string;
  title: string;
  description: string;
  options: LoomAgentPermissionOption[];
}

export interface LoomAgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LoomAgentUiMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'error' | 'system' | string;
  content: string;
  tool_calls?: LoomAgentToolCall[];
  tool_name?: string;
  tool_call_id?: string;
  timestamp_ms: number;
}

export interface LoomAgentWorkerView {
  worker_id: string;
  project_id: string;
  template_name: string;
  cli_name: string;
  driver: 'acp' | 'pty' | string;
  pty_session_id?: string | null;
  status: 'running' | 'waiting' | 'completed' | 'error' | 'stopped' | string;
  read_only: boolean;
  output_preview: string;
  created_at_ms: number;
}

export interface LoomAgentStateSnapshot {
  project_id: string;
  running: boolean;
  thinking?: boolean;
  messages: LoomAgentUiMessage[];
  workers: LoomAgentWorkerView[];
  pending_permission?: LoomAgentPendingPermission | null;
}

export interface WorkerSpawnedEvent {
  project_id: string;
  session_id: string;
  title: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  is_opencode: boolean;
}

declare global {
  interface Window {
    __LOOM_PROJECT_WINDOW__?: ProjectWindowInitData;
  }
}



