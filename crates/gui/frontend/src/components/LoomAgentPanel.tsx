import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  cancelLoomAgentRun,
  clearLoomAgentSession,
  getLoomAgentConfig,
  getLoomAgentState,
  listLoomAgentLeaders,
  resolveLoomAgentPermission,
  runLoomAgentTask,
  saveLoomAgentConfig,
  stopLoomAgentWorker,
} from '../api';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import MarkdownRenderer from './MarkdownRenderer';
import type {
  LeaderCandidate,
  LoomAgentConfig,
  LoomAgentStateSnapshot,
  LoomAgentToolCall,
  LoomAgentUiMessage,
  LoomAgentWorkerView,
} from '../types';

interface LoomAgentPanelProps {
  projectId: string;
  projectName: string;
  isVisible: boolean;
  onOpenWorkerTerminal: (ptySessionId: string) => void;
}

const DEFAULT_CONFIG: LoomAgentConfig = {
  leader_ref: '',
  system_prompt: '',
  worker_timeout_secs: 300,
};

function getWorkerStatusTone(status: string): string {
  switch (status) {
    case 'running':
      return 'var(--accent-emerald, #10b981)';
    case 'waiting':
    case 'completed':
      return 'var(--accent-sky, #0ea5e9)';
    case 'error':
      return 'var(--accent-red, #ef4444)';
    default:
      return 'var(--text-tertiary, #71717a)';
  }
}

function tryFormatOutput(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      return JSON.stringify(parsed, null, 2);
    } catch {
      return raw;
    }
  }
  return raw;
}

