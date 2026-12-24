/**
 * 自动化（Automations）控制台（spec 086-template-automations-scheduler）。
 *
 * 复刻「智能扩展」的左右分栏工作台心智（宽屏左右分栏，窄屏上下两屏）：
 * - 左侧/下方：原生终端（cwd = ~/.loom，预注入 loom-automation Skill），点击模板即可用自然语言创建或调试自动化；
 * - 右侧/上方：统一管理所有绑定项目与模板的自动化规则、查看交付产物（result.md）与运行日志（output.log）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import {
  automationCancelRun,
  automationDelete,
  automationHubOverview,
  automationListRuns,
  automationOpenRunDir,
  automationReadArtifact,
  automationReorder,
  automationRunNow,
  automationSetEnabled,
  automationSetGlobalPaused,
  automationUpsert,
  getCliTools,
  getGlobalEnvVars,
  getLoomHomeDir,
  getTemplates,
} from '../api';
import { mergeCliArgs } from '../utils';
import {
  describeSchedule,
  defaultScheduleState,
  INTERVAL_HOUR_OPTIONS,
  INTERVAL_MINUTE_OPTIONS,
  parseCronToSchedule,
  scheduleToCron,
  WEEKDAY_ORDER,
  type IntervalUnit,
  type ScheduleKind,
  type ScheduleState,
} from '../cronSchedule';
import { TerminalTab } from '../components/TerminalTab';
import { AgentIcon } from '../components/AgentIcon';
import WindowControlButtons from '../components/WindowControlButtons';
import type {
  AutomationArtifactView,
  AutomationHubOverview,
  AutomationMode,
  AutomationRuleInput,
  AutomationRuleView,
  AutomationRun,
  CliTool,
  ConflictPolicy,
  GlobalEnvVar,
  Project,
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
  onAttentionCountChange?: (count: number) => void;
}

interface ConsoleSession {
  id: string;
  title: string;
  cwd: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

interface RuleFormState {
  id: string | null;
  name: string;
  description: string;
  project_id: string;
  template_id: string;
  mode: AutomationMode;
  payload: string;
  schedule: ScheduleState;
  timezone: string;
  timeout_secs: number;
  conflict_policy: ConflictPolicy;
  retain_runs: number;
  notify_on_success: boolean;
  enabled: boolean;
}

const SCHEDULE_KINDS: ScheduleKind[] = [
  'interval',
  'daily',
  'weekdays',
  'weekly',
  'monthly',
  'custom',
];

const TIMEZONE_OPTIONS = [
  'Local',
  'Asia/Shanghai',
  'UTC',
  'Asia/Tokyo',
  'America/Los_Angeles',
  'America/New_York',
  'Europe/London',
];

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDuration(ms: number | null | undefined): string {
  if (ms == null) return '-';
  if (ms < 1000) return `${ms}ms`;
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${secs % 60}s`;
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'success':
      return 'auto-pill auto-pill-success';
    case 'failed':
    case 'timeout':
    case 'blocked':
      return 'auto-pill auto-pill-danger';
    case 'running':
      return 'auto-pill auto-pill-running';
    case 'cancelled':
      return 'auto-pill auto-pill-muted';
    default:
      return 'auto-pill auto-pill-muted';
  }
}

export default function AutomationsPage({
  active,
  projects,
  theme,
  fontSize,
  fontFamily,
  isSidebarCollapsed,
  onToggleSidebar,
  onAttentionCountChange,
}: Props) {
  const { t } = useI18n();
  const toast = useToast();

  const [tools, setTools] = useState<CliTool[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [globalVars, setGlobalVars] = useState<GlobalEnvVar[]>([]);
  const [loomHome, setLoomHome] = useState<string>('');
  const [session, setSession] = useState<ConsoleSession | null>(null);
  const [overview, setOverview] = useState<AutomationHubOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [armedDelete, setArmedDelete] = useState<string | null>(null);
  const [dragRuleId, setDragRuleId] = useState<string | null>(null);
  const [dragOverState, setDragOverState] = useState<{ id: string; position: 'before' | 'after' } | null>(null);

  // Narrow-screen split pane sizing (mirrors McpSkillConsolePage)
  const shellRef = useRef<HTMLDivElement | null>(null);
  const [bottomHeightPct, setBottomHeightPct] = useState<number>(44);
  const [bottomCollapsed, setBottomCollapsed] = useState<boolean>(false);
  const [isDraggingSplit, setIsDraggingSplit] = useState<boolean>(false);

  // Rule Create/Edit modal
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [form, setForm] = useState<RuleFormState>({
    id: null,
    name: '',
    description: '',
    project_id: '',
    template_id: '',
    mode: 'agent_prompt',
    payload: '',
    schedule: defaultScheduleState(),
    timezone: 'Local',
    timeout_secs: 600,
    conflict_policy: 'skip',
    retain_runs: 20,
    notify_on_success: true,
    enabled: true,
  });

  // Deliverable / Runs Drawer
  const [drawerRule, setDrawerRule] = useState<AutomationRuleView | null>(null);
  const [drawerRuns, setDrawerRuns] = useState<AutomationRun[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [artifact, setArtifact] = useState<AutomationArtifactView | null>(null);
  const [drawerTab, setDrawerTab] = useState<'result' | 'log'>('result');
  const [artifactLoading, setArtifactLoading] = useState<boolean>(false);

  const agentTemplates = useMemo(() => {
    const safeTemplates = Array.isArray(templates) ? templates : [];
    const safeTools = Array.isArray(tools) ? tools : [];
    return safeTemplates.filter((tpl) => {
      const tool = safeTools.find((item) => item.id === tpl.cli_id);
      return Boolean(tool?.is_agent);
    });
  }, [templates, tools]);

  const loadMeta = useCallback(async () => {
    try {
      const [tList, tplList, gvList] = await Promise.all([
        getCliTools(),
        getTemplates(),
        getGlobalEnvVars(),
      ]);
      setTools(Array.isArray(tList) ? tList : []);
      setTemplates(Array.isArray(tplList) ? tplList : []);
      setGlobalVars(Array.isArray(gvList) ? gvList : []);
    } catch {
      // Keep UI responsive during background refresh
    }
  }, []);

  const loadOverview = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const data = await automationHubOverview();
      if (!data || !Array.isArray(data.rules)) {
        return;
      }
      setOverview(data);
      if (onAttentionCountChange) {
        const attention = data.rules.filter(
          (r) =>
            r.last_run?.status === 'failed' ||
            r.last_run?.status === 'timeout' ||
            r.last_run?.status === 'blocked',
        ).length;
        onAttentionCountChange(attention);
      }
      setDrawerRule((prev) =>
        prev ? data.rules.find((r) => r.id === prev.id) ?? prev : null,
      );
    } catch (e) {
      if (showSpinner) toast.error(String(e));
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, [onAttentionCountChange, toast]);

  const loadDrawerDetails = useCallback(async (ruleId: string, preferredRunId?: string | null) => {
    setArtifactLoading(true);
    try {
      const runs = await automationListRuns(ruleId);
      const safeRuns = Array.isArray(runs) ? runs : [];
      setDrawerRuns(safeRuns);
      const targetRunId = preferredRunId && safeRuns.some((r) => r.id === preferredRunId)
        ? preferredRunId
        : safeRuns[0]?.id ?? null;
      setSelectedRunId(targetRunId);
      if (targetRunId) {
        const art = await automationReadArtifact(ruleId, targetRunId);
        setArtifact(art ?? null);
        setDrawerTab('result');
      } else {
        setArtifact(null);
        setDrawerTab('result');
      }
    } catch {
      setDrawerRuns([]);
      setArtifact(null);
    } finally {
      setArtifactLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      void loadMeta();
      void loadOverview(true);
      getLoomHomeDir()
        .then((dir) => {
          if (!cancelled && typeof dir === 'string') setLoomHome(dir);
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, [loadMeta, loadOverview]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      void loadMeta();
      void loadOverview(false);
    });
    return () => {
      cancelled = true;
    };
  }, [active, loadMeta, loadOverview]);

  useEffect(() => {
    let unlistenAuto: (() => void) | undefined;
    let unlistenCfg: (() => void) | undefined;
    listen('automations-changed', () => {
      void loadOverview(false);
    }).then((fn) => {
      unlistenAuto = fn;
    });
    listen('config-changed', () => {
      void loadMeta();
      void loadOverview(false);
    }).then((fn) => {
      unlistenCfg = fn;
    });
    return () => {
      unlistenAuto?.();
      unlistenCfg?.();
    };
  }, [loadMeta, loadOverview]);

  useEffect(() => {
    if (!drawerRule) return;
    const latestRunId = drawerRule.last_run?.id ?? null;
    if (!latestRunId || drawerRuns.some((r) => r.id === latestRunId)) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void loadDrawerDetails(drawerRule.id, latestRunId);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [drawerRule, drawerRuns, loadDrawerDetails]);

  useEffect(() => {
    const onFocusRule = (evt: Event) => {
      const id = (evt as CustomEvent<{ id?: string }>).detail?.id;
      if (!id) return;
      void automationHubOverview().then((data) => {
        setOverview(data);
        const found = data.rules.find((r) => r.id === id);
        if (found) {
          setDrawerRule(found);
          void loadDrawerDetails(found.id);
        }
      });
    };
    window.addEventListener('loom-focus-automation', onFocusRule);
    return () => window.removeEventListener('loom-focus-automation', onFocusRule);
  }, [loadDrawerDetails]);

  useEffect(() => {
    if (!armedDelete) return;
    const timer = window.setTimeout(() => setArmedDelete(null), 3500);
    return () => window.clearTimeout(timer);
  }, [armedDelete]);

  const handleResizerMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const shell = shellRef.current;
    if (!shell) return;
    setIsDraggingSplit(true);
    const rect = shell.getBoundingClientRect();
    const onMove = (ev: MouseEvent) => {
      const pct = ((rect.bottom - ev.clientY) / rect.height) * 100;
      setBottomHeightPct(Math.max(20, Math.min(72, pct)));
    };
    const onUp = () => {
      setIsDraggingSplit(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  const launchTerminal = useCallback(async (tpl: Template) => {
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
    setSession({
      id: crypto.randomUUID(),
      title: tpl.name,
      cwd,
      command: tool.path,
      args: mergeCliArgs(tool.custom_args || [], tpl.args || []),
      env,
    });
    setBottomCollapsed(false);
  }, [globalVars, loomHome, t, toast, tools]);

  const handleAiCreate = useCallback(async () => {
    setBottomCollapsed(false);
    if (!session) {
      const preferred = agentTemplates[0];
      if (!preferred) {
        toast.error(t('auto.template.empty'));
        return;
      }
      await launchTerminal(preferred);
    }
    toast.info(t('auto.aiHint'));
  }, [agentTemplates, launchTerminal, session, t, toast]);

  const openCreateModal = () => {
    if (projects.length === 0) {
      toast.error(t('auto.msg.noProjects'));
      return;
    }
    if (templates.length === 0) {
      toast.error(t('auto.msg.noTemplates'));
      return;
    }
    const firstTpl = agentTemplates[0] ?? templates[0];
    setForm({
      id: null,
      name: '',
      description: '',
      project_id: projects[0]?.id ?? '',
      template_id: firstTpl?.id ?? '',
      mode: agentTemplates.length > 0 ? 'agent_prompt' : 'command',
      payload: '',
      schedule: defaultScheduleState(),
      timezone: 'Local',
      timeout_secs: 600,
      conflict_policy: 'skip',
      retain_runs: 20,
      notify_on_success: true,
      enabled: true,
    });
    setModalOpen(true);
  };

  const openEditModal = (rule: AutomationRuleView) => {
    setForm({
      id: rule.id,
      name: rule.name,
      description: rule.description ?? '',
      project_id: rule.project_id,
      template_id: rule.template_id,
      mode: rule.mode,
      payload: rule.payload,
      schedule: parseCronToSchedule(rule.cron),
      timezone: rule.timezone || 'Local',
      timeout_secs: rule.timeout_secs,
      conflict_policy: rule.conflict_policy,
      retain_runs: rule.retain_runs,
      notify_on_success: rule.notify_on_success,
      enabled: rule.enabled,
    });
    setModalOpen(true);
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    const cronExpr = scheduleToCron(form.schedule);
    if (!form.name.trim() || !form.project_id || !form.template_id || !cronExpr || !form.payload.trim()) {
      toast.error(t('auto.msg.missingFields'));
      return;
    }
    setSaving(true);
    try {
      const input: AutomationRuleInput = {
        id: form.id,
        name: form.name.trim(),
        description: form.description.trim() || null,
        enabled: form.enabled,
        project_id: form.project_id,
        template_id: form.template_id,
        mode: form.mode,
        payload: form.payload.trim(),
        cron: cronExpr,
        timezone: form.timezone,
        timeout_secs: Number(form.timeout_secs) || 600,
        conflict_policy: form.conflict_policy,
        notify_on_success: form.notify_on_success,
        retain_runs: Number(form.retain_runs) || 20,
      };
      await automationUpsert(input);
      toast.success(t('auto.msg.saved'));
      setModalOpen(false);
      await loadOverview(false);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleRule = async (rule: AutomationRuleView) => {
    try {
      await automationSetEnabled(rule.id, !rule.enabled);
      await loadOverview(false);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleToggleGlobalPaused = async () => {
    try {
      await automationSetGlobalPaused(!(overview?.global_paused ?? false));
      await loadOverview(false);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleRunNow = async (rule: AutomationRuleView) => {
    try {
      const started = await automationRunNow(rule.id);
      if (started) {
        toast.success(t('auto.msg.triggered'));
      } else {
        toast.info(t('auto.msg.skipped'));
      }
      await loadOverview(false);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleCancelRun = async (rule: AutomationRuleView) => {
    try {
      await automationCancelRun(rule.id);
      toast.info(t('auto.msg.cancelled'));
      await loadOverview(false);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleDeleteRule = async (rule: AutomationRuleView) => {
    if (armedDelete !== rule.id) {
      setArmedDelete(rule.id);
      return;
    }
    setArmedDelete(null);
    try {
      await automationDelete(rule.id, true);
      toast.success(t('auto.msg.deleted'));
      if (drawerRule?.id === rule.id) {
        setDrawerRule(null);
      }
      await loadOverview(false);
    } catch (err) {
      toast.error(String(err));
    }
  };

  const openDrawer = async (rule: AutomationRuleView) => {
    setDrawerRule(rule);
    await loadDrawerDetails(rule.id);
  };

  const handleSelectRun = async (runId: string) => {
    if (!drawerRule) return;
    setSelectedRunId(runId);
    setArtifactLoading(true);
    try {
      const art = await automationReadArtifact(drawerRule.id, runId);
      setArtifact(art);
    } catch (err) {
      toast.error(String(err));
    } finally {
      setArtifactLoading(false);
    }
  };

  const handleCopyExample = async () => {
    try {
      await navigator.clipboard.writeText(t('auto.empty.example'));
      toast.success(t('auto.msg.copied'));
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleRuleDragStart = useCallback((e: React.DragEvent, id: string) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea, select')) {
      e.preventDefault();
      return;
    }
    setDragRuleId(id);
    setDragOverState(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', id);
  }, []);

  const handleRuleDragOver = useCallback((e: React.DragEvent, id: string) => {
    if (!dragRuleId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragRuleId === id) {
      setDragOverState((prev) => (prev ? null : prev));
      return;
    }
    const current = overview?.rules ?? [];
    const from = current.findIndex((r) => r.id === dragRuleId);
    const to = current.findIndex((r) => r.id === id);
    if (from < 0 || to < 0) return;
    const position: 'before' | 'after' = from < to ? 'after' : 'before';
    setDragOverState((prev) =>
      prev && prev.id === id && prev.position === position ? prev : { id, position },
    );
  }, [dragRuleId, overview]);

  const handleRuleDragLeave = useCallback((e: React.DragEvent, id: string) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragOverState((prev) => (prev?.id === id ? null : prev));
  }, []);

  const handleRuleDrop = useCallback(async (e: React.DragEvent, targetId: string) => {
    e.preventDefault();
    const sourceId = dragRuleId || e.dataTransfer.getData('text/plain');
    setDragRuleId(null);
    setDragOverState(null);
    if (!sourceId || sourceId === targetId) return;
    const current = overview?.rules ?? [];
    const from = current.findIndex((r) => r.id === sourceId);
    const to = current.findIndex((r) => r.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...current];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    if (overview) setOverview({ ...overview, rules: next });
    try {
      await automationReorder(next.map((r) => r.id));
    } catch (err) {
      toast.error(String(err));
      await loadOverview(false);
    }
  }, [dragRuleId, loadOverview, overview, toast]);

  const handleRuleDragEnd = useCallback(() => {
    setDragRuleId(null);
    setDragOverState(null);
  }, []);

  const rules = overview?.rules ?? [];

  return (
    <div className="ext-console-page auto-page">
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
        {/* Left Pane: Native Terminal in ~/.loom with loom-automation Skill */}
        <section className={`ext-pane-left ${session ? 'is-terminal' : ''} ${bottomCollapsed ? 'is-collapsed' : ''}`}>
          {session ? (
            <>
              <div data-tauri-drag-region className="ext-terminal-head">
                <div data-tauri-drag-region className="console-session-pill">
                  <span data-tauri-drag-region className="csp-title">{session.title}</span>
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
                  <span data-tauri-drag-region className="ext-tpl-title">{t('auto.template.listTitle')}</span>
                  <span data-tauri-drag-region className="ext-tpl-subtitle">{t('auto.template.listSubTitle')}</span>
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
                  <div className="ext-empty-card">{t('auto.template.empty')}</div>
                ) : (
                  agentTemplates.map((tpl) => {
                    const tool = tools.find((item) => item.id === tpl.cli_id);
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        className="ext-tpl-card"
                        onClick={() => void launchTerminal(tpl)}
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

        {/* Right Pane: Automation Rules & Deliverables */}
        <section className="ext-pane-right">
          <div className="ext-pane-stage">
            <div data-tauri-drag-region className="ext-topbar auto-topbar">
              <div className="auto-title-group" data-tauri-drag-region title={t('auto.subtitle')}>
                <span className="auto-heading">{t('auto.title')}</span>
                <span className="auto-count-pill">{rules.length}</span>
              </div>
              <div className="auto-topbar-actions">
                <button
                  type="button"
                  className={`auto-btn ${overview?.global_paused ? 'auto-btn-amber' : ''}`}
                  onClick={() => void handleToggleGlobalPaused()}
                >
                  {overview?.global_paused ? (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M8 5v14l11-7z" />
                    </svg>
                  ) : (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <rect x="6" y="5" width="4" height="14" rx="1" />
                      <rect x="14" y="5" width="4" height="14" rx="1" />
                    </svg>
                  )}
                  <span>{overview?.global_paused ? t('auto.globalResume') : t('auto.globalPause')}</span>
                </button>
                <button
                  type="button"
                  className="auto-btn"
                  onClick={() => void handleAiCreate()}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 17l6-6-6-6" />
                    <path d="M12 19h8" />
                  </svg>
                  <span>{t('auto.btn.aiCreate')}</span>
                </button>
                <button
                  type="button"
                  className="ext-btn-primary"
                  onClick={openCreateModal}
                >
                  {t('auto.btn.new')}
                </button>
                <button
                  type="button"
                  className="auto-icon-btn auto-icon-btn-md"
                  title={t('console.reload')}
                  aria-label={t('console.reload')}
                  onClick={() => void loadOverview(true)}
                  disabled={loading}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <path d="M21 3v6h-6" />
                  </svg>
                </button>
              </div>
            </div>

            <div className="auto-body">
              {overview?.global_paused && (
                <div className="auto-banner">{t('auto.globalPausedBanner')}</div>
              )}

              {rules.length === 0 ? (
                <div className="auto-empty-state">
                  <div className="auto-empty-title">{t('auto.empty.title')}</div>
                  <div className="auto-empty-desc">{t('auto.empty.desc')}</div>
                  <div className="auto-example-box">
                    <span className="auto-example-text">{t('auto.empty.example')}</span>
                    <button
                      type="button"
                      className="auto-btn auto-btn-xs"
                      onClick={() => void handleCopyExample()}
                    >
                      {t('auto.btn.copyPrompt')}
                    </button>
                  </div>
                  <div className="auto-empty-actions">
                    <button
                      type="button"
                      className="ext-btn-primary"
                      onClick={() => void handleAiCreate()}
                    >
                      {t('auto.btn.aiCreate')}
                    </button>
                    <button
                      type="button"
                      className="auto-btn"
                      onClick={openCreateModal}
                    >
                      {t('auto.btn.new')}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="auto-list">
                  {rules.map((rule) => {
                    const lastStatus = rule.is_running
                      ? 'running'
                      : rule.last_run?.status ?? 'never';
                    const durationText = rule.last_run?.duration_ms != null
                      ? formatDuration(rule.last_run.duration_ms)
                      : null;
                    const cardToneClass = rule.is_running
                      ? 'is-running'
                      : !rule.enabled
                        ? 'is-paused'
                        : lastStatus === 'failed' || lastStatus === 'timeout' || lastStatus === 'blocked'
                          ? 'is-attention'
                          : 'is-healthy';
                    const dragOverClass =
                      dragOverState?.id === rule.id && dragRuleId !== rule.id
                        ? `is-drag-over-${dragOverState.position}`
                        : '';
                    return (
                      <article
                        key={rule.id}
                        className={`auto-card ${cardToneClass} ${dragRuleId === rule.id ? 'is-dragging' : ''} ${dragOverClass}`}
                        draggable
                        onDragStart={(e) => handleRuleDragStart(e, rule.id)}
                        onDragOver={(e) => handleRuleDragOver(e, rule.id)}
                        onDragLeave={(e) => handleRuleDragLeave(e, rule.id)}
                        onDrop={(e) => void handleRuleDrop(e, rule.id)}
                        onDragEnd={handleRuleDragEnd}
                      >
                        <span
                          className="auto-card-grip"
                          title={t('auto.btn.dragSort')}
                          aria-label={t('auto.btn.dragSort')}
                        >
                          <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor" aria-hidden="true">
                            <circle cx="2.5" cy="2.5" r="1.25" />
                            <circle cx="7.5" cy="2.5" r="1.25" />
                            <circle cx="2.5" cy="7" r="1.25" />
                            <circle cx="7.5" cy="7" r="1.25" />
                            <circle cx="2.5" cy="11.5" r="1.25" />
                            <circle cx="7.5" cy="11.5" r="1.25" />
                          </svg>
                        </span>

                        <div className="auto-card-main">
                          <div className="auto-card-head">
                            <div className="auto-card-title-row">
                              <span className="auto-card-name">{rule.name}</span>
                              <span className={`auto-state-dot-wrap ${rule.enabled ? 'is-enabled' : ''}`}>
                                <span className="auto-state-dot" aria-hidden="true" />
                                <span>{rule.enabled ? t('auto.status.enabled') : t('auto.status.paused')}</span>
                              </span>
                            </div>
                            <div className="auto-card-actions">
                              <div className="auto-card-actions-primary">
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={rule.enabled}
                                  aria-label={rule.enabled ? t('auto.btn.pause') : t('auto.btn.enable')}
                                  title={rule.enabled ? t('auto.btn.pause') : t('auto.btn.enable')}
                                  className={`auto-switch ${rule.enabled ? 'is-on' : ''}`}
                                  onClick={() => void handleToggleRule(rule)}
                                >
                                  <span className="auto-switch-thumb" />
                                </button>
                                {rule.is_running ? (
                                  <button
                                    type="button"
                                    className="auto-btn auto-btn-xs auto-btn-running"
                                    onClick={() => void handleCancelRun(rule)}
                                  >
                                    <svg width="9" height="9" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                                      <rect x="2" y="2" width="8" height="8" rx="1.5" />
                                    </svg>
                                    <span>{t('auto.btn.cancelRun')}</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="auto-btn auto-btn-xs auto-btn-soft"
                                    onClick={() => void handleRunNow(rule)}
                                  >
                                    <svg width="9" height="9" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
                                      <path d="M3 1.8l7 4.2-7 4.2z" />
                                    </svg>
                                    <span>{t('auto.btn.runNow')}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="auto-btn auto-btn-xs auto-btn-ghost"
                                  onClick={() => void openDrawer(rule)}
                                >
                                  {t('auto.btn.artifact')}
                                </button>
                              </div>
                              <div className={`auto-card-actions-secondary ${armedDelete === rule.id ? 'is-armed' : ''}`}>
                                <button
                                  type="button"
                                  className="auto-icon-btn"
                                  title={t('auto.btn.edit')}
                                  aria-label={t('auto.btn.edit')}
                                  onClick={() => openEditModal(rule)}
                                >
                                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                    <path d="M12 20h9" />
                                    <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4z" />
                                  </svg>
                                </button>
                                {armedDelete === rule.id ? (
                                  <button
                                    type="button"
                                    className="auto-btn auto-btn-xs auto-btn-danger"
                                    onClick={() => void handleDeleteRule(rule)}
                                  >
                                    {t('auto.btn.confirmDelete')}
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="auto-icon-btn auto-icon-btn-danger"
                                    title={t('auto.btn.delete')}
                                    aria-label={t('auto.btn.delete')}
                                    onClick={() => void handleDeleteRule(rule)}
                                  >
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                      <path d="M3 6h18" />
                                      <path d="M8 6V4h8v2" />
                                      <path d="M19 6l-1 14H6L5 6" />
                                    </svg>
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="auto-meta-row">
                            <span className="auto-meta-item">
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                              </svg>
                              <span>{rule.project_name ?? rule.project_id}</span>
                            </span>
                            <span className="auto-meta-sep" aria-hidden="true">·</span>
                            <span className="auto-meta-item auto-meta-template">
                              <AgentIcon
                                command={rule.cli_name ?? undefined}
                                cliPath={rule.cli_path ?? undefined}
                                name={rule.template_name ?? undefined}
                                size={12}
                              />
                              <span>{rule.template_name ?? rule.template_id}</span>
                            </span>
                            <span className="auto-meta-sep" aria-hidden="true">·</span>
                            <span className="auto-meta-mode">
                              {t(`auto.mode.${rule.mode}`)}
                            </span>
                            <span className="auto-meta-sep" aria-hidden="true">·</span>
                            <span className="auto-meta-item" title={rule.cron}>
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <circle cx="12" cy="12" r="9" />
                                <path d="M12 7v5l3 2" />
                              </svg>
                              <span>{describeSchedule(rule.cron, t)} ({rule.timezone})</span>
                            </span>
                          </div>

                          <div className="auto-stats-row">
                            <div className="auto-stats-left">
                              <span className="auto-stat-item">
                                {t('auto.nextRun')}: {formatDateTime(rule.next_run_at)}
                              </span>
                              <span className="auto-meta-sep" aria-hidden="true">·</span>
                              <span
                                className="auto-stat-item"
                                title={t('auto.runCountRetainedHint', { limit: rule.retain_runs })}
                              >
                                {t('auto.runCount', { n: rule.run_count ?? (rule.last_run ? 1 : 0) })}
                              </span>
                            </div>
                            {rule.last_run || rule.is_running ? (
                              <button
                                type="button"
                                className="auto-last-run-btn"
                                onClick={() => void openDrawer(rule)}
                              >
                                <span className="auto-last-run-label">{t('auto.lastRun')}</span>
                                <span className={statusBadgeClass(lastStatus)}>
                                  {t(`auto.status.${lastStatus}`)}
                                </span>
                                {rule.last_run && (
                                  <span className="auto-last-run-time">
                                    {formatDateTime(rule.last_run.started_at)}
                                    {durationText ? ` · ${durationText}` : ''}
                                  </span>
                                )}
                                {rule.last_run?.has_artifact && (
                                  <span className="auto-pill auto-pill-accent">{t('auto.artifactBadge')}</span>
                                )}
                                <svg width="11" height="11" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="auto-last-run-chevron">
                                  <path d="M4.5 2.5L8 6l-3.5 3.5" />
                                </svg>
                              </button>
                            ) : (
                              <span className="auto-stat-item auto-stat-muted">
                                {t('auto.lastRun')}: {t('auto.status.never')}
                              </span>
                            )}
                          </div>

                          {rule.config_error && (
                            <div className="auto-inline-error">{rule.config_error}</div>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Create / Edit Rule Modal (opaque solid background, no large shadow) */}
      {modalOpen && (
        <div className="auto-overlay" onClick={() => setModalOpen(false)}>
          <form
            className="auto-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => void handleSaveRule(e)}
          >
            <div className="auto-modal-header">
              <h3>{form.id ? t('auto.modal.editTitle') : t('auto.modal.createTitle')}</h3>
              <button
                type="button"
                className="auto-btn auto-btn-xs"
                onClick={() => setModalOpen(false)}
              >
                {t('auto.modal.cancel')}
              </button>
            </div>

            <div className="auto-modal-body">
              <div className="auto-field">
                <label>{t('auto.field.name')}</label>
                <input
                  className="input"
                  value={form.name}
                  placeholder={t('auto.field.namePlaceholder')}
                  onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                  required
                />
              </div>

              <div className="auto-field">
                <label>{t('auto.field.description')}</label>
                <input
                  className="input"
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                />
              </div>

              <div className="auto-grid-2">
                <div className="auto-field">
                  <label>{t('auto.field.project')}</label>
                  <select
                    className="input"
                    value={form.project_id}
                    onChange={(e) => setForm((f) => ({ ...f, project_id: e.target.value }))}
                  >
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </div>

                <div className="auto-field">
                  <label>{t('auto.field.template')}</label>
                  <select
                    className="input"
                    value={form.template_id}
                    onChange={(e) => setForm((f) => ({ ...f, template_id: e.target.value }))}
                  >
                    {templates.map((tpl) => {
                      const tool = tools.find((item) => item.id === tpl.cli_id);
                      return (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name}{tool ? ` (${tool.name})` : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>

              <div className="auto-field">
                <label>{t('auto.field.mode')}</label>
                <div className="auto-mode-group">
                  {(['agent_prompt', 'command'] as AutomationMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`ext-target-chip ${form.mode === m ? 'active' : ''}`}
                      onClick={() => setForm((f) => ({ ...f, mode: m }))}
                    >
                      {t(`auto.mode.${m}`)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="auto-field">
                <label>
                  {form.mode === 'agent_prompt'
                    ? t('auto.field.payloadPrompt')
                    : t('auto.field.payloadCommand')}
                </label>
                <textarea
                  className="input ext-mono-input auto-textarea"
                  value={form.payload}
                  onChange={(e) => setForm((f) => ({ ...f, payload: e.target.value }))}
                  required
                />
              </div>

              <div className="auto-field">
                <div className="auto-schedule-head">
                  <label>{t('auto.schedule.label')}</label>
                  <select
                    className="input auto-tz-select"
                    aria-label={t('auto.field.timezone')}
                    value={form.timezone}
                    onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))}
                  >
                    {TIMEZONE_OPTIONS.map((tz) => (
                      <option key={tz} value={tz}>{tz}</option>
                    ))}
                  </select>
                </div>

                <div className="auto-schedule-kinds">
                  {SCHEDULE_KINDS.map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className={`ext-target-chip ${form.schedule.kind === kind ? 'active' : ''}`}
                      onClick={() =>
                        setForm((f) => ({
                          ...f,
                          schedule: {
                            ...f.schedule,
                            kind,
                            customCron:
                              kind === 'custom'
                                ? scheduleToCron(f.schedule) || f.schedule.customCron
                                : f.schedule.customCron,
                          },
                        }))
                      }
                    >
                      {t(`auto.schedule.kind.${kind}`)}
                    </button>
                  ))}
                </div>

                <div className="auto-schedule-panel">
                  {form.schedule.kind === 'interval' && (
                    <div className="auto-schedule-inline">
                      <span className="auto-schedule-text">{t('auto.schedule.everyLabel')}</span>
                      <select
                        className="input auto-compact-input"
                        value={form.schedule.intervalValue}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            schedule: { ...f.schedule, intervalValue: Number(e.target.value) },
                          }))
                        }
                      >
                        {(form.schedule.intervalUnit === 'minute'
                          ? INTERVAL_MINUTE_OPTIONS
                          : INTERVAL_HOUR_OPTIONS
                        ).map((val) => (
                          <option key={val} value={val}>{val}</option>
                        ))}
                      </select>
                      <select
                        className="input auto-compact-input"
                        value={form.schedule.intervalUnit}
                        onChange={(e) => {
                          const unit = e.target.value as IntervalUnit;
                          setForm((f) => ({
                            ...f,
                            schedule: {
                              ...f.schedule,
                              intervalUnit: unit,
                              intervalValue: unit === 'minute' ? 10 : 1,
                            },
                          }));
                        }}
                      >
                        <option value="minute">{t('auto.schedule.unit.minute')}</option>
                        <option value="hour">{t('auto.schedule.unit.hour')}</option>
                      </select>
                    </div>
                  )}

                  {(form.schedule.kind === 'daily' ||
                    form.schedule.kind === 'weekdays') && (
                    <div className="auto-schedule-inline">
                      <span className="auto-schedule-text">{t('auto.schedule.atTime')}</span>
                      <input
                        type="time"
                        className="input auto-compact-input"
                        value={form.schedule.time}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            schedule: { ...f.schedule, time: e.target.value },
                          }))
                        }
                      />
                    </div>
                  )}

                  {form.schedule.kind === 'weekly' && (
                    <div className="auto-schedule-stack">
                      <div className="auto-schedule-inline">
                        <span className="auto-schedule-text">{t('auto.schedule.selectDays')}</span>
                        <div className="auto-dow-row">
                          {WEEKDAY_ORDER.map((day) => {
                            const activeDay = form.schedule.weekdays.includes(day);
                            return (
                              <button
                                key={day}
                                type="button"
                                className={`auto-dow-chip ${activeDay ? 'active' : ''}`}
                                onClick={() =>
                                  setForm((f) => {
                                    const exists = f.schedule.weekdays.includes(day);
                                    const next = exists
                                      ? f.schedule.weekdays.filter((d) => d !== day)
                                      : [...f.schedule.weekdays, day];
                                    return {
                                      ...f,
                                      schedule: {
                                        ...f.schedule,
                                        weekdays: next.length > 0 ? WEEKDAY_ORDER.filter((d) => next.includes(d)) : [day],
                                      },
                                    };
                                  })
                                }
                              >
                                {t(`auto.schedule.dow.${day}`)}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div className="auto-schedule-inline">
                        <span className="auto-schedule-text">{t('auto.schedule.atTime')}</span>
                        <input
                          type="time"
                          className="input auto-compact-input"
                          value={form.schedule.time}
                          onChange={(e) =>
                            setForm((f) => ({
                              ...f,
                              schedule: { ...f.schedule, time: e.target.value },
                            }))
                          }
                        />
                      </div>
                    </div>
                  )}

                  {form.schedule.kind === 'monthly' && (
                    <div className="auto-schedule-inline">
                      <span className="auto-schedule-text">{t('auto.schedule.dayOfMonth')}</span>
                      <select
                        className="input auto-compact-input"
                        value={form.schedule.dayOfMonth}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            schedule: { ...f.schedule, dayOfMonth: Number(e.target.value) },
                          }))
                        }
                      >
                        {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                          <option key={day} value={day}>{day}</option>
                        ))}
                      </select>
                      <span className="auto-schedule-text">{t('auto.schedule.atTime')}</span>
                      <input
                        type="time"
                        className="input auto-compact-input"
                        value={form.schedule.time}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            schedule: { ...f.schedule, time: e.target.value },
                          }))
                        }
                      />
                    </div>
                  )}

                  {form.schedule.kind === 'custom' && (
                    <input
                      className="input ext-mono-input"
                      value={form.schedule.customCron}
                      placeholder={t('auto.schedule.customPlaceholder')}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          schedule: { ...f.schedule, customCron: e.target.value },
                        }))
                      }
                      required
                    />
                  )}

                  <div className="auto-schedule-preview">
                    <span>
                      {t('auto.schedule.preview')}: {describeSchedule(scheduleToCron(form.schedule), t)} ({form.timezone})
                    </span>
                    <span className="auto-mono-meta">{scheduleToCron(form.schedule)}</span>
                  </div>
                </div>
              </div>

              <div className="auto-grid-3">
                <div className="auto-field">
                  <label>{t('auto.field.timeout')}</label>
                  <input
                    type="number"
                    min={10}
                    max={86400}
                    className="input"
                    value={form.timeout_secs}
                    onChange={(e) => setForm((f) => ({ ...f, timeout_secs: Number(e.target.value) }))}
                  />
                </div>
                <div className="auto-field">
                  <label>{t('auto.field.conflict')}</label>
                  <select
                    className="input"
                    value={form.conflict_policy}
                    onChange={(e) => setForm((f) => ({ ...f, conflict_policy: e.target.value as ConflictPolicy }))}
                  >
                    <option value="skip">{t('auto.conflict.skip')}</option>
                    <option value="replace">{t('auto.conflict.replace')}</option>
                  </select>
                </div>
                <div className="auto-field">
                  <label>{t('auto.field.retain')}</label>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    className="input"
                    value={form.retain_runs}
                    onChange={(e) => setForm((f) => ({ ...f, retain_runs: Number(e.target.value) }))}
                  />
                </div>
              </div>

              <label className="ext-toggle-row">
                <span>{t('auto.field.notifySuccess')}</span>
                <input
                  type="checkbox"
                  checked={form.notify_on_success}
                  onChange={(e) => setForm((f) => ({ ...f, notify_on_success: e.target.checked }))}
                />
              </label>

              <label className="ext-toggle-row">
                <span>{t('auto.field.enabled')}</span>
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
                />
              </label>
            </div>

            <div className="auto-modal-footer">
              <button
                type="button"
                className="auto-btn"
                onClick={() => setModalOpen(false)}
              >
                {t('auto.modal.cancel')}
              </button>
              <button
                type="submit"
                className="ext-btn-primary"
                disabled={saving}
              >
                {t('auto.modal.save')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Deliverables & Run History Drawer (opaque solid background, no large shadow) */}
      {drawerRule && (
        <div className="auto-overlay auto-overlay-drawer" onClick={() => setDrawerRule(null)}>
          <aside className="auto-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="auto-drawer-header">
              <div style={{ minWidth: 0 }}>
                <div className="auto-drawer-title">{drawerRule.name}</div>
                <div className="auto-subheading">{t('auto.drawer.title')}</div>
              </div>
              <div className="auto-topbar-actions">
                <button
                  type="button"
                  className="auto-btn auto-btn-xs"
                  onClick={() => void handleRunNow(drawerRule)}
                >
                  {t('auto.btn.runNow')}
                </button>
                {selectedRunId && (
                  <button
                    type="button"
                    className="auto-btn auto-btn-xs"
                    onClick={() => void automationOpenRunDir(drawerRule.id, selectedRunId).catch((e) => toast.error(String(e)))}
                  >
                    {t('auto.btn.openDir')}
                  </button>
                )}
                <button
                  type="button"
                  className="auto-btn auto-btn-xs"
                  onClick={() => setDrawerRule(null)}
                >
                  {t('auto.modal.cancel')}
                </button>
              </div>
            </div>

            {drawerRule.resolved_preview && (
              <div className="auto-preview-box">
                <span className="auto-preview-label">{t('auto.drawer.previewLabel')}</span>
                <code className="auto-preview-code">{drawerRule.resolved_preview}</code>
              </div>
            )}

            <div className="auto-drawer-runs">
              {drawerRuns.length === 0 ? (
                <div className="auto-empty-inline">{t('auto.drawer.noRuns')}</div>
              ) : (
                drawerRuns.map((run) => (
                  <button
                    key={run.id}
                    type="button"
                    className={`auto-run-chip ${selectedRunId === run.id ? 'active' : ''}`}
                    onClick={() => void handleSelectRun(run.id)}
                  >
                    <span className={statusBadgeClass(run.status)}>
                      {t(`auto.status.${run.status}`)}
                    </span>
                    <span>{formatDateTime(run.started_at)}</span>
                    <span className="auto-run-dur">{formatDuration(run.duration_ms)}</span>
                  </button>
                ))
              )}
            </div>

            <div className="auto-drawer-tabs">
              <button
                type="button"
                className={`ext-target-chip ${drawerTab === 'result' ? 'active' : ''}`}
                onClick={() => setDrawerTab('result')}
              >
                {t('auto.drawer.tabResult')}
              </button>
              <button
                type="button"
                className={`ext-target-chip ${drawerTab === 'log' ? 'active' : ''}`}
                onClick={() => setDrawerTab('log')}
              >
                {t('auto.drawer.tabLog')}
              </button>
            </div>

            <div className="auto-drawer-content">
              {artifactLoading ? (
                <div className="auto-empty-inline">{t('console.loading')}</div>
              ) : drawerTab === 'result' ? (
                artifact?.result_md ? (
                  <>
                    {artifact.result_truncated && (
                      <div className="auto-inline-hint">{t('auto.drawer.truncated')}</div>
                    )}
                    <pre className="auto-pre">{artifact.result_md}</pre>
                  </>
                ) : (
                  <div className="auto-empty-inline">{t('auto.drawer.noArtifact')}</div>
                )
              ) : (
                <>
                  {artifact?.log_truncated && (
                    <div className="auto-inline-hint">{t('auto.drawer.truncated')}</div>
                  )}
                  <pre className="auto-pre">{artifact?.output_log || ''}</pre>
                </>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
