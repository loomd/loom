/**
 * MCP / Skill 控制台（spec 089-087b / 090-087c）。
 *
 * 固定左右均分分栏：左侧默认展示运行模板列表，点击模板直接启动 CLI Agent
 * 测试台终端（顶部 tab 标题栏可关闭，关闭后回到模板列表；页面保活期间
 * 会话不中断）；右侧为 MCP / Skill 可视化管理面板，MCP 子 tab 默认中转站、
 * 其后各 Agent，视图切换始终由用户手动控制（不随模板联动）。顶部条带支持
 * 窗口拖拽。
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
} from '../api';
import { formatCommandLine, mergeCliArgs, splitCommandLine } from '../utils';
import { TerminalTab } from '../components/TerminalTab';
import AgentConfigEditorModal from '../components/AgentConfigEditorModal';
import type {
  AgentMcpStatus,
  AgentSkillStatus,
  AgentSyncState,
  CliTool,
  GlobalEnvVar,
  HubOverview,
  HubServer,
  HubServerView,
  HubSkillView,
  McpEntryView,
  McpProbeResult,
  Project,
  SkillHubOverview,
  Template,
} from '../types';

interface Props {
  active: boolean;
  projects: Project[];
  theme: 'day' | 'gray';
  fontSize?: string | number;
  fontFamily?: string;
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

  const labelStyle: React.CSSProperties = { fontSize: 12, opacity: 0.75, marginBottom: 4 };
  const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '6px 8px',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--border-color, #3f3f46)',
    background: 'var(--bg-secondary, transparent)',
    color: 'inherit',
    fontFamily: 'var(--font-mono, monospace)',
    fontSize: 12,
  };
  const isLocal = kind === 'local';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 460,
          maxWidth: '92vw',
          maxHeight: '86vh',
          overflowY: 'auto',
          background: 'var(--bg-primary, #18181b)',
          color: 'var(--text-primary, inherit)',
          borderRadius: 'var(--radius-md, 10px)',
          border: '1px solid var(--border-color, #3f3f46)',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 14 }}>
          {t(draft.mode === 'add' ? 'console.modal.addTitle' : 'console.modal.editTitle', {
            agent: draft.agent,
          })}
        </div>
        {draft.managedByHub && (
          <div style={{ fontSize: 11, padding: '6px 8px', borderRadius: 'var(--radius-sm)', background: 'rgba(234,179,0,0.14)', color: '#facc15' }}>
            {t('console.hub.managedEditWarn')}
          </div>
        )}
        <div>
          <div style={labelStyle}>{t('console.modal.name')}</div>
          <input style={inputStyle} value={name} disabled={draft.mode === 'edit'} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <div style={labelStyle}>{t('console.modal.kind')}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            {(['local', 'remote'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                style={{
                  ...inputStyle,
                  width: 'auto',
                  flex: 1,
                  cursor: 'pointer',
                  background: kind === k ? 'var(--accent-color, #3b82f6)' : 'var(--bg-secondary, transparent)',
                  color: kind === k ? '#fff' : 'inherit',
                }}
              >
                {t(`console.modal.kind.${k}`)}
              </button>
            ))}
          </div>
        </div>
        {isLocal ? (
          <div>
            <div style={labelStyle}>{t('console.modal.command')}</div>
            <input style={inputStyle} value={commandText} placeholder="npx -y @some/mcp-server" onChange={(e) => setCommandText(e.target.value)} />
            <div style={{ fontSize: 11, opacity: 0.55, marginTop: 4 }}>{t('console.modal.commandHint')}</div>
          </div>
        ) : (
          <div>
            <div style={labelStyle}>{t('console.modal.url')}</div>
            <input style={inputStyle} value={url} placeholder="https://example.com/mcp" onChange={(e) => setUrl(e.target.value)} />
          </div>
        )}
        {isLocal && (
          <div>
            <div style={labelStyle}>{t('console.modal.env')}</div>
            <textarea style={{ ...inputStyle, minHeight: 72, resize: 'vertical' }} value={envText} onChange={(e) => setEnvText(e.target.value)} />
          </div>
        )}
        {!isLocal && (
          <div>
            <div style={labelStyle}>{t('console.modal.headers')}</div>
            <textarea style={{ ...inputStyle, minHeight: 60, resize: 'vertical' }} value={headersText} onChange={(e) => setHeadersText(e.target.value)} />
          </div>
        )}
        {supportsEnabled && (
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            {t('console.modal.enabledLabel')}
          </label>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="nav-item" style={{ padding: '6px 14px', cursor: 'pointer' }} onClick={onClose}>
            {t('console.modal.cancel')}
          </button>
          <button
            type="button"
            disabled={saving}
            style={{
              padding: '6px 14px',
              cursor: saving ? 'wait' : 'pointer',
              borderRadius: 'var(--radius-sm)',
              border: 'none',
              background: 'var(--accent-color, #3b82f6)',
              color: '#fff',
            }}
            onClick={submit}
          >
            {t('console.modal.save')}
          </button>
        </div>
      </div>
    </div>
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

  const labelStyle: React.CSSProperties = { fontSize: 12, opacity: 0.75, marginBottom: 4 };
  const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '6px 8px',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--border-color, #3f3f46)',
    background: 'var(--bg-secondary, transparent)',
    color: 'inherit',
    fontFamily: 'var(--font-mono, monospace)',
    fontSize: 12,
  };
  const chipStyle = (selected: boolean): React.CSSProperties => ({
    padding: '4px 12px',
    borderRadius: 999,
    cursor: 'pointer',
    border: '1px solid var(--border-color, #3f3f46)',
    background: selected ? 'var(--accent-color, #3b82f6)' : 'transparent',
    color: selected ? '#fff' : 'inherit',
    fontSize: 12,
  });
  const isLocal = kind === 'local';
  const targetOptions = ['all', ...agents.filter((a) => a !== 'all')];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 480,
          maxWidth: '92vw',
          maxHeight: '86vh',
          overflowY: 'auto',
          background: 'var(--bg-primary, #18181b)',
          color: 'var(--text-primary, inherit)',
          borderRadius: 'var(--radius-md, 10px)',
          border: '1px solid var(--border-color, #3f3f46)',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 14 }}>{t(draft.mode === 'add' ? 'console.hub.modal.addTitle' : 'console.hub.modal.editTitle')}</div>
        <div>
          <div style={labelStyle}>{t('console.modal.name')}</div>
          <input style={inputStyle} value={name} disabled={draft.mode === 'edit'} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <div style={labelStyle}>{t('console.modal.kind')}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            {(['local', 'remote'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                style={{
                  ...inputStyle,
                  width: 'auto',
                  flex: 1,
                  cursor: 'pointer',
                  background: kind === k ? 'var(--accent-color, #3b82f6)' : 'var(--bg-secondary, transparent)',
                  color: kind === k ? '#fff' : 'inherit',
                }}
              >
                {t(`console.modal.kind.${k}`)}
              </button>
            ))}
          </div>
        </div>
        {isLocal ? (
          <div>
            <div style={labelStyle}>{t('console.modal.command')}</div>
            <input style={inputStyle} value={commandText} placeholder="npx -y @some/mcp-server" onChange={(e) => setCommandText(e.target.value)} />
            <div style={{ fontSize: 11, opacity: 0.55, marginTop: 4 }}>{t('console.modal.commandHint')}</div>
          </div>
        ) : (
          <>
            <div>
              <div style={labelStyle}>{t('console.modal.url')}</div>
              <input style={inputStyle} value={url} placeholder="https://example.com/mcp" onChange={(e) => setUrl(e.target.value)} />
            </div>
            <div>
              <div style={labelStyle}>{t('console.hub.remoteType')}</div>
              <div style={{ display: 'flex', gap: 8 }}>
                {(['http', 'sse'] as const).map((k) => (
                  <button key={k} type="button" onClick={() => setRemoteType(k)} style={chipStyle(remoteType === k)}>
                    {k}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
        {isLocal && (
          <div>
            <div style={labelStyle}>{t('console.modal.env')}</div>
            <textarea style={{ ...inputStyle, minHeight: 72, resize: 'vertical' }} value={envText} onChange={(e) => setEnvText(e.target.value)} />
            <div style={{ fontSize: 11, opacity: 0.6, marginTop: 4 }}>{t('console.hub.envHint')}</div>
          </div>
        )}
        {!isLocal && (
          <div>
            <div style={labelStyle}>{t('console.modal.headers')}</div>
            <textarea style={{ ...inputStyle, minHeight: 60, resize: 'vertical' }} value={headersText} onChange={(e) => setHeadersText(e.target.value)} />
            <div style={{ fontSize: 11, opacity: 0.6, marginTop: 4 }}>{t('console.hub.envHint')}</div>
          </div>
        )}
        <div>
          <div style={labelStyle}>{t('console.hub.targets')}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {targetOptions.map((agent) => (
              <button key={agent} type="button" style={chipStyle(targets.includes(agent))} onClick={() => toggleTarget(agent)}>
                {agent === 'all' ? t('console.hub.targets.all') : agent}
              </button>
            ))}
          </div>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {t('console.hub.enabledLabel')}
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="nav-item" style={{ padding: '6px 14px', cursor: 'pointer' }} onClick={onClose}>
            {t('console.modal.cancel')}
          </button>
          <button
            type="button"
            disabled={saving}
            style={{
              padding: '6px 14px',
              cursor: saving ? 'wait' : 'pointer',
              borderRadius: 'var(--radius-sm)',
              border: 'none',
              background: 'var(--accent-color, #3b82f6)',
              color: '#fff',
            }}
            onClick={submit}
          >
            {t('console.modal.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

interface SkillHubDraft {
  mode: 'add' | 'edit';
  skill?: HubSkillView;
}

/** Skill 中转站配置弹窗（spec 095-087h）：新增时支持填写描述与初始正文；编辑目标仅更新 targets/enabled，不动已有正文。 */
function HubSkillModal({
  draft,
  agents,
  onClose,
  onSaved,
}: {
  draft: SkillHubDraft;
  agents: string[];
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
      onSaved();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  };

  const labelStyle: React.CSSProperties = { fontSize: 12, opacity: 0.75, marginBottom: 4 };
  const inputStyle: React.CSSProperties = {
    width: '100%',
    boxSizing: 'border-box',
    padding: '6px 8px',
    borderRadius: 'var(--radius-sm)',
    border: '1px solid var(--border-color, #3f3f46)',
    background: 'var(--bg-secondary, transparent)',
    color: 'inherit',
    fontFamily: 'var(--font-mono, monospace)',
    fontSize: 12,
  };
  const chipStyle = (selected: boolean): React.CSSProperties => ({
    padding: '4px 12px',
    borderRadius: 999,
    cursor: 'pointer',
    border: '1px solid var(--border-color, #3f3f46)',
    background: selected ? 'var(--accent-color, #3b82f6)' : 'transparent',
    color: selected ? '#fff' : 'inherit',
    fontSize: 12,
  });
  const targetOptions = ['all', ...agents.filter((a) => a !== 'all')];

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.5)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1000,
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        style={{
          width: 480,
          maxWidth: '92vw',
          maxHeight: '86vh',
          overflowY: 'auto',
          background: 'var(--bg-primary, #18181b)',
          color: 'var(--text-primary, inherit)',
          borderRadius: 'var(--radius-md, 10px)',
          border: '1px solid var(--border-color, #3f3f46)',
          padding: 16,
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ fontWeight: 600, fontSize: 14 }}>
          {t(draft.mode === 'add' ? 'console.skillHub.modal.addTitle' : 'console.skillHub.modal.editTitle')}
        </div>
        <div>
          <div style={labelStyle}>{t('console.modal.name')}</div>
          <input style={inputStyle} value={name} disabled={draft.mode === 'edit'} placeholder="my-custom-skill" onChange={(e) => setName(e.target.value)} />
        </div>
        {draft.mode === 'add' && (
          <>
            <div>
              <div style={labelStyle}>{t('console.skillHub.description')}</div>
              <input style={inputStyle} value={description} onChange={(e) => setDescription(e.target.value)} />
            </div>
            <div>
              <div style={labelStyle}>{t('console.skillHub.body')}</div>
              <textarea style={{ ...inputStyle, minHeight: 96, resize: 'vertical' }} value={body} onChange={(e) => setBody(e.target.value)} />
            </div>
          </>
        )}
        <div>
          <div style={labelStyle}>{t('console.hub.targets')}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {targetOptions.map((agent) => (
              <button key={agent} type="button" style={chipStyle(targets.includes(agent))} onClick={() => toggleTarget(agent)}>
                {agent === 'all' ? t('console.hub.targets.all') : agent}
              </button>
            ))}
          </div>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          {t('console.hub.enabledLabel')}
        </label>
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="nav-item" style={{ padding: '6px 14px', cursor: 'pointer' }} onClick={onClose}>
            {t('console.modal.cancel')}
          </button>
          <button
            type="button"
            disabled={saving}
            style={{
              padding: '6px 14px',
              cursor: saving ? 'wait' : 'pointer',
              borderRadius: 'var(--radius-sm)',
              border: 'none',
              background: 'var(--accent-color, #3b82f6)',
              color: '#fff',
            }}
            onClick={submit}
          >
            {t('console.modal.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function McpSkillConsolePage({ active, theme, fontSize, fontFamily }: Props) {
  const { t } = useI18n();
  const toast = useToast();

  const [tools, setTools] = useState<CliTool[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [globalVars, setGlobalVars] = useState<GlobalEnvVar[]>([]);
  const [loomHome, setLoomHome] = useState<string>('');
  const [session, setSession] = useState<ConsoleSession | null>(null);
  const [mcp, setMcp] = useState<AgentMcpStatus[] | null>(null);
  const [skills, setSkills] = useState<AgentSkillStatus[] | null>(null);
  const [tab, setTab] = useState<'mcp' | 'skill'>('mcp');
  const [mcpAgent, setMcpAgent] = useState<string>('hub');
  const [skillAgent, setSkillAgent] = useState<string>('hub');
  const [draft, setDraft] = useState<EntryDraft | null>(null);
  const [skillEditor, setSkillEditor] = useState<{ agentName: string; filePath: string } | null>(null);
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
  // Skill 中转站（spec 095-087h）
  const [skillHub, setSkillHub] = useState<SkillHubOverview | null>(null);
  const [skillHubDraft, setSkillHubDraft] = useState<SkillHubDraft | null>(null);
  const [skillHubSyncing, setSkillHubSyncing] = useState(false);
  const [skillHubCollecting, setSkillHubCollecting] = useState(false);
  const [armedSkillHub, setArmedSkillHub] = useState<string | null>(null);
  const activeRef = useRef(active);
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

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
    return () => {
      cancelled = true;
    };
  }, [active, toast, t]);

  // 订阅后端 ~/.loom 文件变更事件：左栏终端跑完 loom mcp-hub / skill-hub 后右侧无感自动刷新。
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen('hub-changed', () => {
      if (!activeRef.current) return;
      mcpOverview().then(setMcp).catch(() => {});
      hubOverview().then(setHub).catch(() => {});
      skillsOverview().then(setSkills).catch(() => {});
      skillHubOverview().then(setSkillHub).catch(() => {});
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

  const chipStyle = (selected: boolean): React.CSSProperties => ({
    padding: '4px 12px',
    borderRadius: 999,
    cursor: 'pointer',
    border: '1px solid var(--border-color, #3f3f46)',
    background: selected ? 'var(--accent-color, #3b82f6)' : 'transparent',
    color: selected ? '#fff' : 'inherit',
    fontSize: 12,
  });

  // 二段确认按钮文案切换时保持占位宽度，防止行内重排把按钮从指针下挪走。
  const armedChipStyle: React.CSSProperties = { minWidth: 88, textAlign: 'center', whiteSpace: 'nowrap' };

  // 确认态 3 秒自动解除；解除只靠超时或再次点击，不再用 onMouseLeave（误触来源）。
  useEffect(() => {
    if (!armedHub && !armedSkillHub && !armedDelete) return;
    const timer = setTimeout(() => {
      setArmedHub(null);
      setArmedSkillHub(null);
      setArmedDelete(null);
    }, 3000);
    return () => clearTimeout(timer);
  }, [armedHub, armedSkillHub, armedDelete]);

  const cardStyle: React.CSSProperties = {
    border: '1px solid var(--border-color, #3f3f46)',
    borderRadius: 'var(--radius-md, 10px)',
    padding: '10px 12px',
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  };

  const badgeStyle = (tone: 'ok' | 'warn' | 'muted'): React.CSSProperties => ({
    fontSize: 11,
    padding: '1px 8px',
    borderRadius: 999,
    background:
      tone === 'ok' ? 'rgba(34,197,94,0.15)' : tone === 'warn' ? 'rgba(234,179,0,0.15)' : 'rgba(113,113,122,0.18)',
    color: tone === 'ok' ? '#4ade80' : tone === 'warn' ? '#facc15' : '#a1a1aa',
  });

  const renderNote = (row: AgentMcpStatus) => {
    if (!row.note_code) return null;
    const detail = row.note_detail ?? '';
    const message = t(row.note_code, { detail });
    if (row.note_code === 'mcp.agent_unsupported') return <div style={{ fontSize: 12, opacity: 0.8 }}>{message}</div>;
    return <div style={{ ...cardStyle, borderStyle: 'dashed' }}><span style={badgeStyle('warn')}>{t('console.note')}</span><span style={{ fontSize: 12 }}>{message}</span></div>;
  };

  const renderSyncBadge = (st: AgentSyncState) => {
    const danger = st.state === 'conflict' || st.state === 'env_missing' || st.state === 'invalid';
    const tone: 'ok' | 'warn' | 'muted' = st.state === 'synced' ? 'ok' : st.state === 'clean' ? 'muted' : 'warn';
    return (
      <span
        key={st.agent}
        title={st.detail || undefined}
        style={{ ...badgeStyle(tone), ...(danger ? { background: 'rgba(248,113,113,0.15)', color: '#f87171' } : null) }}
      >
        {st.agent}:{t(`console.hub.state.${st.state}`)}
      </span>
    );
  };

  return (
    <div style={{ display: 'flex', height: '100%', minHeight: 0, overflow: 'hidden', gap: 2, padding: 0 }}>
      {/* 左：运行模板列表 / Agent 测试台终端（50%）。列表态保留外 padding，终端态贴边 */}
      <section style={{ flex: '1 1 50%', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, padding: session ? 0 : 14 }}>
        {session ? (
          <>
            <div data-tauri-drag-region style={{ display: 'flex', alignItems: 'center', gap: 6, minHeight: 32, paddingTop: 4, paddingLeft: 10 }}>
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
            </div>
            <div style={{ flex: 1, minHeight: 0, borderRadius: 4, overflow: 'hidden', background: '#1E1F22' }}>
              <TerminalTab
                key={session.id}
                sessionId={session.id}
                cwd={session.cwd}
                command={session.command}
                args={session.args}
                env={session.env}
                isVisible={active}
                isFocused={active}
                theme={theme}
                fontSize={fontSize}
                fontFamily={fontFamily}
              />
            </div>
          </>
        ) : (
          <>
            <div data-tauri-drag-region style={{ display: 'flex', flexDirection: 'column', gap: 2, justifyContent: 'center', minHeight: 32 }}>
              <span data-tauri-drag-region style={{ fontSize: 13, fontWeight: 600 }}>{t('console.template.listTitle')}</span>
              <span data-tauri-drag-region style={{ fontSize: 11, opacity: 0.6 }}>{t('console.template.listSubTitle')}</span>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {agentTemplates.length === 0 ? (
                <div style={{ ...cardStyle, border: 'none', borderRadius: 4, opacity: 0.75, fontSize: 12 }}>{t('console.template.empty')}</div>
              ) : (
                agentTemplates.map((tpl) => {
                  const tool = tools.find((item) => item.id === tpl.cli_id);
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => launch(tpl)}
                      style={{
                        ...cardStyle,
                        border: 'none',
                        borderRadius: 4,
                        cursor: 'pointer',
                        color: 'inherit',
                        fontFamily: 'inherit',
                        textAlign: 'left',
                        background: 'var(--bg-secondary, rgba(127,127,127,0.06))',
                      }}
                    >
                      <span style={{ fontWeight: 600, fontSize: 13 }}>{tpl.name}</span>
                      {tool && <span style={{ fontSize: 11, opacity: 0.6 }}>{tool.name}</span>}
                    </button>
                  );
                })
              )}
            </div>
          </>
        )}
      </section>

      {/* 右：MCP / Skill 管理面板（50%） */}
      <section style={{ flex: '1 1 50%', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, overflowY: 'auto', paddingTop: 14, paddingRight: 14 }}>
        <div data-tauri-drag-region style={{ display: 'flex', gap: 6, alignItems: 'center', minHeight: 32 }}>
          <button type="button" style={chipStyle(tab === 'mcp')} onClick={() => setTab('mcp')}>{t('console.tab.mcp')}</button>
          <button type="button" style={chipStyle(tab === 'skill')} onClick={() => setTab('skill')}>{t('console.tab.skill')}</button>
        </div>

        {tab === 'mcp' && (
          <>
            {/* MCP 子 tab：默认「中转站」，其后依次是各 Agent；切 tab 切换下方显示。 */}
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" style={chipStyle(mcpAgent === 'hub')} onClick={() => setMcpAgent('hub')}>
                {t('console.tab.hub')}
              </button>
              {(mcp ?? []).map((row) => (
                <button key={row.agent} type="button" style={chipStyle(mcpAgent === row.agent)} onClick={() => setMcpAgent(row.agent)}>
                  {row.agent}
                  {row.capability === 'writable' && row.entries.length > 0 ? ` · ${row.entries.length}` : ''}
                </button>
              ))}
              {!mcp && <span style={{ fontSize: 12, opacity: 0.6 }}>{t('console.loading')}</span>}
            </div>
            {mcpAgent === 'hub' && hub && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    style={{ ...chipStyle(false), opacity: hubSyncing || hubCollecting ? 0.5 : 1 }}
                    disabled={hubSyncing || hubCollecting}
                    title={t('console.hub.refreshTitle')}
                    onClick={() => { loadHub(); loadMcp(); }}
                  >
                    {t('console.reload')}
                  </button>
                  <button type="button" style={{ ...chipStyle(false), opacity: hubCollecting ? 0.5 : 1 }} disabled={hubCollecting} title={t('console.hub.collectTitle')} onClick={handleHubCollect}>
                    {hubCollecting ? t('console.hub.collecting') : t('console.hub.collect')}
                  </button>
                  <button type="button" style={{ ...chipStyle(false), opacity: hubSyncing ? 0.5 : 1 }} disabled={hubSyncing} onClick={() => handleHubSync(false, null)}>
                    {hubSyncing ? t('console.hub.syncing') : t('console.hub.sync')}
                  </button>
                  <button type="button" style={chipStyle(true)} onClick={() => setHubDraft({ mode: 'add' })}>
                    {t('console.addEntry')}
                  </button>
                </div>
                {hub.servers.length === 0 && (
                  <div style={{ ...cardStyle, opacity: 0.75, fontSize: 12 }}>{t('console.hub.empty')}</div>
                )}
                {hub.servers.map((s) => {
                  const hasConflict = s.states.some((st) => st.state === 'conflict');
                  const isOrphan = s.transport === '';
                  const probeKey = `hub:${s.name}`;
                  const probeResult = probeResults[probeKey];
                  const isProbing = probing === probeKey;
                  return (
                    <div key={s.name} style={cardStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{s.name}</span>
                        {isOrphan ? (
                          <span style={badgeStyle('warn')}>{t('console.hub.deletedBadge')}</span>
                        ) : (
                          <>
                            <span style={badgeStyle('muted')}>{s.transport}</span>
                            <span style={badgeStyle(s.enabled ? 'ok' : 'warn')}>
                              {s.enabled ? t('console.enabled') : t('console.disabled')}
                            </span>
                          </>
                        )}
                        <span style={badgeStyle('muted')}>
                          {t('console.hub.targets')}: {s.targets.join(', ')}
                        </span>
                        {s.env_keys.length > 0 && (
                          <span style={badgeStyle('muted')} title={s.env_keys.join(', ')}>env · {s.env_keys.length}</span>
                        )}
                        {s.header_keys.length > 0 && (
                          <span style={badgeStyle('muted')} title={s.header_keys.join(', ')}>headers · {s.header_keys.length}</span>
                        )}
                        {probeResult && (
                          <span
                            style={badgeStyle(probeResult.state === 'alive' ? 'ok' : 'warn')}
                            title={`${probeResult.detail || probeResult.code || '-'} · ${probeResult.latency_ms}ms`}
                          >
                            {t(`console.probe.${probeResult.state}`)}
                          </span>
                        )}
                        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                          {hasConflict && (
                            <button
                              type="button"
                              style={{ ...chipStyle(false), ...armedChipStyle, ...(armedHub === `force:${s.name}` ? { color: '#f87171', borderColor: '#f87171' } : null) }}
                              onClick={() => handleHubForce(s)}
                            >
                              {armedHub === `force:${s.name}` ? t('console.hub.forceConfirm') : t('console.hub.force')}
                            </button>
                          )}
                          {!isOrphan && (
                            <button
                              type="button"
                              style={{ ...chipStyle(false), opacity: probing && !isProbing ? 0.5 : 1 }}
                              disabled={Boolean(probing)}
                              onClick={() => handleHubProbe(s)}
                            >
                              {isProbing ? t('console.probe.testing') : t('console.probe')}
                            </button>
                          )}
                          {!isOrphan && (
                            <button type="button" style={chipStyle(false)} onClick={() => openHubEdit(s)}>
                              {t('console.edit')}
                            </button>
                          )}
                          <button
                            type="button"
                            style={{ ...chipStyle(false), ...armedChipStyle, ...(armedHub === `del:${s.name}` ? { color: '#f87171', borderColor: '#f87171' } : null) }}
                            onClick={() => handleHubDelete(s)}
                          >
                            {armedHub === `del:${s.name}` ? t('console.delete.confirm') : t('console.delete')}
                          </button>
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {s.states.map(renderSyncBadge)}
                        {s.states.length === 0 && <span style={{ fontSize: 11, opacity: 0.6 }}>{t('console.hub.noTargets')}</span>}
                      </div>
                      <div style={{ fontSize: 12, fontFamily: 'var(--font-mono, monospace)', opacity: 0.8, wordBreak: 'break-all' }}>
                        {isOrphan ? '—' : s.transport === 'stdio' ? formatCommandLine([s.command ?? '', ...s.args].filter(Boolean)) : s.url ?? ''}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {selectedMcpRow && (
              <>
                {renderNote(selectedMcpRow)}
                {selectedMcpRow.capability === 'writable' && selectedMcpRow.sources.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {selectedMcpRow.sources.map((src) => (
                      <div key={src.path} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11, opacity: 0.8, minWidth: 0 }}>
                        <span style={badgeStyle(src.active ? 'ok' : 'muted')}>{t(`console.role.${src.role}`)}</span>
                        <span title={src.path} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontFamily: 'var(--font-mono, monospace)' }}>{src.path}</span>
                        <span style={{ flexShrink: 0 }}>{t(`console.state.${src.read_state}`)}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {selectedMcpRow.capability === 'writable' && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button
                        type="button"
                        style={{ ...chipStyle(false), opacity: hubSyncing ? 0.5 : 1 }}
                        disabled={hubSyncing}
                        onClick={() => handleHubSync(false, mcpAgent)}
                        title={t('console.hub.syncAgentTitle', { agent: mcpAgent })}
                      >
                        {hubSyncing ? t('console.hub.syncing') : t('console.hub.syncFromHub')}
                      </button>
                      <button type="button" style={chipStyle(true)} onClick={() => setDraft({ mode: 'add', agent: mcpAgent })}>
                        {t('console.addEntry')}
                      </button>
                    </div>
                  )}
                  {selectedMcpRow.entries.length === 0 && selectedMcpRow.capability === 'writable' && (
                    <div style={{ ...cardStyle, opacity: 0.75, fontSize: 12 }}>{t('console.empty.mcp')}</div>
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
                    <div key={`${entry.source_path}:${entry.name}`} style={cardStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{entry.name}</span>
                        <span style={badgeStyle(entry.transport === 'unknown' ? 'warn' : 'muted')}>{t(`console.transport.${entry.transport}`)}</span>
                        {managedByHub && (
                          <span style={badgeStyle('ok')}>{t('console.hub.managedBadge')}</span>
                        )}
                        {entry.enabled !== null && (
                          <span style={badgeStyle(entry.enabled ? 'ok' : 'warn')}>
                            {entry.enabled ? t('console.enabled') : t('console.disabled')}
                          </span>
                        )}
                        {probeResult && (
                          <span
                            style={badgeStyle(probeResult.state === 'alive' ? 'ok' : 'warn')}
                            title={`${probeResult.detail || probeResult.code || '-'} · ${probeResult.latency_ms}ms`}
                          >
                            {t(`console.probe.${probeResult.state}`)}
                          </span>
                        )}
                        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                          {selectedMcpRow.toggle_supported && entry.enabled !== null && (
                            <button
                              type="button"
                              style={chipStyle(false)}
                              onClick={() => handleToggle(entry, !entry.enabled)}
                            >
                              {entry.enabled ? t('console.skill.disable') : t('console.skill.enable')}
                            </button>
                          )}
                          <button
                            type="button"
                            style={{ ...chipStyle(false), opacity: probing && !isProbing ? 0.5 : 1 }}
                            disabled={Boolean(probing)}
                            onClick={() => handleProbe(entry)}
                          >
                            {isProbing ? t('console.probe.testing') : t('console.probe')}
                          </button>
                          <button
                            type="button"
                            style={chipStyle(false)}
                            onClick={() => setDraft({ mode: 'edit', agent: mcpAgent, entry, managedByHub })}
                          >
                            {t('console.edit')}
                          </button>
                          <button
                            type="button"
                            style={{ ...chipStyle(false), ...armedChipStyle, color: armedDelete === entry.name ? '#f87171' : 'inherit', borderColor: armedDelete === entry.name ? '#f87171' : undefined }}
                            onClick={() => handleDelete(entry)}
                          >
                            {armedDelete === entry.name ? t('console.delete.confirm') : t('console.delete')}
                          </button>
                        </span>
                      </div>
                      <div style={{ fontSize: 12, fontFamily: 'var(--font-mono, monospace)', opacity: 0.8, wordBreak: 'break-all' }}>
                        {entry.target || t('console.transport.unknown')}
                      </div>
                      <div style={{ fontSize: 11, opacity: 0.55, wordBreak: 'break-all' }}>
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
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" style={chipStyle(skillAgent === 'hub')} onClick={() => setSkillAgent('hub')}>
                {t('console.tab.hub')}
              </button>
              {(skills ?? []).map((row) => (
                <button key={row.agent} type="button" style={chipStyle(skillAgent === row.agent)} onClick={() => setSkillAgent(row.agent)}>
                  {row.agent}
                  {row.skills.length > 0 ? ` · ${row.skills.length}` : ''}
                </button>
              ))}
              {!skills && <span style={{ fontSize: 12, opacity: 0.6 }}>{t('console.loading')}</span>}
            </div>
            {skillAgent === 'hub' && skillHub && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <button
                    type="button"
                    style={{ ...chipStyle(false), opacity: skillHubSyncing || skillHubCollecting ? 0.5 : 1 }}
                    disabled={skillHubSyncing || skillHubCollecting}
                    onClick={() => { loadSkillHub(); loadSkills(); }}
                  >
                    {t('console.reload')}
                  </button>
                  <button
                    type="button"
                    style={{ ...chipStyle(false), opacity: skillHubCollecting ? 0.5 : 1 }}
                    disabled={skillHubCollecting}
                    title={t('console.skillHub.collectTitle')}
                    onClick={handleSkillHubCollect}
                  >
                    {skillHubCollecting ? t('console.hub.collecting') : t('console.hub.collect')}
                  </button>
                  <button
                    type="button"
                    style={{ ...chipStyle(false), opacity: skillHubSyncing ? 0.5 : 1 }}
                    disabled={skillHubSyncing}
                    onClick={() => handleSkillHubSync(false, null)}
                  >
                    {skillHubSyncing ? t('console.hub.syncing') : t('console.hub.sync')}
                  </button>
                  <button type="button" style={chipStyle(true)} onClick={() => setSkillHubDraft({ mode: 'add' })}>
                    {t('console.skillHub.addSkill')}
                  </button>
                </div>
                {skillHub.skills.length === 0 && (
                  <div style={{ ...cardStyle, opacity: 0.75, fontSize: 12 }}>{t('console.skillHub.empty')}</div>
                )}
                {skillHub.skills.map((s) => {
                  const hasConflict = s.states.some((st) => st.state === 'conflict');
                  const isOrphan = s.dir_path === '';
                  return (
                    <div key={s.name} style={cardStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{s.name}</span>
                        {isOrphan ? (
                          <span style={badgeStyle('warn')}>{t('console.hub.deletedBadge')}</span>
                        ) : (
                          <>
                            <span style={badgeStyle(s.enabled ? 'ok' : 'warn')}>
                              {s.enabled ? t('console.enabled') : t('console.disabled')}
                            </span>
                            {s.version && <span style={{ fontSize: 11, opacity: 0.6 }}>v{s.version}</span>}
                            {s.file_count > 1 && (
                              <span style={badgeStyle('muted')}>{t('console.skillHub.files', { count: String(s.file_count) })}</span>
                            )}
                          </>
                        )}
                        <span style={badgeStyle('muted')}>
                          {t('console.hub.targets')}: {s.targets.join(', ')}
                        </span>
                        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                          {hasConflict && (
                            <button
                              type="button"
                              style={{ ...chipStyle(false), ...armedChipStyle, ...(armedSkillHub === `force:${s.name}` ? { color: '#f87171', borderColor: '#f87171' } : null) }}
                              onClick={() => handleSkillHubForce(s)}
                            >
                              {armedSkillHub === `force:${s.name}` ? t('console.hub.forceConfirm') : t('console.hub.force')}
                            </button>
                          )}
                          {!isOrphan && (
                            <button type="button" style={chipStyle(false)} onClick={() => setSkillHubDraft({ mode: 'edit', skill: s })}>
                              {t('console.skillHub.configure')}
                            </button>
                          )}
                          {s.skill_md_path && (
                            <button
                              type="button"
                              style={chipStyle(false)}
                              onClick={() => setSkillEditor({ agentName: 'hub', filePath: s.skill_md_path! })}
                            >
                              {t('console.skill.edit')}
                            </button>
                          )}
                          <button
                            type="button"
                            style={{ ...chipStyle(false), ...armedChipStyle, ...(armedSkillHub === `del:${s.name}` ? { color: '#f87171', borderColor: '#f87171' } : null) }}
                            onClick={() => handleSkillHubDelete(s)}
                          >
                            {armedSkillHub === `del:${s.name}` ? t('console.delete.confirm') : t('console.delete')}
                          </button>
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {s.states.map(renderSyncBadge)}
                        {s.states.length === 0 && <span style={{ fontSize: 11, opacity: 0.6 }}>{t('console.hub.noTargets')}</span>}
                      </div>
                      {s.description && <div style={{ fontSize: 12, opacity: 0.8 }}>{s.description}</div>}
                      {s.dir_path && (
                        <div style={{ fontSize: 11, opacity: 0.55, wordBreak: 'break-all' }}>
                          {t('console.source')}: {s.dir_path}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {selectedSkillRow && (
              <>
                {!selectedSkillRow.editable && (
                  <div style={{ fontSize: 12, opacity: 0.75 }}>{t('console.skill.readonly')}</div>
                )}
                {!selectedSkillRow.root_exists && (
                  <div style={{ fontSize: 12, opacity: 0.75 }}>{t('console.skill.rootMissing', { path: selectedSkillRow.root_path })}</div>
                )}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {selectedSkillRow.editable && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button
                        type="button"
                        style={chipStyle(false)}
                        onClick={() => { loadSkills(); loadSkillHub(); }}
                      >
                        {t('console.reload')}
                      </button>
                      <button
                        type="button"
                        style={{ ...chipStyle(false), opacity: skillHubSyncing ? 0.5 : 1 }}
                        disabled={skillHubSyncing}
                        onClick={() => handleSkillHubSync(false, skillAgent)}
                        title={t('console.hub.syncAgentTitle', { agent: skillAgent })}
                      >
                        {skillHubSyncing ? t('console.hub.syncing') : t('console.hub.syncFromHub')}
                      </button>
                    </div>
                  )}
                  {selectedSkillRow.skills.length === 0 && (
                    <div style={{ ...cardStyle, opacity: 0.75, fontSize: 12 }}>{t('console.skill.emptyRoot')}</div>
                  )}
                  {selectedSkillRow.skills.map((skill) => {
                    const managedByHub = Boolean(
                      skillHub?.skills.some(
                        (h) => h.name === skill.name && h.states.some((st) => st.agent === skillAgent && st.state !== 'clean'),
                      ),
                    );
                    return (
                    <div key={skill.dir_path} style={cardStyle}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: 13 }}>{skill.name}</span>
                        {managedByHub && <span style={badgeStyle('ok')}>{t('console.hub.managedBadge')}</span>}
                        <span
                          style={badgeStyle(skill.state === 'enabled' ? 'ok' : skill.state === 'disabled' ? 'warn' : 'muted')}
                        >
                          {t(`console.skill.state.${skill.state}`)}
                        </span>
                        {skill.version && <span style={{ fontSize: 11, opacity: 0.6 }}>v{skill.version}</span>}
                        <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                          {selectedSkillRow.editable && (skill.state === 'enabled' || skill.state === 'disabled') && (
                            <button
                              type="button"
                              style={chipStyle(false)}
                              onClick={() => handleSkillToggle(skill.name, skill.state !== 'enabled')}
                            >
                              {skill.state === 'enabled' ? t('console.skill.disable') : t('console.skill.enable')}
                            </button>
                          )}
                          {skill.skill_md_path && (
                            <button
                              type="button"
                              style={chipStyle(false)}
                              onClick={() => setSkillEditor({ agentName: skillAgent, filePath: skill.skill_md_path! })}
                            >
                              {t('console.skill.edit')}
                            </button>
                          )}
                        </span>
                      </div>
                      {skill.description && (
                        <div style={{ fontSize: 12, opacity: 0.8 }}>{skill.description}</div>
                      )}
                      <div style={{ fontSize: 11, opacity: 0.55, wordBreak: 'break-all' }}>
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
          onClose={() => setSkillHubDraft(null)}
          onSaved={() => {
            setSkillHubDraft(null);
            toast.success(t('console.skillHub.msg.saved'));
            loadSkillHub();
          }}
        />
      )}
      {skillEditor && (
        <AgentConfigEditorModal
          agentName={skillEditor.agentName}
          filePath={skillEditor.filePath}
          theme={theme}
          onClose={() => {
            setSkillEditor(null);
            loadSkills();
            loadSkillHub();
          }}
        />
      )}
    </div>
  );
}