function tryParseJsonObj(raw?: string): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const val = JSON.parse(trimmed);
    return val && typeof val === 'object' && !Array.isArray(val)
      ? (val as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

interface ToolMeta {
  title: string;
  target: string;
  badge: string | null;
  isError: boolean;
}

function unwrapToolCall(tc: LoomAgentToolCall): {
  effectiveName: string;
  effectiveArgs: Record<string, unknown>;
  isExplicitMcp: boolean;
} {
  const rawArgs = tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {};
  const toolNameField = typeof rawArgs.ToolName === 'string' ? rawArgs.ToolName.trim() : '';
  const serverNameField = typeof rawArgs.ServerName === 'string' ? rawArgs.ServerName.trim() : '';
  let effectiveArgs: Record<string, unknown> = rawArgs;
  if (typeof rawArgs.Arguments === 'string') {
    const parsedInner = tryParseJsonObj(rawArgs.Arguments);
    if (parsedInner) {
      effectiveArgs = parsedInner;
    }
  } else if (
    rawArgs.Arguments &&
    typeof rawArgs.Arguments === 'object' &&
    !Array.isArray(rawArgs.Arguments)
  ) {
    effectiveArgs = rawArgs.Arguments as Record<string, unknown>;
  }
  return {
    effectiveName: (toolNameField || tc.name || '').trim(),
    effectiveArgs,
    isExplicitMcp: serverNameField === 'loom-orchestrator' || Boolean(toolNameField),
  };
}

function extractBasename(filePath: string): string {
  const cleaned = filePath.replace(/^file\s+/i, '').trim();
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

function getToolMeta(tc: LoomAgentToolCall, result?: LoomAgentUiMessage): ToolMeta {
  const { effectiveName, effectiveArgs: args, isExplicitMcp } = unwrapToolCall(tc);
  const parsedOut = tryParseJsonObj(result?.content);
  const outText = result?.content ?? '';
  const isError =
    /^(Error|Failed|Security violation|Unknown tool|PTY worker cancelled)/i.test(outText.trim()) ||
    parsedOut?.status === 'error';

  let title = tc.name;
  let target = '';
  let badge: string | null = null;

  const lowerName = effectiveName.toLowerCase();
  const pathArg =
    typeof args.Path === 'string'
      ? args.Path
      : typeof args.path === 'string'
        ? args.path
        : typeof args.file === 'string'
          ? args.file
          : '';
  const isFileInspection =
    !isExplicitMcp &&
    (Boolean(pathArg) ||
      lowerName.startsWith('file ') ||
      lowerName.startsWith('read_file') ||
      /\.(json|txt|md|ts|tsx|rs|cmd|ps1|sh)\b/i.test(lowerName) ||
      ((lowerName.includes('/') || lowerName.includes('\\')) &&
        !lowerName.includes('loom-orchestrator')));

  if (isFileInspection) {
    title = '读取文件';
    target = extractBasename(pathArg || effectiveName);
    return { title, target, badge, isError };
  }

  const matchesOrchestratorTool = (toolKey: string) =>
    lowerName === toolKey ||
    lowerName.endsWith(`/${toolKey}`) ||
    lowerName.endsWith(`:${toolKey}`) ||
    lowerName.endsWith(`__${toolKey}`) ||
    (isExplicitMcp && lowerName.includes(toolKey));

  if (matchesOrchestratorTool('list_registered_agents')) {
    title = '查看已注册 Agent';
    if (parsedOut) {
      const tpls = Array.isArray(parsedOut.templates) ? parsedOut.templates.length : 0;
      const tools = Array.isArray(parsedOut.cli_tools) ? parsedOut.cli_tools.length : 0;
      badge = `${tpls} 模板 · ${tools} 工具`;
    }
  } else if (matchesOrchestratorTool('dispatch_agent')) {
    title = '派发 Agent';
    const tpl = String(args.template || '');
    const driver = args.driver ? String(args.driver) : 'auto';
    const ro = args.read_only ? ' · 只读' : '';
    target = tpl ? `${tpl} (${driver}${ro})` : driver;
    if (parsedOut && typeof parsedOut.status === 'string') {
      badge = parsedOut.status;
    }
  } else if (matchesOrchestratorTool('get_worker_status')) {
    title = '检查 Worker';
    target = args.worker_id ? String(args.worker_id) : '全部 Worker';
    if (parsedOut && typeof parsedOut.status === 'string') {
      badge = parsedOut.status;
    } else if (parsedOut && Array.isArray(parsedOut.workers)) {
      badge = `${parsedOut.workers.length} 个`;
    }
  } else if (matchesOrchestratorTool('send_to_worker')) {
    title = '发送指令给 Worker';
    target = String(args.worker_id || '');
    if (parsedOut && typeof parsedOut.status === 'string') {
      badge = parsedOut.status;
    }
  } else if (matchesOrchestratorTool('stop_worker')) {
    title = '终止 Worker';
    target = String(args.worker_id || '');
  } else {
    const raw = JSON.stringify(args);
    target = raw === '{}' ? '' : raw.slice(0, 72);
  }

  return { title, target, badge, isError };
}

interface ToolExecutionCardProps {
  call: LoomAgentToolCall;
  result?: LoomAgentUiMessage;
  isSessionRunning: boolean;
}

const ToolExecutionCard: React.FC<ToolExecutionCardProps> = ({
  call,
  result,
  isSessionRunning,
}) => {
  const [open, setOpen] = useState(false);
  const meta = getToolMeta(call, result);
  const pending = !result && isSessionRunning;
  const hasArgs = Boolean(call.arguments && Object.keys(call.arguments).length > 0);
  const formattedArgs = hasArgs ? JSON.stringify(call.arguments, null, 2) : '';
  const formattedOutput = result ? tryFormatOutput(result.content) : '';

  const dotColor = pending
    ? 'var(--accent-sky, #0ea5e9)'
    : meta.isError
      ? 'var(--accent-red, #ef4444)'
      : result
        ? 'var(--accent-emerald, #10b981)'
        : 'var(--text-tertiary)';

  const stateLabel = pending
    ? 'Working'
    : meta.isError
      ? 'Failed'
      : result
        ? meta.badge || 'Done'
        : 'Pending';

  return (
    <div className={`loom-tool-card${open ? ' open' : ''}`}>
      <button
        type="button"
        className="loom-tool-row"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="loom-tool-left">
          <span
            className={`loom-tool-dot${pending ? ' loom-pulse-dot' : ''}`}
            style={{ backgroundColor: dotColor }}
          />
          <span className="loom-tool-title">{meta.title}</span>
          {meta.target && <span className="loom-tool-target">{meta.target}</span>}
        </span>
        <span className="loom-tool-right">
          <span
            className="loom-tool-badge"
            style={
              meta.isError
                ? { color: 'var(--accent-red, #ef4444)' }
                : pending
                  ? { color: 'var(--accent-sky, #0ea5e9)' }
                  : undefined
            }
          >
            {stateLabel}
          </span>
          <span>{open ? '▾' : '▸'}</span>
        </span>
      </button>

      {open && (
        <div className="loom-tool-body">
          {hasArgs && (
            <div className="loom-tool-section">
              <span className="loom-tool-section-label">Input · {call.name}</span>
              <pre className="loom-tool-pre">{formattedArgs}</pre>
            </div>
          )}
          <div className="loom-tool-section">
            <span className="loom-tool-section-label">Output</span>
            <pre className="loom-tool-pre">
              {result ? formattedOutput || '(empty)' : pending ? 'Working...' : '(no output)'}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};

type TimelineEntry =
  | { kind: 'user'; id: string; content: string }
  | { kind: 'error'; id: string; content: string }
  | { kind: 'system'; id: string; content: string }
  | {
      kind: 'assistant-group';
      id: string;
      steps: Array<
        | { kind: 'text'; id: string; content: string }
        | { kind: 'tools'; id: string; calls: Array<{ call: LoomAgentToolCall; result?: LoomAgentUiMessage }> }
      >;
    };

function buildTimelineEntries(messages: LoomAgentUiMessage[]): TimelineEntry[] {
  const resultByCallId = new Map<string, LoomAgentUiMessage>();
  const matchedToolMsgIds = new Set<string>();

  for (const msg of messages) {
    if (msg.role === 'tool' && msg.tool_call_id) {
      resultByCallId.set(msg.tool_call_id, msg);
    }
  }

  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        const res = resultByCallId.get(tc.id);
        if (res) matchedToolMsgIds.add(res.id);
      }
    }
  }

  const entries: TimelineEntry[] = [];
  let currentGroup: Extract<TimelineEntry, { kind: 'assistant-group' }> | null = null;

  const ensureGroup = (id: string) => {
    if (!currentGroup) {
      currentGroup = { kind: 'assistant-group', id, steps: [] };
      entries.push(currentGroup);
    }
    return currentGroup;
  };

  for (const msg of messages) {
    if (msg.role === 'tool') {
      if (matchedToolMsgIds.has(msg.id)) {
        continue;
      }
      const group = ensureGroup(msg.id);
      group.steps.push({
        kind: 'tools',
        id: `orphan-${msg.id}`,
        calls: [
          {
            call: {
              id: msg.tool_call_id || msg.id,
              name: msg.tool_name || 'tool',
              arguments: {},
            },
            result: msg,
          },
        ],
      });
      continue;
    }

    if (msg.role === 'user') {
      currentGroup = null;
      entries.push({ kind: 'user', id: msg.id, content: msg.content });
      continue;
    }

    if (msg.role === 'error') {
      currentGroup = null;
      entries.push({ kind: 'error', id: msg.id, content: msg.content });
      continue;
    }

    if (msg.role === 'system') {
      currentGroup = null;
      entries.push({ kind: 'system', id: msg.id, content: msg.content });
      continue;
    }

    const group = ensureGroup(msg.id);
    if (msg.content && msg.content.trim()) {
      group.steps.push({ kind: 'text', id: `txt-${msg.id}`, content: msg.content });
    }
    if (msg.tool_calls && msg.tool_calls.length > 0) {
      group.steps.push({
        kind: 'tools',
        id: `tools-${msg.id}`,
        calls: msg.tool_calls.map((tc) => ({
          call: tc,
          result: resultByCallId.get(tc.id),
        })),
      });
    }
  }

  return entries;
}

interface LeaderSelectProps {
  leaders: LeaderCandidate[];
  value: string;
  onChange: (refId: string) => void;
  onOpen?: () => void;
  label: string;
  placeholder: string;
}

function formatLeaderMeta(candidate: LeaderCandidate): string {
  const kindLabel = candidate.kind === 'template' ? 'Template' : 'CLI Tool';
  const acpStr = candidate.acp_args.length > 0 ? candidate.acp_args.join(' ') : 'stdio';
  return `${kindLabel} · ${candidate.cli_name} (${acpStr})`;
}

const LeaderSelect: React.FC<LeaderSelectProps> = ({
  leaders,
  value,
  onChange,
  onOpen,
  label,
  placeholder,
}) => {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selected = leaders.find((l) => l.ref_id === value) ?? null;
  const selectedIndex = leaders.findIndex((l) => l.ref_id === value);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0 || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  const close = useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
  }, []);

  const openMenu = useCallback(() => {
    onOpen?.();
    if (leaders.length === 0) return;
    setOpen(true);
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
  }, [leaders.length, selectedIndex, onOpen]);

  const selectAt = useCallback(
    (idx: number) => {
      const target = leaders[idx];
      if (!target) return;
      onChange(target.ref_id);
      close();
    },
    [leaders, onChange, close],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (leaders.length === 0) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const next =
        activeIndex < 0
          ? delta > 0
            ? 0
            : leaders.length - 1
          : (activeIndex + delta + leaders.length) % leaders.length;
      setActiveIndex(next);
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      if (activeIndex >= 0) selectAt(activeIndex);
      return;
    }
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      close();
    }
  };

  return (
    <div className="ws-select" ref={rootRef}>
      <button
        type="button"
        className={`ws-select-trigger${open ? ' open' : ''}`}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={handleKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        role="combobox"
        aria-label={label}
      >
        <span className="ws-select-text">
          {selected ? (
            <>
              <span className="ws-select-name">{selected.display_name}</span>
              <span className="ws-select-path">{formatLeaderMeta(selected)}</span>
            </>
          ) : (
            <span className="ws-select-name muted">{placeholder}</span>
          )}
        </span>
        <span className="ws-select-caret" aria-hidden="true">
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </span>
      </button>

      {open && (
        <div className="ws-select-menu" role="listbox" ref={listRef} aria-label={label}>
          {leaders.map((leader, i) => (
            <div
              key={leader.ref_id}
              role="option"
              aria-selected={leader.ref_id === value}
              data-index={i}
              className={`ws-select-option${i === activeIndex ? ' active' : ''}${
                leader.ref_id === value ? ' selected' : ''
              }`}
              onMouseEnter={() => setActiveIndex(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => selectAt(i)}
            >
              <span className="ws-select-option-main">
                <span className="ws-select-option-name">{leader.display_name}</span>
                <span className="ws-select-option-path">{formatLeaderMeta(leader)}</span>
              </span>
              {leader.ref_id === value && (
                <span className="ws-select-check" aria-hidden="true">
                  <svg
                    width="14"
                    height="14"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default function LoomAgentPanel({
  projectId,
  projectName,
  isVisible,
  onOpenWorkerTerminal,
}: LoomAgentPanelProps) {
  const { t } = useI18n();
  const toast = useToast();

  const [viewMode, setViewMode] = useState<'chat' | 'config'>('chat');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [config, setConfig] = useState<LoomAgentConfig>(DEFAULT_CONFIG);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [isSavedConfigured, setIsSavedConfigured] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [leaders, setLeaders] = useState<LeaderCandidate[]>([]);
  const [refreshingLeaders, setRefreshingLeaders] = useState(false);
  const [resolvingPermission, setResolvingPermission] = useState(false);

  const [sessionState, setSessionState] = useState<LoomAgentStateSnapshot>({
    project_id: projectId,
    running: false,
    thinking: false,
    messages: [],
    workers: [],
    pending_permission: null,
  });
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const timelineEndRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const initialLoadRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyFetchedLeaders = useCallback((list: LeaderCandidate[]) => {
    if (!mountedRef.current) return;
    const nextList = Array.isArray(list) ? list : [];
    setLeaders(nextList);
    if (nextList.length > 0) {
      setConfig((prev) =>
        prev.leader_ref.trim() ? prev : { ...prev, leader_ref: nextList[0].ref_id },
      );
    }
  }, []);

  const refreshLeadersSilent = useCallback(() => {
    void listLoomAgentLeaders()
      .then((list) => applyFetchedLeaders(list))
      .catch(() => {});
  }, [applyFetchedLeaders]);

  useEffect(() => {
    let active = true;
    initialLoadRef.current = true;
    Promise.allSettled([getLoomAgentConfig(), listLoomAgentLeaders()])
      .then(([cfgRes, leadersRes]) => {
        if (!active) return;
        const candidateList =
          leadersRes.status === 'fulfilled' && Array.isArray(leadersRes.value)
            ? leadersRes.value
            : [];
        setLeaders(candidateList);

        if (cfgRes.status === 'fulfilled' && cfgRes.value) {
          const cfg = cfgRes.value;
          const savedRef = (cfg.leader_ref || '').trim();
          const hasSaved = Boolean(savedRef);
          setIsSavedConfigured(hasSaved);
          setConfig({
            ...DEFAULT_CONFIG,
            ...cfg,
            leader_ref: hasSaved ? savedRef : candidateList[0]?.ref_id ?? '',
            system_prompt: cfg.system_prompt ?? '',
          });
        } else if (candidateList.length > 0) {
          setConfig((prev) => ({
            ...prev,
            leader_ref: prev.leader_ref || candidateList[0].ref_id,
          }));
        }
      })
      .finally(() => {
        if (active) {
          setConfigLoaded(true);
          initialLoadRef.current = false;
        }
      });

    getLoomAgentState(projectId)
      .then((snap) => {
        if (active) setSessionState(snap);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [projectId]);

  // 实时同步模板/CLI 工具变更（应用内编辑 + 外部 loom CLI 修改 loom.json）
  useEffect(() => {
    const onRefresh = () => {
      refreshLeadersSilent();
    };
    window.addEventListener('loom-refresh-data', onRefresh);

    let unlistenConfig: (() => void) | undefined;
    let active = true;
    listen('config-changed', () => {
      if (active) refreshLeadersSilent();
    })
      .then((fn) => {
        if (active) {
          unlistenConfig = fn;
        } else {
          fn();
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      window.removeEventListener('loom-refresh-data', onRefresh);
      unlistenConfig?.();
    };
  }, [refreshLeadersSilent]);

  // 切回工作区/打开配置页时主动刷新主脑候选列表
  useEffect(() => {
    if (initialLoadRef.current) return;
    if (isVisible || viewMode === 'config') {
      refreshLeadersSilent();
    }
  }, [isVisible, viewMode, refreshLeadersSilent]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let active = true;
    listen<LoomAgentStateSnapshot>(`loom-agent-state-${projectId}`, (event) => {
      if (!active) return;
      setSessionState(event.payload);
    })
      .then((fn) => {
        if (active) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [projectId]);

  useEffect(() => {
    if (isVisible && viewMode === 'chat') {
      timelineEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [sessionState.messages.length, sessionState.pending_permission?.request_id, isVisible, viewMode]);

  const handleRefreshLeaders = async () => {
    setRefreshingLeaders(true);
    try {
      const list = await listLoomAgentLeaders();
      applyFetchedLeaders(list);
    } catch (err) {
      toast.error(String(err));
    } finally {
      if (mountedRef.current) setRefreshingLeaders(false);
    }
  };

  const handleSaveConfig = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleanRef = config.leader_ref.trim();
    if (!cleanRef) {
      toast.error(t('loomAgent.unconfigured'));
      return;
    }
    setSavingConfig(true);
    try {
      const saved = await saveLoomAgentConfig({
        leader_ref: cleanRef,
        system_prompt: config.system_prompt?.trim() ? config.system_prompt.trim() : null,
        worker_timeout_secs: Math.max(10, Math.min(3600, Number(config.worker_timeout_secs) || 300)),
      });
      setConfig({
        ...saved,
        system_prompt: saved.system_prompt ?? '',
      });
      setIsSavedConfigured(Boolean(saved.leader_ref?.trim()));
      setViewMode('chat');
      toast.success(t('loomAgent.toast.configSaved'));
    } catch (err) {
      toast.error(String(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const handleSend = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || sessionState.running || submitting) return;
    if (!isSavedConfigured || !config.leader_ref.trim()) {
      setViewMode('config');
      toast.error(t('loomAgent.unconfigured'));
      return;
    }
    setSubmitting(true);
    try {
      await runLoomAgentTask(projectId, trimmed);
      setPrompt('');
    } catch (err) {
      toast.error(String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    try {
      await cancelLoomAgentRun(projectId);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleClear = async () => {
    try {
      await clearLoomAgentSession(projectId);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleStopWorker = async (worker: LoomAgentWorkerView) => {
    try {
      await stopLoomAgentWorker(projectId, worker.worker_id);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handlePermissionDecision = async (
    requestId: string,
    decision: 'allow_once' | 'allow_always' | 'reject',
  ) => {
    if (resolvingPermission) return;
    setResolvingPermission(true);
    try {
      await resolveLoomAgentPermission(projectId, requestId, decision);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setResolvingPermission(false);
    }
  };

  const isConfigured = isSavedConfigured && Boolean(config.leader_ref.trim());
  const selectedLeader = leaders.find((l) => l.ref_id === config.leader_ref) ?? null;

  const visibleWorkers = sessionState.workers.filter((w) => w.status !== 'stopped');
  const lastMsg = sessionState.messages[sessionState.messages.length - 1];
  const hasRunningWorker = visibleWorkers.some((w) => w.status === 'running');
  const isWaitingToolCalls =
    Boolean(lastMsg?.role === 'assistant' && lastMsg.tool_calls && lastMsg.tool_calls.length > 0);
  const liveStatusText = !configLoaded
    ? 'Loading...'
    : sessionState.thinking
      ? 'Thinking...'
      : hasRunningWorker || isWaitingToolCalls
        ? 'Working...'
        : 'Thinking...';

  const inputStyle: React.CSSProperties = {
    backgroundColor: 'var(--bg-surface)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border-subtle)',
    borderRadius: 'var(--radius-sm, 8px)',
    padding: '8px 11px',
    fontSize: 'var(--fs-13)',
    outline: 'none',
    width: '100%',
  };

  // ─── Clean Streamlined Config View ──────────────────────────────────────────
  if (viewMode === 'config') {
    return (
      <div className="loom-agent-shell">
        <div className="loom-agent-inner">
          <div className="loom-agent-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0 }}>
              <button
                type="button"
                className="loom-agent-icon-btn"
                onClick={() => setViewMode('chat')}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M19 12H5M12 19l-7-7 7-7" />
                </svg>
                {t('loomAgent.btn.backToChat')}
              </button>
              <span style={{ fontSize: 'var(--fs-15)', fontWeight: 600, color: 'var(--text-primary)' }}>
                {t('loomAgent.config.title')}
              </span>
            </div>
          </div>

          <form onSubmit={handleSaveConfig} className="loom-agent-config-scroll">
            {/* Step 1: Select ACP-capable Registered Agent / Template as Leader */}
            <div className="loom-agent-config-section">
              <div className="loom-agent-form-grid">
                <span className="loom-agent-form-label">{t('loomAgent.field.leader')}</span>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'stretch' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <LeaderSelect
                      leaders={leaders}
                      value={config.leader_ref}
                      onChange={(refId) => setConfig((prev) => ({ ...prev, leader_ref: refId }))}
                      onOpen={refreshLeadersSilent}
                      label={t('loomAgent.field.leader')}
                      placeholder={t('loomAgent.field.leaderPlaceholder')}
                    />
                  </div>
                  <button
                    type="button"
                    className="loom-agent-icon-btn"
                    onClick={handleRefreshLeaders}
                    disabled={refreshingLeaders}
                    style={{ height: 'auto', padding: '0 12px', flexShrink: 0 }}
                  >
                    {refreshingLeaders ? 'Loading...' : t('loomAgent.btn.refreshLeaders')}
                  </button>
                </div>
              </div>

              {leaders.length === 0 && (
                <span style={{ fontSize: 'var(--fs-12)', color: 'var(--text-secondary)', paddingLeft: '126px', lineHeight: 1.5 }}>
                  {t('loomAgent.leader.empty')}
                </span>
              )}
            </div>

            {/* Step 2: Collapsible Advanced Policy */}
            <div className="loom-agent-config-section">
              <button
                type="button"
                className="loom-agent-advanced-toggle"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                <span>{showAdvanced ? '▾' : '▸'}</span>
                <span>{t('loomAgent.config.advancedToggle')}</span>
                <span style={{ color: 'var(--text-tertiary)', fontSize: 'var(--fs-11)' }}>
                  ({config.worker_timeout_secs}s)
                </span>
              </button>

              {showAdvanced && (
                <div className="loom-agent-form-grid">
                  <label htmlFor="loom-agent-worker-timeout" className="loom-agent-form-label">
                    {t('loomAgent.field.workerTimeout')}
                  </label>
                  <input
                    id="loom-agent-worker-timeout"
                    aria-label={t('loomAgent.field.workerTimeout')}
                    type="number"
                    min={10}
                    max={3600}
                    value={config.worker_timeout_secs}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        worker_timeout_secs: Math.max(10, Math.min(3600, Number(e.target.value) || 300)),
                      }))
                    }
                    style={inputStyle}
                  />

                  <label
                    htmlFor="loom-agent-sys-prompt"
                    className="loom-agent-form-label"
                    style={{ alignSelf: 'start', paddingTop: '8px' }}
                  >
                    {t('loomAgent.field.systemPrompt')}
                  </label>
                  <textarea
                    id="loom-agent-sys-prompt"
                    aria-label={t('loomAgent.field.systemPrompt')}
                    rows={3}
                    value={config.system_prompt ?? ''}
                    onChange={(e) => setConfig((prev) => ({ ...prev, system_prompt: e.target.value }))}
                    placeholder="例如：代码修改优先派发 codex，修改完成后要求验证测试命令"
                    style={{ ...inputStyle, resize: 'vertical', lineHeight: 1.5, fontFamily: 'inherit' }}
                  />
                </div>
              )}
            </div>

            {/* Footer actions */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', paddingTop: '6px' }}>
              <button
                type="button"
                className="loom-agent-icon-btn"
                onClick={() => setViewMode('chat')}
              >
                {t('loomAgent.btn.cancel')}
              </button>
              <button
                type="submit"
                disabled={savingConfig || !config.leader_ref.trim()}
                className="btn btn-primary"
                style={{
                  padding: '7px 18px',
                  borderRadius: 'var(--radius-sm, 8px)',
                  fontSize: 'var(--fs-13)',
                }}
              >
                {savingConfig ? 'Saving...' : t('loomAgent.btn.saveConfig')}
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  // ─── Clean Transparent Chat & Orchestration Canvas ─────────────────────────
  const quickPrompts = [
    t('loomAgent.quickPrompt.1'),
    t('loomAgent.quickPrompt.2'),
    t('loomAgent.quickPrompt.3'),
  ];
  const pendingPerm = sessionState.pending_permission ?? null;

  return (
    <div className="loom-agent-shell">
      <div className="loom-agent-inner">
        {/* Transparent Minimal Header */}
        <div className="loom-agent-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
            <span style={{ fontSize: 'var(--fs-14)', fontWeight: 600, color: 'var(--text-primary)' }}>
              {t('loomAgent.title')}
            </span>
            <button
              type="button"
              className="loom-agent-badge-btn"
              onClick={() => setViewMode('config')}
              style={{
                color: isConfigured
                  ? 'var(--accent-emerald, #10b981)'
                  : 'var(--text-secondary)',
              }}
            >
              <span
                style={{
                  width: '6px',
                  height: '6px',
                  borderRadius: '50%',
                  backgroundColor: isConfigured ? 'var(--accent-emerald, #10b981)' : 'var(--text-tertiary)',
                  flexShrink: 0,
                }}
              />
              {configLoaded
                ? isConfigured
                  ? selectedLeader?.display_name || config.leader_ref
                  : t('loomAgent.unconfigured')
                : 'Loading...'}
            </button>
            <span style={{ fontSize: 'var(--fs-11)', color: 'var(--text-tertiary)' }}>
              {projectName}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            <button
              type="button"
              className="loom-agent-icon-btn"
              onClick={() => setViewMode('config')}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
              {t('loomAgent.btn.config')}
            </button>
            {sessionState.running ? (
              <button
                type="button"
                className="loom-agent-icon-btn"
                onClick={handleCancel}
                style={{
                  borderColor: 'rgba(239,68,68,0.35)',
                  color: 'var(--accent-red, #ef4444)',
                }}
              >
                {t('loomAgent.btn.stop')}
              </button>
            ) : (
              <button
                type="button"
                className="loom-agent-icon-btn"
                onClick={handleClear}
                disabled={sessionState.messages.length === 0 && visibleWorkers.length === 0}
              >
                {t('loomAgent.btn.clear')}
              </button>
            )}
          </div>
        </div>

        {/* Lightweight Worker Pills (stopped workers automatically excluded) */}
        {visibleWorkers.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            {visibleWorkers.map((w) => (
              <div
                key={w.worker_id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '7px',
                  padding: '4px 10px',
                  borderRadius: 'var(--radius-pill)',
                  border: '1px solid var(--border-subtle)',
                  backgroundColor: 'transparent',
                  fontSize: 'var(--fs-11)',
                }}
              >
                <span
                  className={w.status === 'running' ? 'loom-pulse-dot' : undefined}
                  style={{
                    width: '6px',
                    height: '6px',
                    borderRadius: '50%',
                    backgroundColor: getWorkerStatusTone(w.status),
                    flexShrink: 0,
                  }}
                />
                <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                  {w.template_name}
                </span>
                <span style={{ color: 'var(--text-tertiary)', textTransform: 'uppercase' }}>
                  {w.driver}
                </span>
                <span style={{ color: 'var(--text-secondary)' }}>
                  {w.status === 'running' ? 'Working' : w.status}
                </span>
                {w.pty_session_id && (
                  <button
                    type="button"
                    onClick={() => onOpenWorkerTerminal(w.pty_session_id!)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--accent-blue, #3b82f6)',
                      fontSize: 'var(--fs-11)',
                      fontWeight: 500,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    {t('loomAgent.btn.openTerminal')}
                  </button>
                )}
                {w.status === 'running' && (
                  <button
                    type="button"
                    onClick={() => handleStopWorker(w)}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'var(--accent-red, #ef4444)',
                      fontSize: 'var(--fs-11)',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    {t('loomAgent.btn.stopWorker')}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {/* Transparent Conversation Stream */}
        <div className="loom-agent-timeline">
          {sessionState.messages.length === 0 ? (
            <div className="loom-agent-empty">
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxWidth: '480px' }}>
                <span style={{ fontSize: 'var(--fs-16)', fontWeight: 600, color: 'var(--text-primary)' }}>
                  {t('loomAgent.empty.title')}
                </span>
                <span style={{ fontSize: 'var(--fs-13)', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                  {isConfigured || !configLoaded
                    ? t('loomAgent.empty.desc')
                    : t('loomAgent.unconfigured.ctaDesc')}
                </span>
              </div>

              {configLoaded && !isConfigured ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px', marginTop: '4px' }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setViewMode('config')}
                    style={{
                      padding: '7px 18px',
                      borderRadius: 'var(--radius-sm)',
                      fontSize: 'var(--fs-13)',
                    }}
                  >
                    {t('loomAgent.btn.goConfig')}
                  </button>
                </div>
              ) : (
                <div className="loom-agent-quick-prompts">
                  {quickPrompts.map((qp, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="loom-agent-quick-chip"
                      onClick={() => setPrompt(qp)}
                    >
                      {qp}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            buildTimelineEntries(sessionState.messages).map((entry) => {
              if (entry.kind === 'user') {
                return (
                  <div
                    key={entry.id}
                    style={{
                      alignSelf: 'flex-end',
                      maxWidth: '78%',
                      padding: '9px 14px',
                      borderRadius: '14px 14px 4px 14px',
                      backgroundColor: 'var(--bg-elevated)',
                      border: '1px solid var(--border-subtle)',
                      color: 'var(--text-primary)',
                      fontSize: 'var(--fs-13)',
                      lineHeight: 1.55,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {entry.content}
                  </div>
                );
              }

              if (entry.kind === 'error') {
                return (
                  <div
                    key={entry.id}
                    style={{
                      alignSelf: 'stretch',
                      padding: '8px 12px',
                      borderRadius: 'var(--radius-sm)',
                      border: '1px solid rgba(239,68,68,0.28)',
                      color: 'var(--accent-red, #ef4444)',
                      fontSize: 'var(--fs-12)',
                      whiteSpace: 'pre-wrap',
                      lineHeight: 1.5,
                    }}
                  >
                    {entry.content}
                  </div>
                );
              }

              if (entry.kind === 'system') {
                return (
                  <div
                    key={entry.id}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '7px',
                      alignSelf: 'flex-start',
                      padding: '2px 4px',
                      color: 'var(--text-tertiary)',
                      fontSize: 'var(--fs-12)',
                      lineHeight: 1.4,
                    }}
                  >
                    <span
                      style={{
                        width: '6px',
                        height: '6px',
                        borderRadius: '50%',
                        backgroundColor: 'var(--accent-emerald, #10b981)',
                        flexShrink: 0,
                      }}
                    />
                    <span>{entry.content}</span>
                  </div>
                );
              }

              return (
                <div key={entry.id} className="loom-turn-group">
                  <span className="loom-turn-author">{selectedLeader?.display_name || t('loomAgent.title')}</span>
                  {entry.steps.map((step) =>
                    step.kind === 'text' ? (
                      <MarkdownRenderer key={step.id} content={step.content} />
                    ) : (
                      <div key={step.id} className="loom-tool-stack">
                        {step.calls.map(({ call, result }) => (
                          <ToolExecutionCard
                            key={call.id}
                            call={call}
                            result={result}
                            isSessionRunning={sessionState.running}
                          />
                        ))}
                      </div>
                    ),
                  )}
                </div>
              );
            })
          )}
          {sessionState.running && (
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                alignSelf: 'flex-start',
                padding: '4px 2px',
                fontSize: 'var(--fs-12)',
                color: 'var(--text-secondary)',
              }}
            >
              <span
                className="loom-pulse-dot"
                style={{
                  width: '7px',
                  height: '7px',
                  borderRadius: '50%',
                  backgroundColor: 'var(--accent-emerald, #10b981)',
                }}
              />
              <span>{liveStatusText}</span>
            </div>
          )}
          <div ref={timelineEndRef} />
        </div>

        {/* Inline ACP Permission Bar (when Leader asks confirmation for external action) */}
        {pendingPerm && (
          <div
            role="alertdialog"
            aria-label={pendingPerm.title || pendingPerm.tool_name}
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              padding: '10px 14px',
              borderRadius: 'var(--radius-md, 10px)',
              border: '1px solid var(--border-subtle)',
              backgroundColor: 'var(--bg-elevated)',
              flexShrink: 0,
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
              <span style={{ fontSize: 'var(--fs-13)', fontWeight: 600, color: 'var(--text-primary)' }}>
                {pendingPerm.title || pendingPerm.tool_name}
              </span>
              {pendingPerm.description && (
                <span style={{ fontSize: 'var(--fs-12)', color: 'var(--text-secondary)', lineHeight: 1.45, wordBreak: 'break-word' }}>
                  {pendingPerm.description}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={resolvingPermission}
                onClick={() => handlePermissionDecision(pendingPerm.request_id, 'allow_once')}
                style={{ padding: '5px 12px', borderRadius: 'var(--radius-sm, 8px)', fontSize: 'var(--fs-12)' }}
              >
                {t('loomAgent.perm.allowOnce')}
              </button>
              <button
                type="button"
                className="loom-agent-icon-btn"
                disabled={resolvingPermission}
                onClick={() => handlePermissionDecision(pendingPerm.request_id, 'allow_always')}
              >
                {t('loomAgent.perm.allowAlways')}
              </button>
              <button
                type="button"
                className="loom-agent-icon-btn"
                disabled={resolvingPermission}
                onClick={() => handlePermissionDecision(pendingPerm.request_id, 'reject')}
                style={{ color: 'var(--accent-red, #ef4444)', borderColor: 'rgba(239,68,68,0.35)' }}
              >
                {t('loomAgent.perm.reject')}
              </button>
            </div>
          </div>
        )}

        {/* Bottom Composer */}
        <div className="loom-agent-composer">
          <textarea
            aria-label={t('loomAgent.title')}
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend();
              }
            }}
            placeholder={t('loomAgent.placeholder.prompt')}
            style={{
              width: '100%',
              resize: 'none',
              backgroundColor: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--text-primary)',
              fontSize: 'var(--fs-13)',
              lineHeight: 1.5,
              fontFamily: 'inherit',
            }}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <span style={{ fontSize: 'var(--fs-11)', color: 'var(--text-tertiary)' }}>
              {t('loomAgent.composer.hint')}
            </span>
            <button
              type="button"
              className="btn btn-primary"
              disabled={sessionState.running || submitting || !prompt.trim()}
              onClick={handleSend}
              style={{
                padding: '6px 16px',
                borderRadius: 'var(--radius-sm, 8px)',
                fontSize: 'var(--fs-12)',
                flexShrink: 0,
              }}
            >
              {sessionState.running ? liveStatusText : t('loomAgent.btn.send')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
