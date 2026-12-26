/**
 * MCP / Skill 控制台（spec 089-087b / 090-087c / 097-ethereal-ui）。
 *
 * 宽屏保持左右均分分栏，窄屏（容器宽度 <= 860px）自动切换为上下两屏
 * （管理面板在上，测试台/模板在下；模板态紧凑、终端态支持拖拽调整高度与折叠）：
 * 左侧/下方默认展示运行模板列表，点击模板直接启动 CLI Agent 测试台终端
 * （顶部 tab 标题栏可关闭，关闭后回到模板列表；页面保活期间会话不中断）；
 * 右侧/上方为 MCP / Skill 可视化管理面板，MCP 与 Skill 子 tab 均默认选中「中转站」，
 * 视图切换始终由用户手动控制（不随模板联动）。顶部条带支持窗口拖拽。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import {
  getCliTools,
  getTemplates,
  getGlobalEnvVars,
  getLoomHomeDir,
  mcpOverview,
  mcpUpsertEntry,
  mcpDeleteEntry,
  mcpSetEnabled,
  mcpProbeEntry,
  mcpRegistryGetSettings,
  hubOverview,
  hubGet,
  hubUpsert,
  hubDelete,
  hubSync,
  hubProbeEntry,
  hubCollect,
  skillsOverview,
  skillSetEnabled,
  skillHubOverview,
  skillHubUpsert,
  skillHubDelete,
  skillHubSync,
  skillHubCollect,
  skillHubSetGroup,
  skillHubRenameGroup,
  skillHubSetEnabledBatch,
  pluginHubOverview,
  pluginHubGet,
  pluginHubUpsert,
  pluginHubDelete,
  pluginHubImportDir,
  pluginHubSync,
  selectDirectory,
} from '../api';
import { formatCommandLine, mergeCliArgs, splitCommandLine } from '../utils';
import { TerminalTab } from '../components/TerminalTab';
import { SkillInspectorModal } from '../components/SkillInspectorModal';
import { McpStorePane, type McpStoreSnapshot } from '../components/McpStorePane';
import { SecretEntryModal, SecretsPane, type SecretDraft } from '../components/SecretsPane';
import { UiPluginEntryModal, UiPluginsPane, type UiPluginDraft } from '../components/UiPluginsPane';
import { listUiPlugins } from '../api';
import type { UiPluginView } from '../types';
import { AgentIcon } from '../components/AgentIcon';
import WindowControlButtons from '../components/WindowControlButtons';
import type {
  AgentMcpStatus,
  AgentSkillStatus,
  AgentSyncState,
  CliTool,
  GlobalEnvVar,
  HubOverview,
  HubPlugin,
  HubPluginView,
  HubServer,
  HubServerView,
  HubSkillView,
  McpEntryView,
  McpProbeResult,
  PluginHubOverview,
  Project,
  RegistrySettings,
  SkillHubOverview,
  Template,
} from '../types';

interface Props {
  active: boolean;
  projects: Project[];
  theme: 'day' | 'gray';
  fontSize?: string | number;
  fontFamily?: string;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
}

interface ConsoleSession {
  id: string;
  title: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

interface EntryDraft {
  mode: 'add' | 'edit';
  agent: string;
  entry?: McpEntryView;
  managedByHub?: boolean;
}

const rawString = (raw: Record<string, unknown> | undefined, key: string): string => {
  const v = raw?.[key];
  return typeof v === 'string' ? v : '';
};

const rawRecordToLines = (raw: Record<string, unknown> | undefined, key: string): string => {
  const v = raw?.[key];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return '';
  return Object.entries(v as Record<string, unknown>)
    .filter(([, val]) => typeof val === 'string')
    .map(([k, val]) => `${k}=${val as string}`)
    .join('\n');
};

const linesToRecord = (text: string): Record<string, string> | null => {
  const out: Record<string, string> = {};
  let any = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf('=');
    if (idx <= 0) continue;
    out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
    any = true;
  }
  return any ? out : null;
};

const commandToText = (raw: Record<string, unknown> | undefined): string => {
  const cmd = raw?.command;
  if (Array.isArray(cmd)) {
    return formatCommandLine(cmd.filter((c): c is string => typeof c === 'string'));
  }
  // mcode/zcode/agy 形态：command 是字符串，参数在 args 数组里，回环为引号安全单行文本。
  if (typeof cmd === 'string' && cmd.trim()) {
    const args = Array.isArray(raw?.args) ? (raw!.args as unknown[]).filter((a): a is string => typeof a === 'string') : [];
    return formatCommandLine([cmd.trim(), ...args]);
  }
  return '';
};

function summarizeHubStates(items: { states: AgentSyncState[] }[]) {
  let conflicts = 0;
  let pending = 0;
  for (const item of items) {
    for (const st of item.states) {
      if (st.state === 'conflict' || st.state === 'env_missing' || st.state === 'invalid') {
        conflicts += 1;
      } else if (st.state === 'pending' || st.state === 'pending_update' || st.state === 'pending_remove') {
        pending += 1;
      }
    }
  }
  return { total: items.length, conflicts, pending };
}

type SkillHubFilterStatus = 'all' | 'enabled' | 'disabled' | 'attention';
type SkillHubSortBy = 'enabled-first' | 'disabled-first' | 'issues-first' | 'name-asc' | 'name-desc';
type SkillHubViewMode = 'compact' | 'detailed';
type SkillHubGroupBy = 'custom' | 'none';

const SKILL_HUB_VIEW_KEY = 'loom.ext.skillHub.viewMode';
const SKILL_HUB_SORT_KEY = 'loom.ext.skillHub.sortBy';
const SKILL_HUB_GROUP_BY_KEY = 'loom.ext.skillHub.groupBy';

function readStoredSkillGroupBy(): SkillHubGroupBy {
  try {
    const raw = window.localStorage.getItem(SKILL_HUB_GROUP_BY_KEY);
    if (raw === 'custom' || raw === 'none') return raw;
  } catch {
    // ignore storage errors
  }
  return 'custom';
}

function readStoredSkillViewMode(): SkillHubViewMode {
  try {
    const raw = window.localStorage.getItem(SKILL_HUB_VIEW_KEY);
    if (raw === 'compact' || raw === 'detailed') return raw;
  } catch {
    // ignore storage errors
  }
  return 'compact';
}

function readStoredSkillSortBy(): SkillHubSortBy {
  try {
    const raw = window.localStorage.getItem(SKILL_HUB_SORT_KEY);
    if (
      raw === 'enabled-first' ||
      raw === 'disabled-first' ||
      raw === 'issues-first' ||
      raw === 'name-asc' ||
      raw === 'name-desc'
    ) {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return 'enabled-first';
}

function summarizeSkillStates(skill: HubSkillView) {
  let conflicts = 0;
  let pending = 0;
  let synced = 0;
  let clean = 0;
  for (const st of skill.states) {
    if (st.state === 'conflict' || st.state === 'env_missing' || st.state === 'invalid') {
      conflicts += 1;
    } else if (st.state === 'pending' || st.state === 'pending_update' || st.state === 'pending_remove') {
      pending += 1;
    } else if (st.state === 'synced') {
      synced += 1;
    } else if (st.state === 'clean') {
      clean += 1;
    }
  }
  const activeCount = skill.states.length - clean;
  const needsAttention = skill.dir_path === '' || conflicts > 0 || pending > 0;
  return { conflicts, pending, synced, activeCount, needsAttention };
}

function ConsoleModalShell({
  title,
  saving,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  saving: boolean;
  onClose: () => void;
  onSubmit: () => void;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal ext-console-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">{title}</div>
          <button type="button" className="btn-icon" onClick={onClose} aria-label={t('console.modal.cancel')}>
            <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M2 2 L10 10 M10 2 L2 10" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" fill="none" />
            </svg>
          </button>
        </div>
        <div className="modal-body">{children}</div>
        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('console.modal.cancel')}
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={onSubmit}>
            {t('console.modal.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

function HubTargetChips({
  agents,
  targets,
  onToggle,
}: {
  agents: string[];
  targets: string[];
  onToggle: (agent: string) => void;
}) {
  const { t } = useI18n();
  const options = ['all', ...agents.filter((a) => a !== 'all')];
  return (
    <div className="form-group">
      <div className="form-label">{t('console.hub.targets')}</div>
      <div className="ext-chip-wrap">
        {options.map((agent) => (
          <button
            key={agent}
            type="button"
            className={`ext-target-chip ${targets.includes(agent) ? 'active' : ''}`}
            onClick={() => onToggle(agent)}
          >
            {agent === 'all' ? t('console.hub.targets.all') : agent}
          </button>
        ))}
      </div>
    </div>
  );
}

function McpEntryModal({
  draft,
  onClose,
  onSaved,
}: {
  draft: EntryDraft;
  onClose: () => void;
  onSaved: (file: string) => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const isOpencode = draft.agent === 'opencode';
  const isZcode = draft.agent === 'zcode';
  // opencode 用 environment，其余 Agent（mcode/zcode/agy）用 env。
  const envKey = isOpencode ? 'environment' : 'env';
  const supportsEnabled = isOpencode || isZcode;
  const [name, setName] = useState(draft.entry?.name ?? '');
  const [kind, setKind] = useState<'local' | 'remote'>(
    draft.entry ? (draft.entry.transport === 'http' ? 'remote' : 'local') : 'local',
  );
  const [commandText, setCommandText] = useState(commandToText(draft.entry?.raw));
  const [url, setUrl] = useState(rawString(draft.entry?.raw, 'url'));
  const [envText, setEnvText] = useState(rawRecordToLines(draft.entry?.raw, envKey));
  const [headersText, setHeadersText] = useState(rawRecordToLines(draft.entry?.raw, 'headers'));
  const [enabled, setEnabled] = useState(draft.entry?.enabled ?? true);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error(t('mcp.name_empty'));
      return;
    }
    const command = splitCommandLine(commandText);
    if (kind === 'local' && command.length === 0) {
      toast.error(t('console.modal.commandRequired'));
      return;
    }
    if (kind === 'remote' && !url.trim()) {
      toast.error(t('console.modal.urlRequired'));
      return;
    }
    // 以原始条目为底稿，保留未知字段（087：保留其他条目及未编辑的字段）。
    const entry: Record<string, unknown> = { ...(draft.entry?.raw ?? {}) };
    if (kind === 'local') {
      entry.command = command;
      delete entry.args;
      delete entry.url;
      delete entry.headers;
      if (isOpencode) {
        entry.type = 'local';
        const envMap = linesToRecord(envText);
        if (envMap) entry.environment = envMap;
        else delete entry.environment;
        delete entry.env;
      } else {
        const envMap = linesToRecord(envText);
        if (envMap) entry.env = envMap;
        else delete entry.env;
        delete entry.environment;
      }
    } else {
      entry.url = url.trim();
      delete entry.command;
      delete entry.args;
      delete entry.env;
      delete entry.environment;
      const headerMap = linesToRecord(headersText);
      if (headerMap) entry.headers = headerMap;
      else delete entry.headers;
      if (isOpencode) entry.type = 'remote';
    }
    if (supportsEnabled) entry.enabled = enabled;
    setSaving(true);
    try {
      const file = await mcpUpsertEntry(draft.agent, trimmedName, entry);
      onSaved(file);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  };

  const isLocal = kind === 'local';

  return (
    <ConsoleModalShell
      title={t(draft.mode === 'add' ? 'console.modal.addTitle' : 'console.modal.editTitle', { agent: draft.agent })}
      saving={saving}
      onClose={onClose}
      onSubmit={submit}
    >
      {draft.managedByHub && (
        <div className="ext-modal-warn">{t('console.hub.managedEditWarn')}</div>
      )}
      <div className="form-group">
        <label className="form-label">{t('console.modal.name')}</label>
        <input
          className="input ext-mono-input"
          value={name}
          disabled={draft.mode === 'edit'}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="form-group">
        <div className="template-modal-section-header">
          <span className="form-label">{t('console.modal.kind')}</span>
          <div className="template-modal-segmented">
            {(['local', 'remote'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={`template-modal-seg-btn ${kind === k ? 'active' : ''}`}
                onClick={() => setKind(k)}
              >
                {t(`console.modal.kind.${k}`)}
              </button>
            ))}
          </div>
        </div>
      </div>
      {isLocal ? (
        <div className="form-group">
          <label className="form-label">{t('console.modal.command')}</label>
          <input
            className="input ext-mono-input"
            value={commandText}
            placeholder="npx -y @some/mcp-server"
            onChange={(e) => setCommandText(e.target.value)}
          />
          <div className="ext-modal-hint">{t('console.modal.commandHint')}</div>
        </div>
      ) : (
        <div className="form-group">
          <label className="form-label">{t('console.modal.url')}</label>
          <input
            className="input ext-mono-input"
            value={url}
            placeholder="https://example.com/mcp"
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
      )}
      {isLocal && (
        <div className="form-group">
          <label className="form-label">{t('console.modal.env')}</label>
          <textarea
            className="input ext-mono-input"
            style={{ minHeight: 74, resize: 'vertical' }}
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
          />
        </div>
      )}
      {!isLocal && (
        <div className="form-group">
          <label className="form-label">{t('console.modal.headers')}</label>
          <textarea
            className="input ext-mono-input"
            style={{ minHeight: 64, resize: 'vertical' }}
            value={headersText}
            onChange={(e) => setHeadersText(e.target.value)}
          />
        </div>
      )}
      {supportsEnabled && (
        <label className="ext-toggle-row">
          <span>{t('console.modal.enabledLabel')}</span>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        </label>
      )}
    </ConsoleModalShell>
  );
}

interface HubDraft {
  mode: 'add' | 'edit';
  /** 编辑模式在打开前由 hubGet 预取完整条目（含明文 env/headers）。 */
  server?: HubServer;
  name?: string;
}

