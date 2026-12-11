/**
 * MCP / Skill 控制台（spec 089-087b / 090-087c）。
 *
 * 固定左右分栏：左侧为可选模板的 CLI Agent 测试台终端（复用 TerminalTab，
 * 页面保活期间会话不中断）；右侧为 MCP / Skill 可视化管理面板，Agent 选择
 * 默认跟随终端模板推断结果，允许手动覆盖。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import {
  getCliTools,
  getTemplates,
  getGlobalEnvVars,
  mcpOverview,
  mcpUpsertEntry,
  mcpDeleteEntry,
  mcpSetEnabled,
  skillsOverview,
  skillSetEnabled,
} from '../api';
import { detectAgentTypeFromText, mergeCliArgs } from '../utils';
import { TerminalTab } from '../components/TerminalTab';
import AgentConfigEditorModal from '../components/AgentConfigEditorModal';
import type {
  AgentMcpStatus,
  AgentSkillStatus,
  CliTool,
  GlobalEnvVar,
  McpEntryView,
  Project,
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
}

const isAbsolute = (p: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);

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
  if (Array.isArray(cmd)) return cmd.filter((c) => typeof c === 'string').join(' ');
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
  const [name, setName] = useState(draft.entry?.name ?? '');
  const [kind, setKind] = useState<'local' | 'remote'>(
    draft.entry ? (draft.entry.transport === 'http' ? 'remote' : 'local') : 'local',
  );
  const [commandText, setCommandText] = useState(commandToText(draft.entry?.raw));
  const [url, setUrl] = useState(rawString(draft.entry?.raw, 'url'));
  const [envText, setEnvText] = useState(rawRecordToLines(draft.entry?.raw, 'environment'));
  const [headersText, setHeadersText] = useState(rawRecordToLines(draft.entry?.raw, 'headers'));
  const [enabled, setEnabled] = useState(draft.entry?.enabled ?? true);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error(t('mcp.name_empty'));
      return;
    }
    const command = commandText.trim() ? commandText.trim().split(/\s+/) : [];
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
      delete entry.url;
      delete entry.headers;
      if (isOpencode) {
        entry.type = 'local';
        const envMap = linesToRecord(envText);
        if (envMap) entry.environment = envMap;
        else delete entry.environment;
      } else {
        delete entry.environment;
      }
    } else {
      entry.url = url.trim();
      delete entry.command;
      delete entry.environment;
      const headerMap = linesToRecord(headersText);
      if (headerMap) entry.headers = headerMap;
      else delete entry.headers;
      if (isOpencode) entry.type = 'remote';
    }
    if (isOpencode) entry.enabled = enabled;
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
          </div>
        ) : (
          <div>
            <div style={labelStyle}>{t('console.modal.url')}</div>
            <input style={inputStyle} value={url} placeholder="https://example.com/mcp" onChange={(e) => setUrl(e.target.value)} />
          </div>
        )}
        {isLocal && isOpencode && (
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
        {isOpencode && (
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

export default function McpSkillConsolePage({ active, projects, theme, fontSize, fontFamily }: Props) {
  const { t } = useI18n();
  const toast = useToast();

  const [tools, setTools] = useState<CliTool[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [globalVars, setGlobalVars] = useState<GlobalEnvVar[]>([]);
  const [tplId, setTplId] = useState<string>('');
  const [session, setSession] = useState<ConsoleSession | null>(null);
  const [mcp, setMcp] = useState<AgentMcpStatus[] | null>(null);
  const [skills, setSkills] = useState<AgentSkillStatus[] | null>(null);
  const [tab, setTab] = useState<'mcp' | 'skill'>('mcp');
  const [mcpAgent, setMcpAgent] = useState<string>('opencode');
  const [skillAgent, setSkillAgent] = useState<string>('zcode');
  const [draft, setDraft] = useState<EntryDraft | null>(null);
  const [skillEditor, setSkillEditor] = useState<{ agentName: string; filePath: string } | null>(null);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);

  const agentTools = useMemo(() => new Set(tools.filter((tool) => tool.is_agent).map((tool) => tool.id)), [tools]);
  const agentTemplates = useMemo(
    () => (agentTools.size > 0 ? templates.filter((tpl) => agentTools.has(tpl.cli_id)) : templates),
    [templates, agentTools],
  );

  const loadMcp = useCallback(async () => {
    try {
      setMcp(await mcpOverview());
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 页面激活时刷新总览，保证外部编辑也能看到最新状态。
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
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
    return () => {
      cancelled = true;
    };
  }, [active, toast, t]);

  const followAgent = (agent: string | undefined) => {
    if (!agent) return;
    if (mcp && mcp.some((row) => row.agent === agent)) setMcpAgent(agent);
    if (skills && skills.some((row) => row.agent === agent)) setSkillAgent(agent);
  };

  const launch = async () => {
    const tpl = templates.find((item) => item.id === tplId);
    if (!tpl) return;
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
    const pwd = tpl.pwd || '';
    const cwd = pwd && (isAbsolute(pwd) || pwd.includes(':')) ? pwd : (projects[0]?.root_path ?? '');
    // TerminalTab 卸载时自动 pty_close；替换 session 状态即可安全切换。
    setSession({
      id: crypto.randomUUID(),
      title: tpl.name,
      cwd,
      command: tool.path,
      args: mergeCliArgs(tool.custom_args || [], tpl.args || []),
      env,
    });
    followAgent(detectAgentTypeFromText(`${tpl.name} ${tool.name} ${tool.path} ${(tpl.args || []).join(' ')}`));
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

  const handleSkillToggle = async (name: string, enabled: boolean) => {
    try {
      await skillSetEnabled(skillAgent, name, enabled);
      await loadSkills();
    } catch (e) {
      toast.error(String(e));
    }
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 16px 0' }}>
        <div style={{ fontWeight: 600, fontSize: 15 }}>{t('console.title')}</div>
        <button type="button" style={chipStyle(false)} onClick={() => { loadMcp(); loadSkills(); }}>
          {t('console.reload')}
        </button>
      </div>
      <div style={{ display: 'flex', flex: 1, minHeight: 0, gap: 14, padding: 14 }}>
        {/* 左：Agent 测试台终端（固定 40%） */}
        <section style={{ flex: '0 0 40%', display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <select
              value={tplId}
              onChange={(e) => setTplId(e.target.value)}
              style={{ flex: 1, minWidth: 0, padding: '6px 8px', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border-color, #3f3f46)', background: 'var(--bg-secondary, #27272a)', color: 'inherit' }}
            >
              <option value="">{t('console.template.placeholder')}</option>
              {agentTemplates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>{tpl.name}</option>
              ))}
            </select>
            <button
              type="button"
              disabled={!tplId || !!session}
              style={{ ...chipStyle(!!tplId && !session), opacity: !tplId || session ? 0.5 : 1 }}
              onClick={launch}
            >
              {t('console.launch')}
            </button>
            {session && (
              <button type="button" style={chipStyle(false)} onClick={() => setSession(null)}>
                {t('console.stop')}
              </button>
            )}
          </div>
          <div style={{ flex: 1, minHeight: 0, borderRadius: 'var(--radius-md, 10px)', overflow: 'hidden', border: '1px solid var(--border-color, #3f3f46)', background: '#1E1F22' }}>
            {session ? (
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
            ) : (
              <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, textAlign: 'center', fontSize: 12, opacity: 0.65 }}>
                {t('console.terminal.empty')}
              </div>
            )}
          </div>
        </section>

        {/* 右：MCP / Skill 管理面板（固定 60%） */}
        <section style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, overflowY: 'auto' }}>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" style={chipStyle(tab === 'mcp')} onClick={() => setTab('mcp')}>{t('console.tab.mcp')}</button>
            <button type="button" style={chipStyle(tab === 'skill')} onClick={() => setTab('skill')}>{t('console.tab.skill')}</button>
          </div>

          {tab === 'mcp' && (
            <>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(mcp ?? []).map((row) => (
                  <button key={row.agent} type="button" style={chipStyle(mcpAgent === row.agent)} onClick={() => setMcpAgent(row.agent)}>
                    {row.agent}
                    {row.capability === 'writable' && row.entries.length > 0 ? ` · ${row.entries.length}` : ''}
                  </button>
                ))}
                {!mcp && <span style={{ fontSize: 12, opacity: 0.6 }}>{t('console.loading')}</span>}
              </div>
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
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button type="button" style={chipStyle(true)} onClick={() => setDraft({ mode: 'add', agent: mcpAgent })}>
                          {t('console.addEntry')}
                        </button>
                      </div>
                    )}
                    {selectedMcpRow.entries.length === 0 && selectedMcpRow.capability === 'writable' && (
                      <div style={{ ...cardStyle, opacity: 0.75, fontSize: 12 }}>{t('console.empty.mcp')}</div>
                    )}
                    {selectedMcpRow.entries.map((entry) => (
                      <div key={`${entry.source_path}:${entry.name}`} style={cardStyle}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, fontSize: 13 }}>{entry.name}</span>
                          <span style={badgeStyle(entry.transport === 'unknown' ? 'warn' : 'muted')}>{t(`console.transport.${entry.transport}`)}</span>
                          {entry.enabled !== null && (
                            <span style={badgeStyle(entry.enabled ? 'ok' : 'warn')}>
                              {entry.enabled ? t('console.enabled') : t('console.disabled')}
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
                            <button type="button" style={chipStyle(false)} onClick={() => setDraft({ mode: 'edit', agent: mcpAgent, entry })}>
                              {t('console.edit')}
                            </button>
                            <button
                              type="button"
                              style={{ ...chipStyle(false), color: armedDelete === entry.name ? '#f87171' : 'inherit', borderColor: armedDelete === entry.name ? '#f87171' : undefined }}
                              onClick={() => handleDelete(entry)}
                              onMouseLeave={() => setArmedDelete(null)}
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
                    ))}
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'skill' && (
            <>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {(skills ?? []).map((row) => (
                  <button key={row.agent} type="button" style={chipStyle(skillAgent === row.agent)} onClick={() => setSkillAgent(row.agent)}>
                    {row.agent}
                    {row.skills.length > 0 ? ` · ${row.skills.length}` : ''}
                  </button>
                ))}
                {!skills && <span style={{ fontSize: 12, opacity: 0.6 }}>{t('console.loading')}</span>}
              </div>
              {selectedSkillRow && (
                <>
                  {!selectedSkillRow.editable && (
                    <div style={{ fontSize: 12, opacity: 0.75 }}>{t('console.skill.readonly')}</div>
                  )}
                  {!selectedSkillRow.root_exists && (
                    <div style={{ fontSize: 12, opacity: 0.75 }}>{t('console.skill.rootMissing', { path: selectedSkillRow.root_path })}</div>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {selectedSkillRow.skills.length === 0 && (
                      <div style={{ ...cardStyle, opacity: 0.75, fontSize: 12 }}>{t('console.skill.emptyRoot')}</div>
                    )}
                    {selectedSkillRow.skills.map((skill) => (
                      <div key={skill.dir_path} style={cardStyle}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, fontSize: 13 }}>{skill.name}</span>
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
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </section>
      </div>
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
      {skillEditor && (
        <AgentConfigEditorModal
          agentName={skillEditor.agentName}
          filePath={skillEditor.filePath}
          theme={theme}
          onClose={() => {
            setSkillEditor(null);
            loadSkills();
          }}
        />
      )}
    </div>
  );
}