/** hub 条目弹窗（spec 092-087e）：中性形态，扇出由内核按 Agent schema 转换。 */
function HubEntryModal({
  draft,
  agents,
  onClose,
  onSaved,
}: {
  draft: HubDraft;
  agents: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [name, setName] = useState(draft.name ?? '');
  const [kind, setKind] = useState<'local' | 'remote'>((draft.server?.transport ?? 'stdio') === 'stdio' ? 'local' : 'remote');
  const [remoteType, setRemoteType] = useState<'http' | 'sse'>((draft.server?.transport ?? 'http') === 'sse' ? 'sse' : 'http');
  const [commandText, setCommandText] = useState(
    draft.server?.command ? formatCommandLine([draft.server.command, ...draft.server.args]) : '',
  );
  const [url, setUrl] = useState(draft.server?.url ?? '');
  const [envText, setEnvText] = useState(
    draft.server ? Object.entries(draft.server.env).map(([k, v]) => `${k}=${v}`).join('\n') : '',
  );
  const [headersText, setHeadersText] = useState(
    draft.server ? Object.entries(draft.server.headers).map(([k, v]) => `${k}=${v}`).join('\n') : '',
  );
  // 编辑回填如实反映存储值（含显式清空的空列表）；仅新增默认「全部」。
  const [targets, setTargets] = useState<string[]>(draft.server ? draft.server.targets : ['all']);
  const [enabled, setEnabled] = useState(draft.server?.enabled ?? true);
  const [saving, setSaving] = useState(false);

  const toggleTarget = (agent: string) => {
    setTargets((prev) => {
      if (agent === 'all') return ['all'];
      if (prev.includes(agent)) return prev.filter((p) => p !== agent);
      return [...prev.filter((p) => p !== 'all'), agent];
    });
  };

  const submit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error(t('mcp.name_empty'));
      return;
    }
    const parts = splitCommandLine(commandText);
    if (kind === 'local' && parts.length === 0) {
      toast.error(t('console.modal.commandRequired'));
      return;
    }
    if (kind === 'remote' && !url.trim()) {
      toast.error(t('console.modal.urlRequired'));
      return;
    }
    const server: HubServer = {
      transport: kind === 'local' ? 'stdio' : remoteType,
      command: kind === 'local' ? parts[0] : null,
      args: kind === 'local' ? parts.slice(1) : [],
      env: kind === 'local' ? (linesToRecord(envText) ?? {}) : {},
      url: kind === 'remote' ? url.trim() : null,
      headers: kind === 'remote' ? (linesToRecord(headersText) ?? {}) : {},
      enabled,
      // 空列表 = 不投递任何 Agent（待回收），原样透传，不做 all 兜底。
      targets,
    };
    setSaving(true);
    try {
      await hubUpsert(trimmedName, server);
      onSaved();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  };

  const isLocal = kind === 'local';

  return (
    <ConsoleModalShell
      title={t(draft.mode === 'add' ? 'console.hub.modal.addTitle' : 'console.hub.modal.editTitle')}
      saving={saving}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="form-group">
        <label className="form-label">{t('console.modal.name')}</label>
        <input
          className="input ext-mono-input"
          value={name}
          disabled={draft.mode === 'edit'}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="form-group">
        <div className="template-modal-section-header">
          <span className="form-label">{t('console.modal.kind')}</span>
          <div className="template-modal-segmented">
            {(['local', 'remote'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={`template-modal-seg-btn ${kind === k ? 'active' : ''}`}
                onClick={() => setKind(k)}
              >
                {t(`console.modal.kind.${k}`)}
              </button>
            ))}
          </div>
        </div>
      </div>
      {isLocal ? (
        <div className="form-group">
          <label className="form-label">{t('console.modal.command')}</label>
          <input
            className="input ext-mono-input"
            value={commandText}
            placeholder="npx -y @some/mcp-server"
            onChange={(e) => setCommandText(e.target.value)}
          />
          <div className="ext-modal-hint">{t('console.modal.commandHint')}</div>
        </div>
      ) : (
        <>
          <div className="form-group">
            <label className="form-label">{t('console.modal.url')}</label>
            <input
              className="input ext-mono-input"
              value={url}
              placeholder="https://example.com/mcp"
              onChange={(e) => setUrl(e.target.value)}
            />
          </div>
          <div className="form-group">
            <div className="template-modal-section-header">
              <span className="form-label">{t('console.hub.remoteType')}</span>
              <div className="template-modal-segmented">
                {(['http', 'sse'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    className={`template-modal-seg-btn ${remoteType === k ? 'active' : ''}`}
                    onClick={() => setRemoteType(k)}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
      {isLocal && (
        <div className="form-group">
          <label className="form-label">{t('console.modal.env')}</label>
          <textarea
            className="input ext-mono-input"
            style={{ minHeight: 74, resize: 'vertical' }}
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
          />
          <div className="ext-modal-hint">{t('console.hub.envHint')}</div>
        </div>
      )}
      {!isLocal && (
        <div className="form-group">
          <label className="form-label">{t('console.modal.headers')}</label>
          <textarea
            className="input ext-mono-input"
            style={{ minHeight: 64, resize: 'vertical' }}
            value={headersText}
            onChange={(e) => setHeadersText(e.target.value)}
          />
          <div className="ext-modal-hint">{t('console.hub.envHint')}</div>
        </div>
      )}
      <HubTargetChips agents={agents} targets={targets} onToggle={toggleTarget} />
      <label className="ext-toggle-row">
        <span>{t('console.hub.enabledLabel')}</span>
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      </label>
    </ConsoleModalShell>
  );
}

interface SkillHubDraft {
  mode: 'add' | 'edit';
  skill?: HubSkillView;
}

/** Skill 中转站配置弹窗（spec 095-087h / 109）：新增时支持填写描述与初始正文；编辑目标更新 targets/enabled/group，不动已有正文。 */
function HubSkillModal({
  draft,
  agents,
  availableGroups,
  onClose,
  onSaved,
}: {
  draft: SkillHubDraft;
  agents: string[];
  availableGroups: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [name, setName] = useState(draft.skill?.name ?? '');
  const [description, setDescription] = useState(draft.skill?.description ?? '');
  const [body, setBody] = useState('');
  const [targets, setTargets] = useState<string[]>(draft.skill ? draft.skill.targets : ['all']);
  const [enabled, setEnabled] = useState(draft.skill?.enabled ?? true);
  const [group, setGroup] = useState(draft.skill?.group ?? '');
  const [saving, setSaving] = useState(false);

  const toggleTarget = (agent: string) => {
    setTargets((prev) => {
      if (agent === 'all') return ['all'];
      if (prev.includes(agent)) return prev.filter((p) => p !== agent);
      return [...prev.filter((p) => p !== 'all'), agent];
    });
  };

  const submit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error(t('skill.name_invalid'));
      return;
    }
    setSaving(true);
    try {
      if (draft.mode === 'add') {
        await skillHubUpsert(
          trimmedName,
          targets,
          enabled,
          description.trim() || null,
          body.trim() || null,
        );
      } else {
        // 配置目标模式传 null, null，绝不覆盖已有 SKILL.md 与附属文件。
        await skillHubUpsert(trimmedName, targets, enabled, null, null);
      }
      const prevGroup = (draft.skill?.group ?? '').trim() || null;
      const nextGroup = group.trim() || null;
      if (nextGroup !== prevGroup) {
        await skillHubSetGroup([trimmedName], nextGroup);
      }
      onSaved();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ConsoleModalShell
      title={t(draft.mode === 'add' ? 'console.skillHub.modal.addTitle' : 'console.skillHub.modal.editTitle')}
      saving={saving}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="form-group">
        <label className="form-label">{t('console.modal.name')}</label>
        <input
          className="input ext-mono-input"
          value={name}
          disabled={draft.mode === 'edit'}
          placeholder="my-custom-skill"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      {draft.mode === 'add' && (
        <>
          <div className="form-group">
            <label className="form-label">{t('console.skillHub.description')}</label>
            <input
              className="input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label">{t('console.skillHub.body')}</label>
            <textarea
              className="input ext-mono-input"
              style={{ minHeight: 96, resize: 'vertical' }}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />
          </div>
        </>
      )}
      <div className="form-group">
        <label className="form-label">{t('console.skillHub.group.field')}</label>
        <input
          className="input"
          list="ext-skill-modal-group-list"
          value={group}
          placeholder={t('console.skillHub.group.placeholder')}
          onChange={(e) => setGroup(e.target.value)}
        />
        <datalist id="ext-skill-modal-group-list">
          {availableGroups.map((g) => (
            <option key={g} value={g} />
          ))}
        </datalist>
        {(availableGroups.length > 0 || group.trim().length > 0) && (
          <div className="ext-chip-wrap" style={{ marginTop: 6 }}>
            <button
              type="button"
              className={`ext-target-chip ${!group.trim() ? 'active' : ''}`}
              onClick={() => setGroup('')}
            >
              {t('console.skillHub.group.ungrouped')}
            </button>
            {availableGroups.map((g) => (
              <button
                key={g}
                type="button"
                className={`ext-target-chip ${group.trim() === g ? 'active' : ''}`}
                onClick={() => setGroup(g)}
              >
                {g}
              </button>
            ))}
          </div>
        )}
      </div>
      <HubTargetChips agents={agents} targets={targets} onToggle={toggleTarget} />
      <label className="ext-toggle-row">
        <span>{t('console.hub.enabledLabel')}</span>
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      </label>
    </ConsoleModalShell>
  );
}

interface PluginHubDraft {
  mode: 'add' | 'edit';
  name?: string;
  plugin?: HubPlugin;
}

/** Plugin 中转站组合与配置弹窗（spec 107）：支持把 Hub 现有 MCP 与 Skill 打组并配置跨端扇出目标。 */
function HubPluginModal({
  draft,
  agents,
  availableMcps,
  availableSkills,
  onClose,
  onSaved,
}: {
  draft: PluginHubDraft;
  agents: string[];
  availableMcps: string[];
  availableSkills: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [name, setName] = useState(draft.name ?? '');
  const [version, setVersion] = useState(draft.plugin?.version ?? '');
  const [description, setDescription] = useState(draft.plugin?.description ?? '');
  const [selectedMcps, setSelectedMcps] = useState<string[]>(draft.plugin?.mcps ?? []);
  const [selectedSkills, setSelectedSkills] = useState<string[]>(draft.plugin?.skills ?? []);
  const [extraMcps, setExtraMcps] = useState('');
  const [extraSkills, setExtraSkills] = useState('');
  const [targets, setTargets] = useState<string[]>(draft.plugin ? draft.plugin.targets : ['all']);
  const [enabled, setEnabled] = useState(draft.plugin?.enabled ?? true);
  const [saving, setSaving] = useState(false);

  const mcpOptions = useMemo(() => {
    const set = new Set(availableMcps);
    for (const m of selectedMcps) set.add(m);
    return Array.from(set);
  }, [availableMcps, selectedMcps]);

  const skillOptions = useMemo(() => {
    const set = new Set(availableSkills);
    for (const s of selectedSkills) set.add(s);
    return Array.from(set);
  }, [availableSkills, selectedSkills]);

  const toggleItem = (item: string, setter: React.Dispatch<React.SetStateAction<string[]>>) => {
    setter((prev) => (prev.includes(item) ? prev.filter((x) => x !== item) : [...prev, item]));
  };

  const toggleTarget = (agent: string) => {
    setTargets((prev) => {
      if (agent === 'all') return ['all'];
      if (prev.includes(agent)) return prev.filter((p) => p !== agent);
      return [...prev.filter((p) => p !== 'all'), agent];
    });
  };

  const parseExtra = (text: string) =>
    text
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const submit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error(t('plugin.name_invalid'));
      return;
    }
    const mcps = Array.from(new Set([...selectedMcps, ...parseExtra(extraMcps)]));
    const skills = Array.from(new Set([...selectedSkills, ...parseExtra(extraSkills)]));
    if (mcps.length === 0 && skills.length === 0) {
      toast.error(t('console.pluginHub.emptyComponents'));
      return;
    }
    setSaving(true);
    try {
      await pluginHubUpsert(trimmedName, {
        description: description.trim() || null,
        version: version.trim() || null,
        mcps,
        skills,
        enabled,
        targets,
      });
      onSaved();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ConsoleModalShell
      title={t(draft.mode === 'add' ? 'console.pluginHub.modal.addTitle' : 'console.pluginHub.modal.editTitle')}
      saving={saving}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="form-group">
        <label className="form-label">{t('console.modal.name')}</label>
        <input
          className="input ext-mono-input"
          value={name}
          disabled={draft.mode === 'edit'}
          placeholder="zcode-async-dispatch"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="form-group">
        <label className="form-label">{t('console.pluginHub.version')}</label>
        <input
          className="input ext-mono-input"
          value={version}
          placeholder="1.0.0"
          onChange={(e) => setVersion(e.target.value)}
        />
      </div>
      <div className="form-group">
        <label className="form-label">{t('console.pluginHub.description')}</label>
        <input
          className="input"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <div className="form-group">
        <div className="form-label">{t('console.pluginHub.selectMcps')}</div>
        {mcpOptions.length === 0 ? (
          <div className="ext-modal-hint">{t('console.pluginHub.noHubMcps')}</div>
        ) : (
          <div className="ext-chip-wrap">
            {mcpOptions.map((m) => (
              <button
                key={m}
                type="button"
                className={`ext-target-chip ${selectedMcps.includes(m) ? 'active' : ''}`}
                onClick={() => toggleItem(m, setSelectedMcps)}
              >
                {m}
              </button>
            ))}
          </div>
        )}
        <input
          className="input ext-mono-input"
          style={{ marginTop: 6 }}
          value={extraMcps}
          placeholder={t('console.pluginHub.customMcps')}
          onChange={(e) => setExtraMcps(e.target.value)}
        />
      </div>
      <div className="form-group">
        <div className="form-label">{t('console.pluginHub.selectSkills')}</div>
        {skillOptions.length === 0 ? (
          <div className="ext-modal-hint">{t('console.pluginHub.noHubSkills')}</div>
        ) : (
          <div className="ext-chip-wrap">
            {skillOptions.map((s) => (
              <button
                key={s}
                type="button"
                className={`ext-target-chip ${selectedSkills.includes(s) ? 'active' : ''}`}
                onClick={() => toggleItem(s, setSelectedSkills)}
              >
                {s}
              </button>
            ))}
          </div>
        )}
        <input
          className="input ext-mono-input"
          style={{ marginTop: 6 }}
          value={extraSkills}
          placeholder={t('console.pluginHub.customSkills')}
          onChange={(e) => setExtraSkills(e.target.value)}
        />
      </div>
      <HubTargetChips agents={agents} targets={targets} onToggle={toggleTarget} />
      <label className="ext-toggle-row">
        <span>{t('console.hub.enabledLabel')}</span>
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
      </label>
    </ConsoleModalShell>
  );
}

function PluginDeleteModal({
  plugin,
  busy,
  onClose,
  onConfirm,
}: {
  plugin: HubPluginView;
  busy: boolean;
  onClose: () => void;
  onConfirm: (purgeExclusive: boolean) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal ext-console-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title">{t('console.pluginHub.deleteModal.title', { name: plugin.name })}</div>
          <button
            type="button"
            className="btn-icon"
            disabled={busy}
            onClick={onClose}
            aria-label={t('console.modal.cancel')}
          >
            <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M2 2 L10 10 M10 2 L2 10" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" fill="none" />
            </svg>
          </button>
        </div>
        <div className="modal-body">
          <div className="ext-desc-text">{t('console.pluginHub.deleteModal.hint')}</div>
          <div className="ext-plugin-comp-row" style={{ marginTop: 10 }}>
            {plugin.mcps.map((m) => (
              <span key={`mcp:${m}`} className="ext-badge purple">
                MCP: {m}
              </span>
            ))}
            {plugin.skills.map((s) => (
              <span key={`skill:${s}`} className="ext-badge sky">
                Skill: {s}
              </span>
            ))}
          </div>
        </div>
        <div className="modal-footer ext-delete-choice-footer">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
            {t('console.modal.cancel')}
          </button>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => onConfirm(false)}>
            {t('console.pluginHub.deleteModal.dissolveBtn')}
          </button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => onConfirm(true)}>
            {t('console.pluginHub.deleteModal.purgeBtn')}
          </button>
        </div>
      </div>
    </div>
  );
}

function HubCommandBar({
  kind,
  items,
  syncing,
  collecting,
  collectTitle,
  refreshTitle,
  onReload,
  onCollect,
  onSync,
}: {
  kind: 'mcp' | 'skill' | 'plugin';
  items: { states: AgentSyncState[] }[];
  syncing: boolean;
  collecting?: boolean;
  collectTitle?: string;
  refreshTitle?: string;
  onReload: () => void;
  onCollect?: () => void;
  onSync: () => void;
}) {
  const { t } = useI18n();
  const stats = useMemo(() => summarizeHubStates(items), [items]);
  const titleKey =
    kind === 'mcp'
      ? 'console.hub.bannerTitle.mcp'
      : kind === 'skill'
        ? 'console.hub.bannerTitle.skill'
        : 'console.hub.bannerTitle.plugin';

  return (
    <div className="ext-hub-banner">
      <div className="ext-hub-summary">
        <div className="ext-hub-title-group">
          <span className="ext-hub-title">
            {t(titleKey)}
          </span>
          <span className="ext-stat-pill">{t('console.hub.stat.managed', { count: String(stats.total) })}</span>
          {stats.total > 0 && stats.conflicts === 0 && stats.pending === 0 && (
            <span className="ext-stat-pill ok">{t('console.hub.stat.allSynced')}</span>
          )}
          {stats.conflicts > 0 && (
            <span className="ext-stat-pill danger">
              {t('console.hub.stat.conflicts', { count: String(stats.conflicts) })}
            </span>
          )}
          {stats.pending > 0 && (
            <span className="ext-stat-pill warn">
              {t('console.hub.stat.pending', { count: String(stats.pending) })}
            </span>
          )}
        </div>
      </div>
      <div className="ext-hub-actions">
        <button
          type="button"
          className="ext-btn-tool"
          disabled={syncing || collecting}
          title={refreshTitle}
          onClick={onReload}
        >
          {t('console.reload')}
        </button>
        {onCollect && (
          <button
            type="button"
            className="ext-btn-tool"
            disabled={collecting}
            title={collectTitle}
            onClick={onCollect}
          >
            {collecting ? t('console.hub.collecting') : t('console.hub.collect')}
          </button>
        )}
        <button
          type="button"
          className="ext-btn-sync"
          disabled={syncing}
          onClick={onSync}
        >
          {syncing ? t('console.hub.syncing') : t('console.hub.sync')}
        </button>
      </div>
    </div>
  );
}

function FanoutStatusBar({ states }: { states: AgentSyncState[] }) {
  const { t } = useI18n();
  return (
    <div className="ext-fanout-bar">
      <span className="ext-fanout-label">{t('console.hub.fanoutLabel')}</span>
      <div className="ext-fanout-pills">
        {states.length === 0 ? (
          <span className="ext-modal-hint">{t('console.hub.noTargets')}</span>
        ) : (
          states.map((st) => {
            const toneClass =
              st.state === 'synced'
                ? 'ok'
                : st.state === 'conflict' || st.state === 'env_missing' || st.state === 'invalid'
                  ? 'danger'
                  : st.state === 'clean'
                    ? 'muted'
                    : 'warn';
            return (
              <span
                key={st.agent}
                title={st.detail || undefined}
                className={`ext-state-pill ${toneClass}`}
              >
                <span className="ext-state-dot" />
                {st.agent}: {t(`console.hub.state.${st.state}`)}
              </span>
            );
          })
        )}
      </div>
    </div>
  );
}

export default function McpSkillConsolePage({ active, projects, theme, fontSize, fontFamily, isSidebarCollapsed, onToggleSidebar }: Props) {
  const { t } = useI18n();
  const toast = useToast();

  const [tools, setTools] = useState<CliTool[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [globalVars, setGlobalVars] = useState<GlobalEnvVar[]>([]);
  const [loomHome, setLoomHome] = useState<string>('');
  const [session, setSession] = useState<ConsoleSession | null>(null);
  const [mcp, setMcp] = useState<AgentMcpStatus[] | null>(null);
  const [skills, setSkills] = useState<AgentSkillStatus[] | null>(null);
  const [tab, setTab] = useState<'mcp' | 'skill' | 'plugin' | 'ui-plugins' | 'secrets'>('mcp');
  const [mcpAgent, setMcpAgent] = useState<string>('hub');
  const [skillAgent, setSkillAgent] = useState<string>('hub');
  const [draft, setDraft] = useState<EntryDraft | null>(null);
  const [skillInspector, setSkillInspector] = useState<{
    scopeLabel: string;
    dirPath: string;
    readOnly?: boolean;
  } | null>(null);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  // MCP 测活（088 增补）：仅点击触发；结果按 `${agent}:${name}` 缓存，刷新总览即清空。
  const [probing, setProbing] = useState<string | null>(null);
  const [probeResults, setProbeResults] = useState<Record<string, McpProbeResult>>({});
  // 中转站（hub，spec 091/092）：MCP 栏默认 tab；mcpAgent 取 'hub' 或 Agent 名。
  const [hub, setHub] = useState<HubOverview | null>(null);
  const [hubDraft, setHubDraft] = useState<HubDraft | null>(null);
  const [hubSyncing, setHubSyncing] = useState(false);
  const [hubCollecting, setHubCollecting] = useState(false);
  const [armedHub, setArmedHub] = useState<string | null>(null);
  // Skill 中转站（spec 095-087h / 108）
  const [skillHub, setSkillHub] = useState<SkillHubOverview | null>(null);
  const [skillHubDraft, setSkillHubDraft] = useState<SkillHubDraft | null>(null);
  const [skillHubSyncing, setSkillHubSyncing] = useState(false);
  const [skillHubCollecting, setSkillHubCollecting] = useState(false);
  const [armedSkillHub, setArmedSkillHub] = useState<string | null>(null);
  const [skillSearch, setSkillSearch] = useState('');
  const [skillFilterStatus, setSkillFilterStatus] = useState<SkillHubFilterStatus>('all');
  const [skillFilterGroup, setSkillFilterGroup] = useState<string>('all');
  const [skillFilterPlugin, setSkillFilterPlugin] = useState<string>('all');
  const [skillFilterTarget, setSkillFilterTarget] = useState<string>('all');
  const [skillSortBy, setSkillSortBy] = useState<SkillHubSortBy>(readStoredSkillSortBy);
  const [skillViewMode, setSkillViewMode] = useState<SkillHubViewMode>(readStoredSkillViewMode);
  const [skillGroupBy, setSkillGroupBy] = useState<SkillHubGroupBy>(readStoredSkillGroupBy);
  const [expandedHubSkills, setExpandedHubSkills] = useState<Record<string, boolean>>({});
  const [collapsedSkillGroups, setCollapsedSkillGroups] = useState<Record<string, boolean>>({});
  const [renamingSkillGroup, setRenamingSkillGroup] = useState<{ oldName: string; value: string } | null>(null);
  const [armedDissolveGroup, setArmedDissolveGroup] = useState<string | null>(null);
  const [skillBatchMode, setSkillBatchMode] = useState(false);
  const [selectedHubSkills, setSelectedHubSkills] = useState<string[]>([]);
  const [batchGroupInput, setBatchGroupInput] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const skillSearchInputRef = useRef<HTMLInputElement | null>(null);
  // Plugin 中转站（spec 107）
  const [pluginHub, setPluginHub] = useState<PluginHubOverview | null>(null);
  const [pluginHubDraft, setPluginHubDraft] = useState<PluginHubDraft | null>(null);
  const [pluginDeleteTarget, setPluginDeleteTarget] = useState<HubPluginView | null>(null);
  const [pluginDeleting, setPluginDeleting] = useState(false);
  const [pluginHubSyncing, setPluginHubSyncing] = useState(false);
  const [armedPluginHub, setArmedPluginHub] = useState<string | null>(null);
  const [secretDraft, setSecretDraft] = useState<SecretDraft | null>(null);
  const [uiPlugins, setUiPlugins] = useState<UiPluginView[]>([]);
  const [uiPluginDraft, setUiPluginDraft] = useState<UiPluginDraft | null>(null);
  // 右栏推进式导航状态（spec 106）：控制台 <-> 商店页面（不弹窗）
  const [rightView, setRightView] = useState<'console' | 'store'>('console');
  const [rightNavDir, setRightNavDir] = useState<'idle' | 'push' | 'pop'>('idle');
  // 预读商店持久化配置（纯本地 JSON 读取，绝不扫描 PATH）+ 会话内商店视图快照，消除切回商店时的重查闪烁
  const [registrySettings, setRegistrySettings] = useState<RegistrySettings | null>(null);
  const storeSnapshotRef = useRef<McpStoreSnapshot | null>(null);
  const [openedStoreSnapshot, setOpenedStoreSnapshot] = useState<McpStoreSnapshot | null>(null);
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  // 窄屏上下两屏布局控制（@container <= 860px 生效；宽屏忽略这些尺寸与折叠状态）
  const shellRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const [bottomCollapsed, setBottomCollapsed] = useState(false);
  const [bottomHeightPct, setBottomHeightPct] = useState(44);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const handleResizerMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragCleanupRef.current?.();
    setIsDraggingSplit(true);

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const rect = shellRef.current?.getBoundingClientRect();
      if (!rect || rect.height <= 0) return;
      const pct = ((rect.bottom - moveEvent.clientY) / rect.height) * 100;
      setBottomHeightPct(Math.min(72, Math.max(24, Math.round(pct * 10) / 10)));
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      dragCleanupRef.current = null;
    };
    const handleMouseUp = () => {
      cleanup();
      setIsDraggingSplit(false);
    };
    dragCleanupRef.current = cleanup;
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  }, []);

  const agentTools = useMemo(() => new Set(tools.filter((tool) => tool.is_agent).map((tool) => tool.id)), [tools]);
  const agentTemplates = useMemo(
    () => (agentTools.size > 0 ? templates.filter((tpl) => agentTools.has(tpl.cli_id)) : templates),
    [templates, agentTools],
  );

  const loadMcp = useCallback(async () => {
    try {
      setMcp(await mcpOverview());
      setProbeResults({});
    } catch (e) {
      toast.error(t('console.msg.loadFailed') + `: ${String(e)}`);
    }
  }, [toast, t]);

  const loadSkills = useCallback(async () => {
    try {
      setSkills(await skillsOverview());
    } catch (e) {
      toast.error(t('console.msg.loadFailed') + `: ${String(e)}`);
    }
  }, [toast, t]);

  const loadHub = useCallback(async () => {
    try {
      setHub(await hubOverview());
    } catch (e) {
      toast.error(t('console.msg.loadFailed') + `: ${String(e)}`);
    }
  }, [toast, t]);

  const loadSkillHub = useCallback(async () => {
    try {
      setSkillHub(await skillHubOverview());
    } catch (e) {
      toast.error(t('console.msg.loadFailed') + `: ${String(e)}`);
    }
  }, [toast, t]);

  const loadPluginHub = useCallback(async () => {
    try {
      setPluginHub(await pluginHubOverview());
    } catch (e) {
      toast.error(t('console.msg.loadFailed') + `: ${String(e)}`);
    }
  }, [toast, t]);

  useEffect(() => {
    (async () => {
      try {
        const [ts, tpl, gv] = await Promise.all([getCliTools(), getTemplates(), getGlobalEnvVars()]);
        setTools(ts);
        setTemplates(tpl);
        setGlobalVars(gv);
      } catch (e) {
        toast.error(String(e));
      }
    })();
    // ~/.loom：控制台终端的默认运行目录（Loom CLI 存放位置），失败时保留项目根回退。
    getLoomHomeDir()
      .then(setLoomHome)
      .catch(() => {});
    // 预读 ~/.loom/mcp-registry.json 中已持久化的本机运行时与商店偏好（不触发二进制扫描）
    mcpRegistryGetSettings()
      .then(setRegistrySettings)
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 页面激活时刷新总览，保证外部编辑也能看到最新状态。
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    // 模板/工具/全局变量可能在其他页面新建，激活时一并重读（修复新建模板后左栏列表不变）。
    Promise.all([getCliTools(), getTemplates(), getGlobalEnvVars()])
      .then(([ts, tpl, gv]) => {
        if (!cancelled) {
          setTools(ts);
          setTemplates(tpl);
          setGlobalVars(gv);
        }
      })
      .catch(() => {});
    mcpOverview()
      .then((rows) => {
        if (!cancelled) setMcp(rows);
      })
      .catch((e) => {
        if (!cancelled) toast.error(t('console.msg.loadFailed') + `: ${String(e)}`);
      });
    skillsOverview()
      .then((rows) => {
        if (!cancelled) setSkills(rows);
      })
      .catch((e) => {
        if (!cancelled) toast.error(t('console.msg.loadFailed') + `: ${String(e)}`);
      });
    hubOverview()
      .then((rows) => {
        if (!cancelled) setHub(rows);
      })
      .catch(() => {
        // 首次使用时 ~/.loom/mcp.json 不存在属正常，中转站视图显示为空即可。
      });
    skillHubOverview()
      .then((rows) => {
        if (!cancelled) setSkillHub(rows);
      })
      .catch(() => {});
    pluginHubOverview()
      .then((rows) => {
        if (!cancelled) setPluginHub(rows);
      })
      .catch(() => {});
    listUiPlugins()
      .then((rows) => {
        if (!cancelled) setUiPlugins(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [active, toast, t]);

  const refreshUiPlugins = useCallback(async () => {
    try {
      const rows = await listUiPlugins();
      setUiPlugins(rows);
    } catch {
      // ignore transient reload failure
    }
  }, []);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen('ui-plugins-changed', () => {
      if (!activeRef.current) return;
      void refreshUiPlugins();
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    const onSelectUiPlugins = () => {
      setRightView('console');
      setTab('ui-plugins');
      void refreshUiPlugins();
    };
    window.addEventListener('loom-console-select-ui-plugins', onSelectUiPlugins);
    return () => {
      unlisten?.();
      window.removeEventListener('loom-console-select-ui-plugins', onSelectUiPlugins);
    };
  }, [refreshUiPlugins]);

  // 订阅后端 ~/.loom 文件变更事件：左栏终端跑完 loom mcp-hub / skill-hub / plugin-hub 后右侧无感自动刷新。
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen('hub-changed', () => {
      if (!activeRef.current) return;
      mcpOverview().then(setMcp).catch(() => {});
      hubOverview().then(setHub).catch(() => {});
      skillsOverview().then(setSkills).catch(() => {});
      skillHubOverview().then(setSkillHub).catch(() => {});
      pluginHubOverview().then(setPluginHub).catch(() => {});
    })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});
    return () => {
      unlisten?.();
    };
  }, []);

  const launch = async (tpl: Template) => {
    const tool = tools.find((item) => item.id === tpl.cli_id);
    if (!tool) {
      toast.error(t('ws.tool.notFound'));
      return;
    }
    const env: Record<string, string> = { ...tool.custom_env };
    for (const gvId of tpl.env_var_ids) {
      const gv = globalVars.find((item) => item.id === gvId);
      if (gv) env[gv.key] = gv.value;
    }
    for (const [k, v] of Object.entries(tpl.env)) env[k] = v;
    // 控制台终端统一以 ~/.loom（Loom CLI 目录）为工作目录，不受模板 pwd 影响。
    let cwd = loomHome;
    if (!cwd) {
      try {
        cwd = await getLoomHomeDir();
        setLoomHome(cwd);
      } catch (e) {
        toast.error(String(e));
        return;
      }
    }
    // TerminalTab 卸载时自动 pty_close；替换 session 状态即可安全切换。
    setSession({
      id: crypto.randomUUID(),
      title: tpl.name,
      cwd,
      command: tool.path,
      args: mergeCliArgs(tool.custom_args || [], tpl.args || []),
      env,
    });
    setBottomCollapsed(false);
    // 右侧 tab 不随模板联动切换（2026-12-11 用户拍板）：视图选择保持用户手动控制。
  };

  const selectedMcpRow = mcp?.find((row) => row.agent === mcpAgent) ?? null;
  const selectedSkillRow = skills?.find((row) => row.agent === skillAgent) ?? null;

  const handleToggle = async (entry: McpEntryView, next: boolean) => {
    try {
      await mcpSetEnabled(mcpAgent, entry.name, next);
      await loadMcp();
    } catch (e) {
      toast.error(String(e));
    }
  };

  const handleDelete = async (entry: McpEntryView) => {
    if (armedDelete !== entry.name) {
      setArmedDelete(entry.name);
      return;
    }
    setArmedDelete(null);
    try {
      await mcpDeleteEntry(mcpAgent, entry.name);
      toast.success(t('console.msg.deleted'));
      await loadMcp();
    } catch (e) {
      toast.error(String(e));
    }
  };

  const handleProbe = async (entry: McpEntryView) => {
    const key = `${mcpAgent}:${entry.name}`;
    if (probing) return;
    setProbing(key);
    try {
      const result = await mcpProbeEntry(mcpAgent, entry.name);
      setProbeResults((prev) => ({ ...prev, [key]: result }));
    } catch (e) {
      setProbeResults((prev) => ({
        ...prev,
        [key]: { agent: mcpAgent, name: entry.name, state: 'dead', code: 'mcp.probe.failed', detail: String(e), latency_ms: 0 },
      }));
    } finally {
      setProbing(null);
    }
  };

  const handleSkillToggle = async (name: string, enabled: boolean) => {
    try {
      await skillSetEnabled(skillAgent, name, enabled);
      await loadSkills();
    } catch (e) {
      toast.error(String(e));
    }
  };

  // ---- 中转站（hub）操作 ----
  const handleHubSync = async (force: boolean, agent: string | null, server: string | null = null) => {
    if (hubSyncing) return;
    setHubSyncing(true);
    try {
      const report = await hubSync(agent, force, server);
      const text = t('console.hub.result', {
        written: String(report.written),
        removed: String(report.removed),
        skipped: String(report.skipped),
        failed: String(report.failed),
      });
      if (report.failed > 0) toast.error(text);
      else toast.success(text);
      await Promise.all([loadHub(), loadMcp()]);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setHubSyncing(false);
    }
  };

  const handleHubProbe = async (s: HubServerView) => {
    const key = `hub:${s.name}`;
    if (probing) return;
    setProbing(key);
    try {
      const result = await hubProbeEntry(s.name);
      setProbeResults((prev) => ({ ...prev, [key]: result }));
    } catch (e) {
      setProbeResults((prev) => ({
        ...prev,
        [key]: { agent: 'hub', name: s.name, state: 'dead', code: 'mcp.probe.failed', detail: String(e), latency_ms: 0 },
      }));
    } finally {
      setProbing(null);
    }
  };

  const handleHubCollect = async () => {
    if (hubCollecting) return;
    setHubCollecting(true);
    try {
      const report = await hubCollect();
      const text = t('console.hub.collectResult', {
        imported: String(report.imported),
        existing: String(report.skipped_existing),
        disabled: String(report.skipped_disabled),
        conflicts: String(report.conflicts),
        failed: String(report.failed),
      });
      if (report.failed > 0) toast.error(text);
      else toast.success(text);
      await Promise.all([loadHub(), loadMcp()]);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setHubCollecting(false);
    }
  };

  const handleHubDelete = async (view: HubServerView) => {
    const key = `del:${view.name}`;
    if (armedHub !== key) {
      setArmedHub(key);
      return;
    }
    setArmedHub(null);
    try {
      await hubDelete(view.name);
      toast.success(t('console.hub.msg.removed'));
      await loadHub();
    } catch (e) {
      toast.error(String(e));
    }
  };

  const handleHubForce = async (view: HubServerView) => {
    const key = `force:${view.name}`;
    if (armedHub !== key) {
      setArmedHub(key);
      return;
    }
    setArmedHub(null);
    await handleHubSync(true, null, view.name);
  };

  const openHubEdit = async (view: HubServerView) => {
    try {
      const server = await hubGet(view.name);
      setHubDraft({ mode: 'edit', name: view.name, server });
    } catch (e) {
      toast.error(String(e));
    }
  };

  // ---- Skill 中转站操作 ----
  const handleSkillHubSync = async (force: boolean, agent: string | null, skill: string | null = null) => {
    if (skillHubSyncing) return;
    setSkillHubSyncing(true);
    try {
      const report = await skillHubSync(agent, force, skill);
      const text = t('console.hub.result', {
        written: String(report.written),
        removed: String(report.removed),
        skipped: String(report.skipped),
        failed: String(report.failed),
      });
      if (report.failed > 0) toast.error(text);
      else toast.success(text);
      await Promise.all([loadSkillHub(), loadSkills()]);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSkillHubSyncing(false);
    }
  };

  const handleSkillHubCollect = async () => {
    if (skillHubCollecting) return;
    setSkillHubCollecting(true);
    try {
      const report = await skillHubCollect();
      const text = t('console.hub.collectResult', {
        imported: String(report.imported),
        existing: String(report.skipped_existing),
        disabled: String(report.skipped_disabled),
        conflicts: String(report.conflicts),
        failed: String(report.failed),
      });
      if (report.failed > 0) toast.error(text);
      else toast.success(text);
      await Promise.all([loadSkillHub(), loadSkills()]);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSkillHubCollecting(false);
    }
  };

  const handleSkillHubDelete = async (view: HubSkillView) => {
    const key = `del:${view.name}`;
    if (armedSkillHub !== key) {
      setArmedSkillHub(key);
      return;
    }
    setArmedSkillHub(null);
    try {
      await skillHubDelete(view.name);
      toast.success(t('console.skillHub.msg.removed'));
      await loadSkillHub();
    } catch (e) {
      toast.error(String(e));
    }
  };

  const handleSkillHubForce = async (view: HubSkillView) => {
    const key = `force:${view.name}`;
    if (armedSkillHub !== key) {
      setArmedSkillHub(key);
      return;
    }
    setArmedSkillHub(null);
    await handleSkillHubSync(true, null, view.name);
  };

  // ---- Plugin 中转站操作 ----
  const handlePluginHubSync = async (force: boolean, agent: string | null, pluginName: string | null = null) => {
    if (pluginHubSyncing) return;
    setPluginHubSyncing(true);
    try {
      const report = await pluginHubSync(agent, force, pluginName);
      const text = t('console.hub.result', {
        written: String(report.written),
        removed: String(report.removed),
        skipped: String(report.skipped),
        failed: String(report.failed),
      });
      if (report.failed > 0) toast.error(text);
      else toast.success(text);
      await Promise.all([loadPluginHub(), loadHub(), loadMcp(), loadSkillHub(), loadSkills()]);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setPluginHubSyncing(false);
    }
  };

  const handlePluginHubForce = async (view: HubPluginView) => {
    const key = `force:${view.name}`;
    if (armedPluginHub !== key) {
      setArmedPluginHub(key);
      return;
    }
    setArmedPluginHub(null);
    await handlePluginHubSync(true, null, view.name);
  };

  const openPluginEdit = async (view: HubPluginView) => {
    try {
      const plugin = await pluginHubGet(view.name);
      setPluginHubDraft({ mode: 'edit', name: view.name, plugin });
    } catch (e) {
      toast.error(String(e));
    }
  };

  const handleConfirmPluginDelete = async (purgeExclusive: boolean) => {
    if (!pluginDeleteTarget || pluginDeleting) return;
    setPluginDeleting(true);
    try {
      const rep = await pluginHubDelete(pluginDeleteTarget.name, purgeExclusive);
      setPluginDeleteTarget(null);
      if (purgeExclusive) {
        toast.success(
          t('console.pluginHub.msg.purged', {
            mcps: String(rep.purged_mcps.length),
            skills: String(rep.purged_skills.length),
          }),
        );
      } else {
        toast.success(t('console.pluginHub.msg.dissolved'));
      }
      await Promise.all([loadPluginHub(), loadHub(), loadSkillHub()]);
    } catch (e) {
      toast.error(String(e));
    } finally {
      setPluginDeleting(false);
    }
  };

  // 确认态 3 秒自动解除；解除只靠超时或再次点击，不再用 onMouseLeave（误触来源）。
  useEffect(() => {
    if (!armedHub && !armedSkillHub && !armedPluginHub && !armedDelete && !armedDissolveGroup) return;
    const timer = setTimeout(() => {
      setArmedHub(null);
      setArmedSkillHub(null);
      setArmedPluginHub(null);
      setArmedDelete(null);
      setArmedDissolveGroup(null);
    }, 3000);
    return () => clearTimeout(timer);
  }, [armedHub, armedSkillHub, armedPluginHub, armedDelete, armedDissolveGroup]);

  const renderNote = (row: AgentMcpStatus) => {
    if (!row.note_code) return null;
    const detail = row.note_detail ?? '';
    const message = t(row.note_code, { detail });
    if (row.note_code === 'mcp.agent_unsupported') {
      return <div className="ext-empty-card">{message}</div>;
    }
    return (
      <div className="ext-note-banner">
        <span className="ext-badge warn">{t('console.note')}</span>
        <span>{message}</span>
      </div>
    );
  };

  const canAddMcp =
    tab === 'mcp' && (mcpAgent === 'hub' || selectedMcpRow?.capability === 'writable');
  const canAddSkill = tab === 'skill' && skillAgent === 'hub';
  const canAddPlugin = tab === 'plugin';
  const canAddUiPlugin = tab === 'ui-plugins';
  const canAddSecret = tab === 'secrets';

  const { mcpToPlugins, skillToPlugins } = useMemo(() => {
    const mMap = new Map<string, string[]>();
    const sMap = new Map<string, string[]>();
    for (const p of pluginHub?.plugins ?? []) {
      for (const m of p.mcps) {
        const list = mMap.get(m) ?? [];
        if (!list.includes(p.name)) list.push(p.name);
        mMap.set(m, list);
      }
      for (const s of p.skills) {
        const list = sMap.get(s) ?? [];
        if (!list.includes(p.name)) list.push(p.name);
        sMap.set(s, list);
      }
    }
    return { mcpToPlugins: mMap, skillToPlugins: sMap };
  }, [pluginHub]);

  const handleSkillViewModeChange = useCallback((mode: SkillHubViewMode) => {
    setSkillViewMode(mode);
    try {
      window.localStorage.setItem(SKILL_HUB_VIEW_KEY, mode);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleSkillSortChange = useCallback((sort: SkillHubSortBy) => {
    setSkillSortBy(sort);
    try {
      window.localStorage.setItem(SKILL_HUB_SORT_KEY, sort);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleSkillGroupByChange = useCallback((mode: SkillHubGroupBy) => {
    setSkillGroupBy(mode);
    try {
      window.localStorage.setItem(SKILL_HUB_GROUP_BY_KEY, mode);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleHubSkillExpanded = useCallback((name: string) => {
    setExpandedHubSkills((prev) => ({ ...prev, [name]: !prev[name] }));
  }, []);

  const toggleSkillGroupCollapsed = useCallback((groupKey: string) => {
    setCollapsedSkillGroups((prev) => ({ ...prev, [groupKey]: !prev[groupKey] }));
  }, []);

  const toggleSelectedHubSkill = useCallback((name: string) => {
    setSelectedHubSkills((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  }, []);

  const resetSkillHubFilters = useCallback(() => {
    setSkillSearch('');
    setSkillFilterStatus('all');
    setSkillFilterGroup('all');
    setSkillFilterPlugin('all');
    setSkillFilterTarget('all');
  }, []);

  useEffect(() => {
    if (!active || rightView !== 'console' || tab !== 'skill' || skillAgent !== 'hub') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        const targetEl = e.target as HTMLElement | null;
        if (targetEl?.closest('.xterm, .monaco-editor')) return;
        const input = skillSearchInputRef.current;
        if (!input) return;
        e.preventDefault();
        input.focus();
        input.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, rightView, tab, skillAgent]);

  const {
    skillHubStats,
    skillGroupOptions,
    skillPluginOptions,
    skillTargetOptions,
    filteredHubSkills,
    hasActiveSkillFilters,
    groupedHubSections,
    isGroupedSkillView,
  } = useMemo(() => {
    const all = skillHub?.skills ?? [];
    let enabledCount = 0;
    let disabledCount = 0;
    let attentionCount = 0;
    const groupSet = new Set<string>();
    const pluginSet = new Set<string>();
    const targetSet = new Set<string>();
    for (const row of skills ?? []) {
      if (row.editable) targetSet.add(row.agent);
    }
    for (const s of all) {
      if (s.enabled) enabledCount += 1;
      else disabledCount += 1;
      if (summarizeSkillStates(s).needsAttention) attentionCount += 1;
      const g = s.group?.trim();
      if (g) groupSet.add(g);
      for (const p of skillToPlugins.get(s.name) ?? []) pluginSet.add(p);
      for (const tgt of s.targets) {
        if (tgt && tgt !== 'all') targetSet.add(tgt);
      }
    }

    const tokens = skillSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = all.filter((s) => {
      const summary = summarizeSkillStates(s);
      if (skillFilterStatus === 'enabled' && !s.enabled) return false;
      if (skillFilterStatus === 'disabled' && s.enabled) return false;
      if (skillFilterStatus === 'attention' && !summary.needsAttention) return false;

      const groupName = s.group?.trim() ?? '';
      if (skillFilterGroup === '__ungrouped__' && groupName) return false;
      if (skillFilterGroup !== 'all' && skillFilterGroup !== '__ungrouped__' && groupName !== skillFilterGroup) {
        return false;
      }

      const plugins = skillToPlugins.get(s.name) ?? [];
      if (skillFilterPlugin === '__standalone__' && plugins.length > 0) return false;
      if (skillFilterPlugin !== 'all' && skillFilterPlugin !== '__standalone__' && !plugins.includes(skillFilterPlugin)) {
        return false;
      }

      if (skillFilterTarget !== 'all') {
        const matchesTarget =
          s.targets.includes('all') ||
          s.targets.includes(skillFilterTarget) ||
          s.states.some((st) => st.agent === skillFilterTarget && st.state !== 'clean');
        if (!matchesTarget) return false;
      }

      if (tokens.length > 0) {
        const haystack = [
          s.name,
          s.description ?? '',
          s.group ?? '',
          s.dir_path,
          s.targets.join(' '),
          plugins.join(' '),
        ]
          .join(' ')
          .toLowerCase();
        for (const tok of tokens) {
          if (!haystack.includes(tok)) return false;
        }
      }
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      if (skillSortBy === 'enabled-first') {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        return a.name.localeCompare(b.name);
      }
      if (skillSortBy === 'disabled-first') {
        if (a.enabled !== b.enabled) return a.enabled ? 1 : -1;
        return a.name.localeCompare(b.name);
      }
      if (skillSortBy === 'issues-first') {
        const sa = summarizeSkillStates(a);
        const sb = summarizeSkillStates(b);
        const rankA = a.dir_path === '' || sa.conflicts > 0 ? 0 : sa.pending > 0 ? 1 : 2;
        const rankB = b.dir_path === '' || sb.conflicts > 0 ? 0 : sb.pending > 0 ? 1 : 2;
        if (rankA !== rankB) return rankA - rankB;
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        return a.name.localeCompare(b.name);
      }
      if (skillSortBy === 'name-desc') {
        return b.name.localeCompare(a.name);
      }
      return a.name.localeCompare(b.name);
    });

    const groupOpts = Array.from(groupSet).sort((a, b) => a.localeCompare(b));
    const useGrouped = skillGroupBy === 'custom' && groupOpts.length > 0;
    const sections: {
      key: string;
      label: string;
      isNamed: boolean;
      skills: HubSkillView[];
      enabledCount: number;
    }[] = [];

    if (useGrouped) {
      const byGroup = new Map<string, HubSkillView[]>();
      const ungrouped: HubSkillView[] = [];
      for (const item of sorted) {
        const g = item.group?.trim();
        if (g) {
          const list = byGroup.get(g) ?? [];
          list.push(item);
          byGroup.set(g, list);
        } else {
          ungrouped.push(item);
        }
      }
      for (const gName of Array.from(byGroup.keys()).sort((a, b) => a.localeCompare(b))) {
        const list = byGroup.get(gName)!;
        sections.push({
          key: gName,
          label: gName,
          isNamed: true,
          skills: list,
          enabledCount: list.filter((x) => x.enabled).length,
        });
      }
      if (ungrouped.length > 0) {
        sections.push({
          key: '__ungrouped__',
          label: '',
          isNamed: false,
          skills: ungrouped,
          enabledCount: ungrouped.filter((x) => x.enabled).length,
        });
      }
    }

    return {
      skillHubStats: {
        total: all.length,
        enabled: enabledCount,
        disabled: disabledCount,
        attention: attentionCount,
      },
      skillGroupOptions: groupOpts,
      skillPluginOptions: Array.from(pluginSet).sort((a, b) => a.localeCompare(b)),
      skillTargetOptions: Array.from(targetSet).sort((a, b) => a.localeCompare(b)),
      filteredHubSkills: sorted,
      hasActiveSkillFilters:
        tokens.length > 0 ||
        skillFilterStatus !== 'all' ||
        skillFilterGroup !== 'all' ||
        skillFilterPlugin !== 'all' ||
        skillFilterTarget !== 'all',
      groupedHubSections: sections,
      isGroupedSkillView: useGrouped,
    };
  }, [
    skillHub,
    skills,
    skillToPlugins,
    skillSearch,
    skillFilterStatus,
    skillFilterGroup,
    skillFilterPlugin,
    skillFilterTarget,
    skillSortBy,
    skillGroupBy,
  ]);

  const handleBatchAssignGroup = useCallback(
    async (names: string[], nextGroup: string | null) => {
      if (names.length === 0 || batchBusy) return;
      setBatchBusy(true);
      try {
        const updated = await skillHubSetGroup(names, nextGroup);
        toast.success(t('console.skillHub.group.msgUpdated', { count: String(updated) }));
        setSelectedHubSkills([]);
        if (nextGroup) setBatchGroupInput('');
        await loadSkillHub();
      } catch (e) {
        toast.error(String(e));
      } finally {
        setBatchBusy(false);
      }
    },
    [batchBusy, loadSkillHub, t, toast],
  );

  const handleBatchSetEnabled = useCallback(
    async (names: string[], enabled: boolean) => {
      if (names.length === 0 || batchBusy) return;
      setBatchBusy(true);
      try {
        const updated = await skillHubSetEnabledBatch(names, enabled);
        toast.success(t('console.skillHub.group.msgBatchEnabled', { count: String(updated) }));
        await loadSkillHub();
      } catch (e) {
        toast.error(String(e));
      } finally {
        setBatchBusy(false);
      }
    },
    [batchBusy, loadSkillHub, t, toast],
  );

  const handleCommitRenameGroup = useCallback(async () => {
    if (!renamingSkillGroup || batchBusy) return;
    const trimmed = renamingSkillGroup.value.trim();
    if (!trimmed || trimmed === renamingSkillGroup.oldName) {
      setRenamingSkillGroup(null);
      return;
    }
    setBatchBusy(true);
    try {
      await skillHubRenameGroup(renamingSkillGroup.oldName, trimmed);
      toast.success(
        t('console.skillHub.group.msgRenamed', {
          from: renamingSkillGroup.oldName,
          to: trimmed,
        }),
      );
      setRenamingSkillGroup(null);
      await loadSkillHub();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setBatchBusy(false);
    }
  }, [batchBusy, loadSkillHub, renamingSkillGroup, t, toast]);

  const handleDissolveSkillGroup = useCallback(
    async (groupName: string) => {
      if (batchBusy) return;
      if (armedDissolveGroup !== groupName) {
        setArmedDissolveGroup(groupName);
        return;
      }
      setArmedDissolveGroup(null);
      setBatchBusy(true);
      try {
        await skillHubRenameGroup(groupName, null);
        toast.success(t('console.skillHub.group.msgDissolved', { name: groupName }));
        if (skillFilterGroup === groupName) setSkillFilterGroup('all');
        await loadSkillHub();
      } catch (e) {
        toast.error(String(e));
      } finally {
        setBatchBusy(false);
      }
    },
    [armedDissolveGroup, batchBusy, loadSkillHub, skillFilterGroup, t, toast],
  );

  const openStore = () => {
    setOpenedStoreSnapshot(storeSnapshotRef.current);
    setRightNavDir('push');
    setRightView('store');
  };

  const closeStore = () => {
    setRightNavDir('pop');
    setRightView('console');
  };

  const handleStoreSnapshotChange = useCallback((snap: McpStoreSnapshot) => {
    storeSnapshotRef.current = snap;
  }, []);

  const refreshGlobalVars = useCallback(async () => {
    try {
      setGlobalVars(await getGlobalEnvVars());
    } catch (e) {
      toast.error(String(e));
    }
  }, [toast]);

  const handleSkillHubImportFolder = async () => {
    try {
      const selected = await selectDirectory();
      if (!selected) return;
      await skillHubUpsert('', ['all'], true, null, null, selected);
      toast.success(t('console.skillHub.msg.imported'));
      await loadSkillHub();
    } catch (e) {
      toast.error(String(e));
    }
  };

  const handlePluginHubImportFolder = async () => {
    try {
      const selected = await selectDirectory();
      if (!selected) return;
      const rep = await pluginHubImportDir(selected, null, ['all'], true);
      toast.success(
        t('console.pluginHub.msg.imported', {
          name: rep.name,
          mcps: String(rep.imported_mcps.length),
          skills: String(rep.imported_skills.length),
        }),
      );
      await Promise.all([loadPluginHub(), loadHub(), loadSkillHub()]);
    } catch (e) {
      toast.error(String(e));
    }
  };

  const handlePrimaryAdd = () => {
    if (tab === 'mcp') {
      if (mcpAgent === 'hub') {
        setHubDraft({ mode: 'add' });
      } else if (selectedMcpRow?.capability === 'writable') {
        setDraft({ mode: 'add', agent: mcpAgent });
      }
    } else if (tab === 'skill' && skillAgent === 'hub') {
      setSkillHubDraft({ mode: 'add' });
    } else if (tab === 'plugin') {
      setPluginHubDraft({ mode: 'add' });
    } else if (tab === 'ui-plugins') {
      setUiPluginDraft({ mode: 'add' });
    } else if (tab === 'secrets') {
      setSecretDraft({ mode: 'add' });
    }
  };

  return (
    <div className="ext-console-page">
      <div className="window-topbar" data-tauri-drag-region>
        <div className="window-topbar-left">
          {onToggleSidebar && (
            <button
              onClick={onToggleSidebar}
              className="sidebar-toggle-mini-btn"
              title={isSidebarCollapsed ? t('proj.sidebar.expand') : t('proj.sidebar.collapse')}
              style={{ marginLeft: '0px', marginRight: '0px' }}
            >
              {isSidebarCollapsed ? '▶' : '◀'}
            </button>
          )}
        </div>
        <div className="window-topbar-right">
          <WindowControlButtons />
        </div>
      </div>
      <div
        ref={shellRef}
        className={`ext-console-shell ${isDraggingSplit ? 'is-resizing' : ''}`}
        style={{ '--ext-bottom-height': `${bottomHeightPct}%` } as React.CSSProperties}
      >
      {/* 宽屏左栏 / 窄屏下栏：运行模板列表 / Agent 测试台终端 */}
      <section className={`ext-pane-left ${session ? 'is-terminal' : ''} ${bottomCollapsed ? 'is-collapsed' : ''}`}>
        {session ? (
          <>
            <div data-tauri-drag-region className="ext-terminal-head">
              <div data-tauri-drag-region className="console-session-pill">
                <span data-tauri-drag-region className="csp-title">
                  {session.title}
                </span>
                <button
                  type="button"
                  className="csp-close"
                  title={t('console.tab.close')}
                  aria-label={t('console.tab.close')}
                  onClick={() => setSession(null)}
                >
                  <svg width="9" height="9" viewBox="0 0 12 12" aria-hidden="true" style={{ display: 'block' }}>
                    <path d="M1.6 1.6 L10.4 10.4 M10.4 1.6 L1.6 10.4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" fill="none" />
                  </svg>
                </button>
              </div>
              <button
                type="button"
                className={`ext-pane-collapse-btn ${bottomCollapsed ? 'is-collapsed' : ''}`}
                title={bottomCollapsed ? t('console.pane.expand') : t('console.pane.collapse')}
                aria-label={bottomCollapsed ? t('console.pane.expand') : t('console.pane.collapse')}
                aria-expanded={!bottomCollapsed}
                onClick={() => setBottomCollapsed((prev) => !prev)}
              >
                <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="M2.5 4.5 L6 8 L9.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                </svg>
              </button>
            </div>
            <div className="ext-terminal-body">
              <TerminalTab
                key={session.id}
                sessionId={session.id}
                cwd={session.cwd}
                command={session.command}
                args={session.args}
                env={session.env}
                isVisible={active && !bottomCollapsed}
                isFocused={active && !bottomCollapsed}
                theme={theme}
                fontSize={fontSize}
                fontFamily={fontFamily}
              />
            </div>
          </>
        ) : (
          <>
            <div data-tauri-drag-region className="ext-tpl-header">
              <div data-tauri-drag-region className="ext-tpl-header-text">
                <span data-tauri-drag-region className="ext-tpl-title">{t('console.template.listTitle')}</span>
                <span data-tauri-drag-region className="ext-tpl-subtitle">{t('console.template.listSubTitle')}</span>
              </div>
              <div className="ext-tpl-header-actions">
                {agentTemplates.length > 0 && (
                  <span className="ext-count-pill">{agentTemplates.length}</span>
                )}
                <button
                  type="button"
                  className={`ext-pane-collapse-btn ${bottomCollapsed ? 'is-collapsed' : ''}`}
                  title={bottomCollapsed ? t('console.pane.expand') : t('console.pane.collapse')}
                  aria-label={bottomCollapsed ? t('console.pane.expand') : t('console.pane.collapse')}
                  aria-expanded={!bottomCollapsed}
                  onClick={() => setBottomCollapsed((prev) => !prev)}
                >
                  <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M2.5 4.5 L6 8 L9.5 4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                  </svg>
                </button>
              </div>
            </div>
            <div className="ext-tpl-list">
              {agentTemplates.length === 0 ? (
                <div className="ext-empty-card">{t('console.template.empty')}</div>
              ) : (
                agentTemplates.map((tpl) => {
                  const tool = tools.find((item) => item.id === tpl.cli_id);
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      className="ext-tpl-card"
                      onClick={() => launch(tpl)}
                    >
                      <span className="ext-tpl-top">
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                          <AgentIcon command={tool?.name} cliPath={tool?.path} name={tpl.name} size={15} />
                          <span className="ext-tpl-name">{tpl.name}</span>
                        </span>
                        {tool && <span className="ext-tpl-tool">{tool.name}</span>}
                      </span>
                      {tpl.args.length > 0 && (
                        <span className="ext-tpl-args">{tpl.args.join(' ')}</span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </section>

      {/* 窄屏上下两屏分隔拖拽手柄（仅终端态且未折叠时显示） */}
      {session && !bottomCollapsed && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t('console.pane.resize')}
          title={t('console.pane.resize')}
          className="ext-pane-resizer"
          onMouseDown={handleResizerMouseDown}
          onDoubleClick={() => setBottomHeightPct(44)}
        >
          <span className="ext-pane-resizer-pill" aria-hidden="true" />
        </div>
      )}

      {/* 宽屏右栏 / 窄屏上栏：MCP / Skill 管理面板或推进式 MCP 商店 */}
      <section className="ext-pane-right">
        {rightView === 'store' ? (
          <div
            className={`ext-pane-stage ${rightNavDir === 'push' ? 'is-push' : rightNavDir === 'pop' ? 'is-pop' : ''}`}
            key="right-store"
          >
            <McpStorePane
              active={active && rightView === 'store'}
              agents={(mcp ?? []).map((row) => row.agent)}
              hubServers={hub?.servers ?? []}
              globalVars={globalVars}
              initialSettings={registrySettings}
              initialSnapshot={openedStoreSnapshot}
              onSnapshotChange={handleStoreSnapshotChange}
              onSettingsChanged={setRegistrySettings}
              onRefreshGlobalVars={refreshGlobalVars}
              onInstalled={async () => {
                setTab('mcp');
                setMcpAgent('hub');
                await Promise.all([loadHub(), loadMcp()]);
              }}
              onBack={closeStore}
            />
          </div>
        ) : (
        <div
          className={`ext-pane-stage ${rightNavDir === 'push' ? 'is-push' : rightNavDir === 'pop' ? 'is-pop' : ''}`}
          key="right-console"
        >
        <div data-tauri-drag-region className="ext-topbar">
          <div className="ext-seg-pill">
            <button
              type="button"
              className={`ext-seg-btn ${tab === 'mcp' ? 'active' : ''}`}
              onClick={() => setTab('mcp')}
            >
              {t('console.tab.mcp')}
            </button>
            <button
              type="button"
              className={`ext-seg-btn ${tab === 'skill' ? 'active' : ''}`}
              onClick={() => setTab('skill')}
            >
              {t('console.tab.skill')}
            </button>
            <button
              type="button"
              className={`ext-seg-btn ${tab === 'plugin' ? 'active' : ''}`}
              onClick={() => setTab('plugin')}
            >
              {t('console.tab.plugin')}
            </button>
            <button
              type="button"
              className={`ext-seg-btn ${tab === 'secrets' ? 'active' : ''}`}
              onClick={() => setTab('secrets')}
            >
              {t('console.tab.secrets')}
            </button>
            <button
              type="button"
              className={`ext-seg-btn ${tab === 'ui-plugins' ? 'active' : ''}`}
              onClick={() => setTab('ui-plugins')}
            >
              {t('console.tab.uiPlugins')}
            </button>
          </div>
          <div data-tauri-drag-region className="ext-topbar-spacer" />
          {tab === 'mcp' && (
            <button
              type="button"
              className="ext-btn-store"
              onClick={openStore}
            >
              <svg
                className="ext-btn-store-icon"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                aria-hidden="true"
              >
                <rect x="2" y="2" width="5" height="5" rx="1.4" stroke="currentColor" strokeWidth="1.4" fill="none" />
                <rect x="2" y="9" width="5" height="5" rx="1.4" stroke="currentColor" strokeWidth="1.4" fill="none" />
                <rect x="9" y="9" width="5" height="5" rx="1.4" stroke="currentColor" strokeWidth="1.4" fill="none" />
                <path d="M11.5 1.7 L12.2 3.8 L14.3 4.5 L12.2 5.2 L11.5 7.3 L10.8 5.2 L8.7 4.5 L10.8 3.8 Z" fill="currentColor" />
              </svg>
              <span className="ext-btn-store-label">{t('console.store.browseBtn')}</span>
              <span className="ext-btn-store-arrow" aria-hidden="true">
                <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
                  <path
                    d="M2.5 6H9.5M6.5 3L9.5 6L6.5 9"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    fill="none"
                  />
                </svg>
              </span>
            </button>
          )}
          {canAddSkill && (
            <button
              type="button"
              className="ext-btn-tool"
              onClick={() => void handleSkillHubImportFolder()}
            >
              {t('console.skillHub.importFolder')}
            </button>
          )}
          {canAddPlugin && (
            <button
              type="button"
              className="ext-btn-tool"
              onClick={() => void handlePluginHubImportFolder()}
            >
              {t('console.pluginHub.importFolder')}
            </button>
          )}
          {(canAddMcp || canAddSkill || canAddPlugin || canAddUiPlugin || canAddSecret) && (
            <button type="button" className="ext-btn-primary" onClick={handlePrimaryAdd}>
              {canAddMcp
                ? t('console.addEntry')
                : canAddSkill
                  ? t('console.skillHub.addSkill')
                  : canAddPlugin
                    ? t('console.pluginHub.addPlugin')
                    : canAddUiPlugin
                      ? t('console.uiPlugins.add')
                      : t('console.secrets.add')}
            </button>
          )}
        </div>

        <div className="ext-pane-scroll">
          {tab === 'mcp' && (
            <>
              {/* MCP 子 tab：默认「中转站」，其后依次是各 Agent */}
              <div className="ext-scope-rail">
                <button
                  type="button"
                  className={`ext-scope-chip is-hub ${mcpAgent === 'hub' ? 'active' : ''}`}
                  onClick={() => setMcpAgent('hub')}
                >
                  {t('console.tab.hub')}
                  {hub && hub.servers.length > 0 && (
                    <span className="ext-scope-count">{hub.servers.length}</span>
                  )}
                </button>
                {(mcp ?? []).map((row) => (
                  <button
                    key={row.agent}
                    type="button"
                    className={`ext-scope-chip ${mcpAgent === row.agent ? 'active' : ''}`}
                    onClick={() => setMcpAgent(row.agent)}
                  >
                    {row.agent}
                    {row.capability === 'writable' && row.entries.length > 0 && (
                      <span className="ext-scope-count">{row.entries.length}</span>
                    )}
                  </button>
                ))}
                {!mcp && <span className="ext-modal-hint">{t('console.loading')}</span>}
              </div>

              {mcpAgent === 'hub' && hub && (
                <div className="ext-card-list">
                  <HubCommandBar
                    kind="mcp"
                    items={hub.servers}
                    syncing={hubSyncing}
                    collecting={hubCollecting}
                    collectTitle={t('console.hub.collectTitle')}
                    refreshTitle={t('console.hub.refreshTitle')}
                    onReload={() => { loadHub(); loadMcp(); }}
                    onCollect={handleHubCollect}
                    onSync={() => handleHubSync(false, null)}
                  />
                  {hub.servers.length === 0 && (
                    <div className="ext-empty-card">{t('console.hub.empty')}</div>
                  )}
                  {hub.servers.map((s) => {
                    const hasConflict = s.states.some((st) => st.state === 'conflict');
                    const isOrphan = s.transport === '';
                    const probeKey = `hub:${s.name}`;
                    const probeResult = probeResults[probeKey];
                    const isProbing = probing === probeKey;
                    const targetLine = isOrphan
                      ? '—'
                      : s.transport === 'stdio'
                        ? formatCommandLine([s.command ?? '', ...s.args].filter(Boolean))
                        : s.url ?? '';
                    return (
                      <div
                        key={s.name}
                        className={`ext-item-card ${hasConflict ? 'has-conflict' : ''} ${!s.enabled ? 'is-disabled' : ''}`}
                      >
                        <div className="ext-card-head">
                          <div className="ext-card-title-block">
                            <div className="ext-card-title-row">
                              <span className="ext-card-name">{s.name}</span>
                              {isOrphan ? (
                                <span className="ext-badge warn">{t('console.hub.deletedBadge')}</span>
                              ) : (
                                <>
                                  <span className={`ext-badge ${s.transport === 'stdio' ? 'purple' : 'sky'}`}>
                                    {s.transport}
                                  </span>
                                  <span className={`ext-badge ${s.enabled ? 'ok' : 'warn'}`}>
                                    {s.enabled ? t('console.enabled') : t('console.disabled')}
                                  </span>
                                </>
                              )}
                              <span className="ext-badge">
                                {t('console.hub.targets')}: {s.targets.join(', ')}
                              </span>
                              {s.env_keys.length > 0 && (
                                <span className="ext-badge" title={s.env_keys.join(', ')}>
                                  env · {s.env_keys.length}
                                </span>
                              )}
                              {s.header_keys.length > 0 && (
                                <span className="ext-badge" title={s.header_keys.join(', ')}>
                                  headers · {s.header_keys.length}
                                </span>
                              )}
                              {(mcpToPlugins.get(s.name)?.length ?? 0) > 0 && (
                                <span className="ext-badge sky">
                                  {t('console.pluginHub.belongsTo', { names: mcpToPlugins.get(s.name)!.join(', ') })}
                                </span>
                              )}
                              {probeResult && (
                                <span
                                  className={`ext-badge ${probeResult.state === 'alive' ? 'ok' : 'warn'}`}
                                  title={`${probeResult.detail || probeResult.code || '-'} · ${probeResult.latency_ms}ms`}
                                >
                                  {t(`console.probe.${probeResult.state}`)}
                                  {probeResult.latency_ms > 0 ? ` · ${probeResult.latency_ms}ms` : ''}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="ext-card-actions">
                            {hasConflict && (
                              <button
                                type="button"
                                className={`ext-act-btn is-armed ${armedHub === `force:${s.name}` ? 'is-danger-armed' : ''}`}
                                onClick={() => handleHubForce(s)}
                              >
                                {armedHub === `force:${s.name}` ? t('console.hub.forceConfirm') : t('console.hub.force')}
                              </button>
                            )}
                            {!isOrphan && (
                              <button
                                type="button"
                                className="ext-act-btn"
                                disabled={Boolean(probing)}
                                onClick={() => handleHubProbe(s)}
                              >
                                {isProbing ? t('console.probe.testing') : t('console.probe')}
                              </button>
                            )}
                            {!isOrphan && (
                              <button type="button" className="ext-act-btn" onClick={() => openHubEdit(s)}>
                                {t('console.edit')}
                              </button>
                            )}
                            <button
                              type="button"
                              className={`ext-act-btn is-armed ${armedHub === `del:${s.name}` ? 'is-danger-armed' : ''}`}
                              onClick={() => handleHubDelete(s)}
                            >
                              {armedHub === `del:${s.name}` ? t('console.delete.confirm') : t('console.delete')}
                            </button>
                          </div>
                        </div>
                        <div className="ext-code-well">{targetLine}</div>
                        <FanoutStatusBar states={s.states} />
                      </div>
                    );
                  })}
                </div>
              )}

              {selectedMcpRow && (
                <>
                  {renderNote(selectedMcpRow)}
                  {selectedMcpRow.capability === 'writable' && (
                    <div className="ext-agent-banner">
                      <div className="ext-agent-sources">
                        {selectedMcpRow.sources.map((src) => (
                          <div key={src.path} className="ext-source-line">
                            <span className={`ext-badge ${src.active ? 'ok' : ''}`}>
                              {t(`console.role.${src.role}`)}
                            </span>
                            <span className="ext-source-path" title={src.path}>
                              {src.path}
                            </span>
                            <span style={{ flexShrink: 0 }}>{t(`console.state.${src.read_state}`)}</span>
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="ext-btn-sync"
                        disabled={hubSyncing}
                        onClick={() => handleHubSync(false, mcpAgent)}
                        title={t('console.hub.syncAgentTitle', { agent: mcpAgent })}
                      >
                        {hubSyncing ? t('console.hub.syncing') : t('console.hub.syncFromHub')}
                      </button>
                    </div>
                  )}
                  <div className="ext-card-list">
                    {selectedMcpRow.entries.length === 0 && selectedMcpRow.capability === 'writable' && (
                      <div className="ext-empty-card">{t('console.empty.mcp')}</div>
                    )}
                    {selectedMcpRow.entries.map((entry) => {
                      const probeKey = `${mcpAgent}:${entry.name}`;
                      const probeResult = probeResults[probeKey];
                      const isProbing = probing === probeKey;
                      const managedByHub = Boolean(
                        hub?.servers.some(
                          (s) => s.name === entry.name && s.states.some((st) => st.agent === mcpAgent && st.state !== 'clean'),
                        ),
                      );
                      return (
                        <div
                          key={`${entry.source_path}:${entry.name}`}
                          className={`ext-item-card ${entry.enabled === false ? 'is-disabled' : ''}`}
                        >
                          <div className="ext-card-head">
                            <div className="ext-card-title-block">
                              <div className="ext-card-title-row">
                                <span className="ext-card-name">{entry.name}</span>
                                <span
                                  className={`ext-badge ${
                                    entry.transport === 'unknown'
                                      ? 'warn'
                                      : entry.transport === 'stdio'
                                        ? 'purple'
                                        : 'sky'
                                  }`}
                                >
                                  {t(`console.transport.${entry.transport}`)}
                                </span>
                                {managedByHub && (
                                  <span className="ext-badge ok">{t('console.hub.managedBadge')}</span>
                                )}
                                {entry.enabled !== null && (
                                  <span className={`ext-badge ${entry.enabled ? 'ok' : 'warn'}`}>
                                    {entry.enabled ? t('console.enabled') : t('console.disabled')}
                                  </span>
                                )}
                                {probeResult && (
                                  <span
                                    className={`ext-badge ${probeResult.state === 'alive' ? 'ok' : 'warn'}`}
                                    title={`${probeResult.detail || probeResult.code || '-'} · ${probeResult.latency_ms}ms`}
                                  >
                                    {t(`console.probe.${probeResult.state}`)}
                                    {probeResult.latency_ms > 0 ? ` · ${probeResult.latency_ms}ms` : ''}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="ext-card-actions">
                              {selectedMcpRow.toggle_supported && entry.enabled !== null && (
                                <button
                                  type="button"
                                  className="ext-act-btn"
                                  onClick={() => handleToggle(entry, !entry.enabled)}
                                >
                                  {entry.enabled ? t('console.skill.disable') : t('console.skill.enable')}
                                </button>
                              )}
                              <button
                                type="button"
                                className="ext-act-btn"
                                disabled={Boolean(probing)}
                                onClick={() => handleProbe(entry)}
                              >
                                {isProbing ? t('console.probe.testing') : t('console.probe')}
                              </button>
                              <button
                                type="button"
                                className="ext-act-btn"
                                onClick={() => setDraft({ mode: 'edit', agent: mcpAgent, entry, managedByHub })}
                              >
                                {t('console.edit')}
                              </button>
                              <button
                                type="button"
                                className={`ext-act-btn is-armed ${armedDelete === entry.name ? 'is-danger-armed' : ''}`}
                                onClick={() => handleDelete(entry)}
                              >
                                {armedDelete === entry.name ? t('console.delete.confirm') : t('console.delete')}
                              </button>
                            </div>
                          </div>
                          <div className="ext-code-well">
                            {entry.target || t('console.transport.unknown')}
                          </div>
                          <div className="ext-source-foot">
                            {t('console.source')}: {entry.source_path}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'skill' && (
            <>
              <div className="ext-scope-rail">
                <button
                  type="button"
                  className={`ext-scope-chip is-hub ${skillAgent === 'hub' ? 'active' : ''}`}
                  onClick={() => setSkillAgent('hub')}
                >
                  {t('console.tab.hub')}
                  {skillHub && skillHub.skills.length > 0 && (
                    <span className="ext-scope-count">{skillHub.skills.length}</span>
                  )}
                </button>
                {(skills ?? []).map((row) => (
                  <button
                    key={row.agent}
                    type="button"
                    className={`ext-scope-chip ${skillAgent === row.agent ? 'active' : ''}`}
                    onClick={() => setSkillAgent(row.agent)}
                  >
                    {row.agent}
                    {row.skills.length > 0 && (
                      <span className="ext-scope-count">{row.skills.length}</span>
                    )}
                  </button>
                ))}
                {!skills && <span className="ext-modal-hint">{t('console.loading')}</span>}
              </div>

              {skillAgent === 'hub' && skillHub && (
                <div className="ext-card-list">
                  <HubCommandBar
                    kind="skill"
                    items={skillHub.skills}
                    syncing={skillHubSyncing}
                    collecting={skillHubCollecting}
                    collectTitle={t('console.skillHub.collectTitle')}
                    onReload={() => { loadSkillHub(); loadSkills(); }}
                    onCollect={handleSkillHubCollect}
                    onSync={() => handleSkillHubSync(false, null)}
                  />
                  {skillHub.skills.length > 0 && (
                    <div className="ext-skill-controls">
                      <div className="ext-skill-search-row">
                        <div className="ext-skill-search-wrap">
                          <svg
                            className="ext-skill-search-icon"
                            width="13"
                            height="13"
                            viewBox="0 0 16 16"
                            aria-hidden="true"
                          >
                            <circle cx="7" cy="7" r="4.6" stroke="currentColor" strokeWidth="1.5" fill="none" />
                            <path d="M10.6 10.6 L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                          </svg>
                          <input
                            ref={skillSearchInputRef}
                            type="text"
                            className="input ext-skill-search-input"
                            value={skillSearch}
                            placeholder={t('console.skillHub.searchPlaceholder')}
                            aria-label={t('console.skillHub.searchPlaceholder')}
                            onChange={(e) => setSkillSearch(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape' && skillSearch) {
                                e.preventDefault();
                                setSkillSearch('');
                              }
                            }}
                          />
                          {skillSearch && (
                            <button
                              type="button"
                              className="ext-skill-search-clear"
                              title={t('console.skillHub.clearSearch')}
                              aria-label={t('console.skillHub.clearSearch')}
                              onClick={() => setSkillSearch('')}
                            >
                              <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true">
                                <path d="M2 2 L10 10 M10 2 L2 10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                              </svg>
                            </button>
                          )}
                        </div>
                        <select
                          className="input ext-store-sort-select"
                          aria-label={t('console.skillHub.sortLabel')}
                          value={skillSortBy}
                          onChange={(e) => handleSkillSortChange(e.target.value as SkillHubSortBy)}
                        >
                          <option value="enabled-first">{t('console.skillHub.sort.enabledFirst')}</option>
                          <option value="disabled-first">{t('console.skillHub.sort.disabledFirst')}</option>
                          <option value="issues-first">{t('console.skillHub.sort.issuesFirst')}</option>
                          <option value="name-asc">{t('console.skillHub.sort.nameAsc')}</option>
                          <option value="name-desc">{t('console.skillHub.sort.nameDesc')}</option>
                        </select>
                        <div className="ext-skill-view-seg" role="group" aria-label="Skill view mode">
                          <button
                            type="button"
                            className={`ext-skill-view-btn ${skillViewMode === 'compact' ? 'active' : ''}`}
                            onClick={() => handleSkillViewModeChange('compact')}
                          >
                            {t('console.skillHub.view.compact')}
                          </button>
                          <button
                            type="button"
                            className={`ext-skill-view-btn ${skillViewMode === 'detailed' ? 'active' : ''}`}
                            onClick={() => handleSkillViewModeChange('detailed')}
                          >
                            {t('console.skillHub.view.detailed')}
                          </button>
                        </div>
                        <button
                          type="button"
                          className={`ext-skill-ctrl-btn ${skillGroupBy === 'custom' ? 'active' : ''}`}
                          onClick={() =>
                            handleSkillGroupByChange(skillGroupBy === 'custom' ? 'none' : 'custom')
                          }
                        >
                          {t('console.skillHub.group.toggleBtn')}
                        </button>
                        <button
                          type="button"
                          className={`ext-skill-ctrl-btn ${skillBatchMode ? 'active' : ''}`}
                          onClick={() => {
                            setSkillBatchMode((prev) => {
                              if (prev) setSelectedHubSkills([]);
                              return !prev;
                            });
                          }}
                        >
                          {t('console.skillHub.batch.toggleBtn')}
                        </button>
                      </div>
                      <div className="ext-skill-filter-row">
                        <div className="ext-store-cat-rail">
                          {(
                            [
                              ['all', skillHubStats.total, 'console.skillHub.filter.all'],
                              ['enabled', skillHubStats.enabled, 'console.skillHub.filter.enabled'],
                              ['disabled', skillHubStats.disabled, 'console.skillHub.filter.disabled'],
                              ['attention', skillHubStats.attention, 'console.skillHub.filter.attention'],
                            ] as const
                          ).map(([key, count, labelKey]) => (
                            <button
                              key={key}
                              type="button"
                              className={`ext-store-cat-chip ${skillFilterStatus === key ? 'active' : ''}`}
                              onClick={() => setSkillFilterStatus(key)}
                            >
                              <span>{t(labelKey)}</span>
                              <span className="ext-skill-chip-count">{count}</span>
                            </button>
                          ))}
                        </div>
                        <div className="ext-skill-filter-selects">
                          {skillGroupOptions.length > 0 && (
                            <select
                              className="input ext-skill-mini-select"
                              aria-label={t('console.skillHub.group.filterAll')}
                              value={skillFilterGroup}
                              onChange={(e) => setSkillFilterGroup(e.target.value)}
                            >
                              <option value="all">{t('console.skillHub.group.filterAll')}</option>
                              {skillGroupOptions.map((g) => (
                                <option key={g} value={g}>{g}</option>
                              ))}
                              <option value="__ungrouped__">{t('console.skillHub.group.ungrouped')}</option>
                            </select>
                          )}
                          {skillPluginOptions.length > 0 && (
                            <select
                              className="input ext-skill-mini-select"
                              aria-label={t('console.skillHub.filter.pluginAll')}
                              value={skillFilterPlugin}
                              onChange={(e) => setSkillFilterPlugin(e.target.value)}
                            >
                              <option value="all">{t('console.skillHub.filter.pluginAll')}</option>
                              {skillPluginOptions.map((p) => (
                                <option key={p} value={p}>{p}</option>
                              ))}
                              <option value="__standalone__">{t('console.skillHub.filter.pluginStandalone')}</option>
                            </select>
                          )}
                          {skillTargetOptions.length > 1 && (
                            <select
                              className="input ext-skill-mini-select"
                              aria-label={t('console.skillHub.filter.targetAll')}
                              value={skillFilterTarget}
                              onChange={(e) => setSkillFilterTarget(e.target.value)}
                            >
                              <option value="all">{t('console.skillHub.filter.targetAll')}</option>
                              {skillTargetOptions.map((agent) => (
                                <option key={agent} value={agent}>{agent}</option>
                              ))}
                            </select>
                          )}
                          {hasActiveSkillFilters && (
                            <span className="ext-skill-result-count">
                              {t('console.skillHub.showingCount', {
                                shown: String(filteredHubSkills.length),
                                total: String(skillHub.skills.length),
                              })}
                            </span>
                          )}
                        </div>
                      </div>
                      {skillBatchMode && (
                        <div className="ext-skill-batch-bar">
                          <span className="ext-skill-batch-count">
                            {t('console.skillHub.batch.selected', { count: String(selectedHubSkills.length) })}
                          </span>
                          <button
                            type="button"
                            className="ext-act-btn"
                            disabled={filteredHubSkills.length === 0}
                            onClick={() =>
                              setSelectedHubSkills(filteredHubSkills.map((item) => item.name))
                            }
                          >
                            {t('console.skillHub.batch.selectAll')}
                          </button>
                          <button
                            type="button"
                            className="ext-act-btn"
                            disabled={selectedHubSkills.length === 0}
                            onClick={() => setSelectedHubSkills([])}
                          >
                            {t('console.skillHub.batch.clear')}
                          </button>
                          <div className="ext-skill-batch-actions">
                            <input
                              type="text"
                              className="input ext-skill-batch-input"
                              list="ext-skill-batch-group-list"
                              value={batchGroupInput}
                              placeholder={t('console.skillHub.batch.groupInput')}
                              aria-label={t('console.skillHub.batch.groupInput')}
                              onChange={(e) => setBatchGroupInput(e.target.value)}
                            />
                            <datalist id="ext-skill-batch-group-list">
                              {skillGroupOptions.map((g) => (
                                <option key={g} value={g} />
                              ))}
                            </datalist>
                            <button
                              type="button"
                              className="ext-act-btn"
                              disabled={batchBusy || selectedHubSkills.length === 0 || !batchGroupInput.trim()}
                              onClick={() =>
                                void handleBatchAssignGroup(selectedHubSkills, batchGroupInput.trim())
                              }
                            >
                              {t('console.skillHub.batch.moveToGroup')}
                            </button>
                            <button
                              type="button"
                              className="ext-act-btn"
                              disabled={batchBusy || selectedHubSkills.length === 0}
                              onClick={() => void handleBatchAssignGroup(selectedHubSkills, null)}
                            >
                              {t('console.skillHub.batch.clearGroup')}
                            </button>
                            <button
                              type="button"
                              className="ext-act-btn"
                              disabled={batchBusy || selectedHubSkills.length === 0}
                              onClick={() => void handleBatchSetEnabled(selectedHubSkills, true)}
                            >
                              {t('console.skillHub.batch.enable')}
                            </button>
                            <button
                              type="button"
                              className="ext-act-btn"
                              disabled={batchBusy || selectedHubSkills.length === 0}
                              onClick={() => void handleBatchSetEnabled(selectedHubSkills, false)}
                            >
                              {t('console.skillHub.batch.disable')}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {skillHub.skills.length === 0 && (
                    <div className="ext-empty-card">{t('console.skillHub.empty')}</div>
                  )}
                  {skillHub.skills.length > 0 && filteredHubSkills.length === 0 && (
                    <div className="ext-empty-card ext-skill-filtered-empty">
                      <span>
                        {t('console.skillHub.filteredEmpty', { total: String(skillHub.skills.length) })}
                      </span>
                      <button
                        type="button"
                        className="ext-btn-tool"
                        onClick={resetSkillHubFilters}
                      >
                        {t('console.skillHub.resetFilters')}
                      </button>
                    </div>
                  )}
                  {(() => {
                    const renderSkillCard = (s: HubSkillView, hideGroupBadge: boolean) => {
                      const hasConflict = s.states.some((st) => st.state === 'conflict');
                      const isOrphan = s.dir_path === '';
                      const isCompact = skillViewMode === 'compact';
                      const isExpanded = !isCompact || Boolean(expandedHubSkills[s.name]);
                      const isChecked = selectedHubSkills.includes(s.name);
                      const stateSummary = summarizeSkillStates(s);
                      const stateTooltip = s.states
                        .map((st) => `${st.agent}: ${t(`console.hub.state.${st.state}`)}${st.detail ? ` (${st.detail})` : ''}`)
                        .join('\n');
                      return (
                        <div
                          key={s.name}
                          className={`ext-item-card ${isCompact ? 'is-compact' : ''} ${isExpanded ? 'is-expanded' : ''} ${hasConflict ? 'has-conflict' : ''} ${!s.enabled ? 'is-disabled' : ''}`}
                        >
                          <div className="ext-card-head">
                            <div className="ext-card-title-block">
                              <div className="ext-card-title-row">
                                {skillBatchMode && (
                                  <input
                                    type="checkbox"
                                    className="ext-skill-batch-check"
                                    checked={isChecked}
                                    aria-label={s.name}
                                    onChange={() => toggleSelectedHubSkill(s.name)}
                                  />
                                )}
                                {isCompact && (
                                  <button
                                    type="button"
                                    className={`ext-skill-expand-btn ${isExpanded ? 'is-expanded' : ''}`}
                                    aria-expanded={isExpanded}
                                    aria-label={isExpanded ? t('console.skillHub.collapseDetails') : t('console.skillHub.expandDetails')}
                                    title={isExpanded ? t('console.skillHub.collapseDetails') : t('console.skillHub.expandDetails')}
                                    onClick={() => toggleHubSkillExpanded(s.name)}
                                  >
                                    <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true">
                                      <path d="M4.2 2.5 L7.8 6 L4.2 9.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                                    </svg>
                                  </button>
                                )}
                                <span className="ext-card-name">{s.name}</span>
                                {isOrphan ? (
                                  <span className="ext-badge warn">{t('console.hub.deletedBadge')}</span>
                                ) : (
                                  <>
                                    <span className={`ext-badge ${s.enabled ? 'ok' : 'warn'}`}>
                                      {s.enabled ? t('console.enabled') : t('console.disabled')}
                                    </span>
                                    {s.version && <span className="ext-badge">v{s.version}</span>}
                                    {s.file_count > 1 && (
                                      <span className="ext-badge">
                                        {t('console.skillHub.files', { count: String(s.file_count) })}
                                      </span>
                                    )}
                                  </>
                                )}
                                {!hideGroupBadge && s.group?.trim() && (
                                  <span className="ext-badge purple">
                                    {t('console.skillHub.group.badge', { name: s.group.trim() })}
                                  </span>
                                )}
                                {isCompact && !isExpanded && (
                                  <button
                                    type="button"
                                    title={stateTooltip || undefined}
                                    className={`ext-skill-summary-pill ${
                                      stateSummary.conflicts > 0
                                        ? 'danger'
                                        : stateSummary.pending > 0
                                          ? 'warn'
                                          : stateSummary.activeCount > 0
                                            ? 'ok'
                                            : 'muted'
                                    }`}
                                    onClick={() => toggleHubSkillExpanded(s.name)}
                                  >
                                    <span className="ext-state-dot" />
                                    {stateSummary.conflicts > 0
                                      ? t('console.skillHub.summary.issues', { count: String(stateSummary.conflicts) })
                                      : stateSummary.pending > 0
                                        ? t('console.skillHub.summary.pending', { count: String(stateSummary.pending) })
                                        : stateSummary.activeCount > 0
                                          ? t('console.skillHub.summary.synced', {
                                              synced: String(stateSummary.synced),
                                              total: String(stateSummary.activeCount),
                                            })
                                          : t('console.skillHub.summary.clean')}
                                  </button>
                                )}
                                <span className="ext-badge">
                                  {t('console.hub.targets')}: {s.targets.join(', ')}
                                </span>
                                {(skillToPlugins.get(s.name)?.length ?? 0) > 0 && (
                                  <span className="ext-badge sky">
                                    {t('console.pluginHub.belongsTo', { names: skillToPlugins.get(s.name)!.join(', ') })}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="ext-card-actions">
                              {hasConflict && (
                                <button
                                  type="button"
                                  className={`ext-act-btn is-armed ${armedSkillHub === `force:${s.name}` ? 'is-danger-armed' : ''}`}
                                  onClick={() => handleSkillHubForce(s)}
                                >
                                  {armedSkillHub === `force:${s.name}` ? t('console.hub.forceConfirm') : t('console.hub.force')}
                                </button>
                              )}
                              {!isOrphan && (
                                <button
                                  type="button"
                                  className="ext-act-btn"
                                  onClick={() => setSkillHubDraft({ mode: 'edit', skill: s })}
                                >
                                  {t('console.skillHub.configure')}
                                </button>
                              )}
                              {!isOrphan && s.dir_path && (
                                <button
                                  type="button"
                                  className="ext-act-btn"
                                  onClick={() =>
                                    setSkillInspector({
                                      scopeLabel: 'Skill Hub',
                                      dirPath: s.dir_path,
                                    })
                                  }
                                >
                                  {t('console.skill.inspect')}
                                </button>
                              )}
                              <button
                                type="button"
                                className={`ext-act-btn is-armed ${armedSkillHub === `del:${s.name}` ? 'is-danger-armed' : ''}`}
                                onClick={() => handleSkillHubDelete(s)}
                              >
                                {armedSkillHub === `del:${s.name}` ? t('console.delete.confirm') : t('console.delete')}
                              </button>
                            </div>
                          </div>
                          {s.description && (
                            <div
                              className={`ext-desc-text ${isCompact && !isExpanded ? 'is-clamped' : ''}`}
                              title={isCompact && !isExpanded ? s.description : undefined}
                            >
                              {s.description}
                            </div>
                          )}
                          {isExpanded && (
                            <>
                              <FanoutStatusBar states={s.states} />
                              {s.dir_path && (
                                <div className="ext-source-foot">
                                  {t('console.source')}: {s.dir_path}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      );
                    };

                    if (isGroupedSkillView) {
                      return groupedHubSections.map((section) => {
                        const isCollapsed = Boolean(collapsedSkillGroups[section.key]);
                        const groupTitle = section.isNamed ? section.label : t('console.skillHub.group.ungrouped');
                        const groupNames = section.skills.map((x) => x.name);
                        const hasDisabledInGroup = section.skills.some((x) => !x.enabled);
                        const hasEnabledInGroup = section.skills.some((x) => x.enabled);
                        const isRenaming = renamingSkillGroup?.oldName === section.key;
                        return (
                          <div key={section.key} className="ext-skill-group-section">
                            <div className="ext-skill-group-header">
                              <div className="ext-skill-group-title-left">
                                <button
                                  type="button"
                                  className={`ext-skill-expand-btn ${!isCollapsed ? 'is-expanded' : ''}`}
                                  aria-expanded={!isCollapsed}
                                  aria-label={`${groupTitle}: ${isCollapsed ? t('console.skillHub.expandDetails') : t('console.skillHub.collapseDetails')}`}
                                  onClick={() => toggleSkillGroupCollapsed(section.key)}
                                >
                                  <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true">
                                    <path d="M4.2 2.5 L7.8 6 L4.2 9.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                                  </svg>
                                </button>
                                {isRenaming ? (
                                  <div className="ext-skill-group-rename-row">
                                    <input
                                      type="text"
                                      className="input ext-skill-batch-input"
                                      value={renamingSkillGroup.value}
                                      autoFocus
                                      onChange={(e) =>
                                        setRenamingSkillGroup({
                                          oldName: section.key,
                                          value: e.target.value,
                                        })
                                      }
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          void handleCommitRenameGroup();
                                        } else if (e.key === 'Escape') {
                                          setRenamingSkillGroup(null);
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className="ext-act-btn"
                                      disabled={batchBusy}
                                      onClick={() => void handleCommitRenameGroup()}
                                    >
                                      {t('console.skillHub.group.renameConfirm')}
                                    </button>
                                    <button
                                      type="button"
                                      className="ext-act-btn"
                                      onClick={() => setRenamingSkillGroup(null)}
                                    >
                                      {t('console.modal.cancel')}
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="ext-skill-group-title-btn"
                                      onClick={() => toggleSkillGroupCollapsed(section.key)}
                                    >
                                      {groupTitle}
                                    </button>
                                    <span className="ext-badge">
                                      {t('console.skillHub.group.stats', {
                                        count: String(section.skills.length),
                                        enabled: String(section.enabledCount),
                                      })}
                                    </span>
                                  </>
                                )}
                              </div>
                              {section.isNamed && !isRenaming && (
                                <div className="ext-skill-group-actions">
                                  {hasDisabledInGroup && (
                                    <button
                                      type="button"
                                      className="ext-act-btn"
                                      disabled={batchBusy}
                                      onClick={() => void handleBatchSetEnabled(groupNames, true)}
                                    >
                                      {t('console.skillHub.group.enableAll')}
                                    </button>
                                  )}
                                  {hasEnabledInGroup && (
                                    <button
                                      type="button"
                                      className="ext-act-btn"
                                      disabled={batchBusy}
                                      onClick={() => void handleBatchSetEnabled(groupNames, false)}
                                    >
                                      {t('console.skillHub.group.disableAll')}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="ext-act-btn"
                                    disabled={batchBusy}
                                    onClick={() =>
                                      setRenamingSkillGroup({ oldName: section.key, value: section.key })
                                    }
                                  >
                                    {t('console.skillHub.group.rename')}
                                  </button>
                                  <button
                                    type="button"
                                    className={`ext-act-btn is-armed ${armedDissolveGroup === section.key ? 'is-danger-armed' : ''}`}
                                    disabled={batchBusy}
                                    onClick={() => void handleDissolveSkillGroup(section.key)}
                                  >
                                    {armedDissolveGroup === section.key
                                      ? t('console.skillHub.group.dissolveConfirm')
                                      : t('console.skillHub.group.dissolve')}
                                  </button>
                                </div>
                              )}
                            </div>
                            {!isCollapsed && (
                              <div className="ext-skill-group-items">
                                {section.skills.map((s) => renderSkillCard(s, true))}
                              </div>
                            )}
                          </div>
                        );
                      });
                    }

                    return filteredHubSkills.map((s) => renderSkillCard(s, false));
                  })()}
                </div>
              )}

              {selectedSkillRow && (
                <>
                  {!selectedSkillRow.editable && (
                    <div className="ext-note-banner">{t('console.skill.readonly')}</div>
                  )}
                  {!selectedSkillRow.root_exists && (
                    <div className="ext-note-banner">
                      {t('console.skill.rootMissing', { path: selectedSkillRow.root_path })}
                    </div>
                  )}
                  <div className="ext-card-list">
                    {selectedSkillRow.editable && (
                      <div className="ext-agent-banner">
                        <div className="ext-agent-sources">
                          <div className="ext-source-line">
                            <span className="ext-badge ok">{selectedSkillRow.agent}</span>
                            <span className="ext-source-path" title={selectedSkillRow.root_path}>
                              {selectedSkillRow.root_path}
                            </span>
                          </div>
                        </div>
                        <div className="ext-hub-actions">
                          <button
                            type="button"
                            className="ext-btn-tool"
                            onClick={() => { loadSkills(); loadSkillHub(); }}
                          >
                            {t('console.reload')}
                          </button>
                          <button
                            type="button"
                            className="ext-btn-sync"
                            disabled={skillHubSyncing}
                            onClick={() => handleSkillHubSync(false, skillAgent)}
                            title={t('console.hub.syncAgentTitle', { agent: skillAgent })}
                          >
                            {skillHubSyncing ? t('console.hub.syncing') : t('console.hub.syncFromHub')}
                          </button>
                        </div>
                      </div>
                    )}
                    {selectedSkillRow.skills.length === 0 && (
                      <div className="ext-empty-card">{t('console.skill.emptyRoot')}</div>
                    )}
                    {selectedSkillRow.skills.map((skill) => {
                      const managedByHub = Boolean(
                        skillHub?.skills.some(
                          (h) => h.name === skill.name && h.states.some((st) => st.agent === skillAgent && st.state !== 'clean'),
                        ),
                      );
                      return (
                        <div
                          key={skill.dir_path}
                          className={`ext-item-card ${skill.state === 'disabled' ? 'is-disabled' : ''}`}
                        >
                          <div className="ext-card-head">
                            <div className="ext-card-title-block">
                              <div className="ext-card-title-row">
                                <span className="ext-card-name">{skill.name}</span>
                                {managedByHub && (
                                  <span className="ext-badge ok">{t('console.hub.managedBadge')}</span>
                                )}
                                <span
                                  className={`ext-badge ${
                                    skill.state === 'enabled' ? 'ok' : skill.state === 'disabled' ? 'warn' : ''
                                  }`}
                                >
                                  {t(`console.skill.state.${skill.state}`)}
                                </span>
                                {skill.version && <span className="ext-badge">v{skill.version}</span>}
                              </div>
                            </div>
                            <div className="ext-card-actions">
                              {selectedSkillRow.editable && (skill.state === 'enabled' || skill.state === 'disabled') && (
                                <button
                                  type="button"
                                  className="ext-act-btn"
                                  onClick={() => handleSkillToggle(skill.name, skill.state !== 'enabled')}
                                >
                                  {skill.state === 'enabled' ? t('console.skill.disable') : t('console.skill.enable')}
                                </button>
                              )}
                              {skill.dir_path && (
                                <button
                                  type="button"
                                  className="ext-act-btn"
                                  onClick={() =>
                                    setSkillInspector({
                                      scopeLabel: skillAgent,
                                      dirPath: skill.dir_path,
                                      readOnly: !selectedSkillRow.editable,
                                    })
                                  }
                                >
                                  {selectedSkillRow.editable
                                    ? t('console.skill.inspect')
                                    : t('console.skill.viewOnly')}
                                </button>
                              )}
                            </div>
                          </div>
                          {skill.description && (
                            <div className="ext-desc-text">{skill.description}</div>
                          )}
                          <div className="ext-source-foot">
                            {t('console.source')}: {skill.dir_path}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'plugin' && (
            <div className="ext-card-list">
              <HubCommandBar
                kind="plugin"
                items={pluginHub?.plugins ?? []}
                syncing={pluginHubSyncing}
                onReload={() => {
                  loadPluginHub();
                  loadHub();
                  loadSkillHub();
                }}
                onSync={() => handlePluginHubSync(false, null)}
              />
              {!pluginHub && <span className="ext-modal-hint">{t('console.loading')}</span>}
              {pluginHub && pluginHub.plugins.length === 0 && (
                <div className="ext-empty-card">{t('console.pluginHub.empty')}</div>
              )}
              {(pluginHub?.plugins ?? []).map((p) => {
                const hasConflict = p.states.some(
                  (st) => st.state === 'conflict' || st.state === 'invalid',
                );
                const hasMissing = p.missing_mcps.length > 0 || p.missing_skills.length > 0;
                return (
                  <div
                    key={p.name}
                    className={`ext-item-card ${hasConflict ? 'has-conflict' : ''} ${!p.enabled ? 'is-disabled' : ''}`}
                  >
                    <div className="ext-card-head">
                      <div className="ext-card-title-block">
                        <div className="ext-card-title-row">
                          <span className="ext-card-name">{p.name}</span>
                          <span className={`ext-badge ${p.enabled ? 'ok' : 'warn'}`}>
                            {p.enabled ? t('console.enabled') : t('console.disabled')}
                          </span>
                          {p.version && <span className="ext-badge">v{p.version}</span>}
                          {hasMissing && (
                            <span className="ext-badge warn">{t('console.pluginHub.missingBadge')}</span>
                          )}
                          <span className="ext-badge">
                            {t('console.hub.targets')}: {p.targets.join(', ')}
                          </span>
                        </div>
                      </div>
                      <div className="ext-card-actions">
                        {p.states.some((st) => st.state === 'conflict') && (
                          <button
                            type="button"
                            className={`ext-act-btn is-armed ${armedPluginHub === `force:${p.name}` ? 'is-danger-armed' : ''}`}
                            onClick={() => handlePluginHubForce(p)}
                          >
                            {armedPluginHub === `force:${p.name}` ? t('console.hub.forceConfirm') : t('console.hub.force')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="ext-act-btn"
                          disabled={pluginHubSyncing}
                          onClick={() => handlePluginHubSync(false, null, p.name)}
                        >
                          {t('console.hub.sync')}
                        </button>
                        <button
                          type="button"
                          className="ext-act-btn"
                          onClick={() => openPluginEdit(p)}
                        >
                          {t('console.edit')}
                        </button>
                        <button
                          type="button"
                          className="ext-act-btn"
                          onClick={() => setPluginDeleteTarget(p)}
                        >
                          {t('console.delete')}
                        </button>
                      </div>
                    </div>
                    {p.description && <div className="ext-desc-text">{p.description}</div>}
                    <div className="ext-plugin-comp-row">
                      {p.mcps.map((m) => (
                        <span
                          key={`mcp:${m}`}
                          className={`ext-badge ${p.missing_mcps.includes(m) ? 'warn' : 'purple'}`}
                        >
                          MCP: {m}
                        </span>
                      ))}
                      {p.skills.map((s) => (
                        <span
                          key={`skill:${s}`}
                          className={`ext-badge ${p.missing_skills.includes(s) ? 'warn' : 'sky'}`}
                        >
                          Skill: {s}
                        </span>
                      ))}
                    </div>
                    <FanoutStatusBar states={p.states} />
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'ui-plugins' && (
            <UiPluginsPane
              plugins={uiPlugins}
              projects={projects}
              onRefresh={refreshUiPlugins}
              onOpenCreate={() => setUiPluginDraft({ mode: 'add' })}
              onEdit={(item) => setUiPluginDraft({ mode: 'edit', item })}
            />
          )}

          {tab === 'secrets' && (
            <SecretsPane
              globalVars={globalVars}
              onRefresh={refreshGlobalVars}
              onEdit={(item) => setSecretDraft({ mode: 'edit', item })}
            />
          )}
        </div>
        </div>
        )}
      </section>

      {draft && (
        <McpEntryModal
          draft={draft}
          onClose={() => setDraft(null)}
          onSaved={(file) => {
            setDraft(null);
            toast.success(t('console.msg.saved', { file }));
            loadMcp();
          }}
        />
      )}
      {hubDraft && (
        <HubEntryModal
          draft={hubDraft}
          agents={(mcp ?? []).map((row) => row.agent)}
          onClose={() => setHubDraft(null)}
          onSaved={() => {
            setHubDraft(null);
            toast.success(t('console.hub.msg.saved'));
            loadHub();
          }}
        />
      )}
      {skillHubDraft && (
        <HubSkillModal
          draft={skillHubDraft}
          agents={(skills ?? []).filter((row) => row.editable).map((row) => row.agent)}
          availableGroups={skillGroupOptions}
          onClose={() => setSkillHubDraft(null)}
          onSaved={() => {
            setSkillHubDraft(null);
            toast.success(t('console.skillHub.msg.saved'));
            loadSkillHub();
          }}
        />
      )}
      {pluginHubDraft && (
        <HubPluginModal
          draft={pluginHubDraft}
          agents={Array.from(
            new Set([
              ...(mcp ?? []).map((row) => row.agent),
              ...(skills ?? []).filter((row) => row.editable).map((row) => row.agent),
            ]),
          )}
          availableMcps={(hub?.servers ?? []).filter((s) => s.transport !== '').map((s) => s.name)}
          availableSkills={(skillHub?.skills ?? []).filter((s) => s.dir_path !== '').map((s) => s.name)}
          onClose={() => setPluginHubDraft(null)}
          onSaved={() => {
            setPluginHubDraft(null);
            toast.success(t('console.pluginHub.msg.saved'));
            Promise.all([loadPluginHub(), loadHub(), loadSkillHub()]);
          }}
        />
      )}
      {pluginDeleteTarget && (
        <PluginDeleteModal
          plugin={pluginDeleteTarget}
          busy={pluginDeleting}
          onClose={() => setPluginDeleteTarget(null)}
          onConfirm={(purge) => void handleConfirmPluginDelete(purge)}
        />
      )}
      {secretDraft && (
        <SecretEntryModal
          draft={secretDraft}
          existingVars={globalVars}
          onClose={() => setSecretDraft(null)}
          onSaved={() => {
            setSecretDraft(null);
            toast.success(t('console.secrets.msg.saved'));
            void refreshGlobalVars();
          }}
        />
      )}
      {uiPluginDraft && (
        <UiPluginEntryModal
          draft={uiPluginDraft}
          projects={projects}
          onClose={() => setUiPluginDraft(null)}
          onSaved={(saved) => {
            const wasEdit = uiPluginDraft.mode === 'edit';
            setUiPluginDraft(null);
            toast.success(
              t(
                wasEdit
                  ? 'console.uiPlugins.msg.updated'
                  : 'console.uiPlugins.msg.created',
                { name: saved.name },
              ),
            );
            void refreshUiPlugins();
          }}
        />
      )}
      {skillInspector && (
        <SkillInspectorModal
          dirPath={skillInspector.dirPath}
          scopeLabel={skillInspector.scopeLabel}
          readOnly={skillInspector.readOnly}
          theme={theme}
          onChanged={() => {
            loadSkills();
            loadSkillHub();
          }}
          onClose={() => {
            setSkillInspector(null);
            loadSkills();
            loadSkillHub();
          }}
        />
      )}
      </div>
    </div>
  );
}
