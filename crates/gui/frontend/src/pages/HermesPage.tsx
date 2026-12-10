import React, { useState, useEffect, useRef, useCallback } from 'react';
import { getCurrentWindow } from "@tauri-apps/api/window";
import WindowControlButtons from '../components/WindowControlButtons';
import WorkspaceSelect from '../components/WorkspaceSelect';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Project } from '../types';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';

// ─── Types ──────────────────────────────────────────────

interface HermesConfig {
  app_id: string;
  app_secret: string;
  default_project_id: string;
  auto_start?: boolean;
}

interface HermesLogEntry {
  timestamp: string;
  direction: 'in' | 'out';
  user_name: string;
  chat_type: 'p2p' | 'group';
  summary: string;
}

interface HermesStatus {
  state: 'stopped' | 'connecting' | 'connected' | 'error';
  error_message?: string;
  log_entries: HermesLogEntry[];
  connected_since?: string;
}

// ─── Status styling ─────────────────────────────────────

type StatusTone = 'green' | 'blue' | 'amber' | 'gray' | 'red';

const STATUS_META: Record<string, { labelKey: string; dot: string; badge: string; tone: StatusTone }> = {
  connected: { labelKey: 'hermes.status.connected', dot: 'dot-green', badge: 'badge-emerald', tone: 'green' },
  connecting: { labelKey: 'hermes.status.connecting', dot: 'dot-blue', badge: 'badge-blue', tone: 'blue' },
  error: { labelKey: 'hermes.status.error', dot: 'dot-amber', badge: 'badge-amber', tone: 'red' },
  stopped: { labelKey: 'hermes.status.stopped', dot: 'dot-gray', badge: 'badge-gray', tone: 'gray' },
};

const getStatusMeta = (state?: string) => STATUS_META[state ?? 'stopped'] ?? STATUS_META.stopped;

// ─── API wrappers ───────────────────────────────────────

const getHermesConfig = (): Promise<HermesConfig> =>
  invoke('get_hermes_config');

const saveHermesConfig = (config: HermesConfig): Promise<void> =>
  invoke('save_hermes_config', { config });

const startHermesService = (appId: string, appSecret: string, projectPath: string): Promise<void> =>
  invoke('start_hermes_service', { appId, appSecret, projectPath });

const stopHermesService = (): Promise<void> =>
  invoke('stop_hermes_service');

const getHermesStatus = (): Promise<HermesStatus> =>
  invoke('get_hermes_status');

// ─── Component ──────────────────────────────────────────

interface HermesPageProps {
  projects: Project[];
  active?: boolean;
  defaultProjectId?: string;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
}

export default function HermesPage({
  projects,
  active,
  defaultProjectId,
  isSidebarCollapsed,
  onToggleSidebar,
}: HermesPageProps) {
  const toast = useToast();
  const { t } = useI18n();

  // ─── Config state ───────────────────────────────────
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const [selectedWorkspace, setSelectedWorkspace] = useState('');

  // 默认/兜底的工作区路径：优先使用传入的 defaultProjectId，其次取项目列表首项
  const fallbackWorkspace =
    projects.find((p) => p.id === defaultProjectId)?.root_path ??
    (projects.length > 0 ? projects[0].root_path : '');
  const resolvedProject = projects.find(
    (p) => p.root_path === selectedWorkspace || p.id === selectedWorkspace
  );
  const activeWorkspace = resolvedProject?.root_path || selectedWorkspace || fallbackWorkspace;

  // ─── Service state ──────────────────────────────────
  const [status, setStatus] = useState<HermesStatus>({ state: 'stopped', log_entries: [] });
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const logContainerRef = useRef<HTMLDivElement>(null);

  // Load config on mount
  useEffect(() => {
    getHermesConfig()
      .then((cfg) => {
        setAppId(cfg.app_id || '');
        setAppSecret(cfg.app_secret || '');
        if (cfg.default_project_id) {
          const matched = projects.find(
            (p) => p.root_path === cfg.default_project_id || p.id === cfg.default_project_id
          );
          setSelectedWorkspace(matched ? matched.root_path : cfg.default_project_id);
        } else if (defaultProjectId) {
          const matched = projects.find((p) => p.id === defaultProjectId);
          if (matched) {
            setSelectedWorkspace(matched.root_path);
          }
        }
      })
      .catch(() => {});
  }, [defaultProjectId, projects]);

  // Poll status while active
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const poll = () => {
      if (cancelled) return;
      getHermesStatus()
        .then((s) => { if (!cancelled) setStatus(s); })
        .catch(() => {});
    };
    poll();
    const interval = setInterval(poll, 2000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [active]);

  // Listen for real-time status events from backend
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    listen<HermesStatus>('hermes-status-update', (e) => {
      setStatus(e.payload);
    }).then((fn) => { unlisten = fn; });
    return () => { unlisten?.(); };
  }, []);

  // Auto-scroll log
  useEffect(() => {
    if (logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [status.log_entries]);

  // ─── Handlers ───────────────────────────────────────

  const handleSaveConfig = useCallback(async () => {
    const proj = projects.find((p) => p.root_path === activeWorkspace || p.id === activeWorkspace);
    try {
      await saveHermesConfig({
        app_id: appId,
        app_secret: appSecret,
        default_project_id: proj?.id || activeWorkspace,
      });
      toast.success(t('hermes.toast.saved'));
    } catch (err) {
      toast.error(t('hermes.toast.saveFailed', { error: String(err) }));
    }
  }, [appId, appSecret, activeWorkspace, projects, toast, t]);

  const handleStart = useCallback(async () => {
    if (!appId || !appSecret) {
      toast.error(t('hermes.toast.credentialsRequired'));
      return;
    }
    const proj = projects.find((p) => p.root_path === activeWorkspace || p.id === activeWorkspace);
    const projectPath = proj?.root_path || activeWorkspace;
    if (!projectPath) {
      toast.error(t('hermes.toast.workspaceRequired'));
      return;
    }

    setStarting(true);
    setStatus((prev) => ({
      ...prev,
      state: 'connecting',
      error_message: undefined,
    }));

    try {
      // Save config before starting
      await saveHermesConfig({
        app_id: appId,
        app_secret: appSecret,
        default_project_id: proj?.id || projectPath,
      });
      await startHermesService(appId, appSecret, projectPath);
      toast.success(t('hermes.toast.started'));
    } catch (err) {
      setStatus((prev) => ({
        ...prev,
        state: 'error',
        error_message: String(err),
      }));
      toast.error(t('hermes.toast.startFailed', { error: String(err) }));
    } finally {
      setStarting(false);
    }
  }, [appId, appSecret, activeWorkspace, projects, toast, t]);

  const handleStop = useCallback(async () => {
    setStopping(true);
    try {
      await stopHermesService();
      setStatus((prev) => ({
        ...prev,
        state: 'stopped',
        error_message: undefined,
      }));
      toast.success(t('hermes.toast.stopped'));
    } catch (err) {
      toast.error(t('hermes.toast.stopFailed', { error: String(err) }));
    } finally {
      setStopping(false);
    }
  }, [toast, t]);

  const isRunning = status.state === 'connecting' || status.state === 'connected';
  const meta = getStatusMeta(status.state);

  return (
    <div className="hermes-page">
      {/* 顶部窗口拖拽栏：左侧为侧边栏折叠开关，右侧为窗口控制按钮（与远程连接页一致） */}
      <div className="remote-topbar" data-tauri-drag-region>
        <div className="remote-topbar-left">
          {onToggleSidebar && (
            <button
              onClick={onToggleSidebar}
              className="sidebar-toggle-mini-btn"
              title={isSidebarCollapsed ? t('proj.sidebar.expand') : t('proj.sidebar.collapse')}
              style={{ marginLeft: '0px', marginRight: '0px' }}
            >
              {isSidebarCollapsed ? "▶" : "◀"}
            </button>
          )}
        </div>
        <div className="remote-topbar-right">
          <WindowControlButtons />
        </div>
      </div>

      {/* 主体 */}
      <div className="hermes-body">
        {/* 标题区：左侧标题块 + 右侧状态徽章（与远程连接页同构） */}
        <div className="remote-title-row" data-tauri-drag-region>
          <div className="remote-header-text">
            <h1
              className="remote-title hermes-gradient-title"
              data-tauri-drag-region
              onMouseDown={(e) => {
                if (e.button === 0) {
                  getCurrentWindow().startDragging();
                }
              }}
            >
              Hermes
            </h1>
            <p className="remote-subtitle" data-tauri-drag-region>
              {t('hermes.subtitle')}
            </p>
          </div>
          <div className="remote-header-badges">
            <span className={`badge ${meta.badge}`}>
              <span className={`dot ${meta.dot}`} />
              {t(meta.labelKey)}
            </span>
          </div>
        </div>

        {/* 主内容区域 */}
        <div className="hermes-main">
          {/* 卡片 1: 凭证与工作区配置 */}
          <section className="card remote-card">
            <div className="remote-card-head">
              <div className="remote-card-heading">
                <h2 className="remote-card-title">{t('hermes.card.credentialsTitle')}</h2>
                <p className="remote-card-desc">
                  {t('hermes.card.credentialsDesc')}
                </p>
              </div>
            </div>

            <div className="remote-form-grid">
              <div className="remote-field">
                <label className="form-label">{t('hermes.field.appId')}</label>
                <input
                  type="text"
                  className="input"
                  value={appId}
                  onChange={(e) => setAppId(e.target.value)}
                  placeholder={t('hermes.placeholder.appId')}
                  disabled={isRunning}
                  spellCheck={false}
                />
              </div>
              <div className="remote-field">
                <label className="form-label">{t('hermes.field.appSecret')}</label>
                <div className="remote-inline">
                  <input
                    type={showSecret ? 'text' : 'password'}
                    className="input"
                    value={appSecret}
                    onChange={(e) => setAppSecret(e.target.value)}
                    placeholder={t('hermes.placeholder.appSecret')}
                    disabled={isRunning}
                    spellCheck={false}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setShowSecret(!showSecret)}
                  >
                    {showSecret ? t('hermes.btn.hide') : t('hermes.btn.show')}
                  </button>
                </div>
              </div>
            </div>

            <div className="remote-field">
              <label className="form-label">{t('hermes.field.workspace')}</label>
              <WorkspaceSelect
                projects={projects}
                value={activeWorkspace}
                onChange={setSelectedWorkspace}
                disabled={isRunning}
                placeholder={projects.length === 0 ? t('hermes.field.noProjects') : t('ws.select.placeholder')}
              />
              <span className="remote-hint">{t('hermes.field.workspaceHint')}</span>
            </div>

            <div className="remote-actions">
              <div className="remote-hint">
                {status.error_message && (
                  <span className="danger">{status.error_message}</span>
                )}
              </div>
              <div className="remote-actions-buttons">
                {!isRunning ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={handleSaveConfig}
                      disabled={isRunning}
                    >
                      {t('hermes.btn.saveOnly')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={handleStart}
                      disabled={starting || !appId || !appSecret || !activeWorkspace}
                    >
                      {starting ? t('hermes.btn.starting') : t('hermes.btn.start')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={handleStop}
                    disabled={stopping}
                  >
                    {stopping ? t('hermes.btn.stopping') : t('hermes.btn.stop')}
                  </button>
                )}
              </div>
            </div>
          </section>

          {/* 卡片 2: 消息日志 */}
          <section className="card remote-card">
            <div className="remote-card-head">
              <div className="remote-card-heading">
                <h2 className="remote-card-title">{t('hermes.card.logsTitle')}</h2>
                <p className="remote-card-desc">
                  {t('hermes.card.logsDesc')}
                </p>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  invoke('open_hermes_audit_dir').catch(() => {
                    toast.error(t('hermes.toast.openAuditFailed'));
                  });
                }}
              >
                {t('hermes.btn.openAuditDir')}
              </button>
            </div>

            <div ref={logContainerRef} className="hermes-log-box">
              {status.log_entries.length === 0 ? (
                <div style={{ color: 'var(--text-tertiary)', padding: '24px 0', textAlign: 'center', fontStyle: 'italic' }}>
                  {t('hermes.logs.empty')}
                </div>
              ) : (
                status.log_entries.map((entry, i) => (
                  <div key={i} className={`hermes-log-item ${entry.direction}`}>
                    <span className="hermes-log-time">{entry.timestamp}</span>
                    <span className={`hermes-log-dir ${entry.direction}`}>
                      {entry.direction === 'in' ? '← IN' : '→ OUT'}
                    </span>
                    <span className="hermes-log-sender">
                      [{entry.chat_type === 'group' ? t('hermes.chatType.group') : t('hermes.chatType.p2p')}] {entry.user_name}
                    </span>
                    <span className="hermes-log-summary">{entry.summary}</span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>

        {/* 右侧辅助栏：状态信息与操作指引（与远程连接页布局一致） */}
        <aside className="hermes-side">
          <section className="card remote-card">
            <div className="remote-card-head">
              <div className="remote-card-heading">
                <h2 className="remote-card-title">{t('hermes.card.statusTitle')}</h2>
              </div>
            </div>
            <ul className="remote-status-list">
              <li>
                <span className="remote-status-label">{t('hermes.status.serviceLabel')}</span>
                <span className="remote-status-value">
                  <span className={`badge ${meta.badge}`}>
                    <span className={`dot ${meta.dot}`} />
                    {t(meta.labelKey)}
                  </span>
                </span>
              </li>
              <li>
                <span className="remote-status-label">{t('hermes.status.uptimeLabel')}</span>
                <span className="remote-status-value">
                  {status.connected_since && status.state === 'connected' ? status.connected_since : '--'}
                </span>
              </li>
              <li>
                <span className="remote-status-label">{t('hermes.status.countLabel')}</span>
                <span className="remote-status-value">
                  {t('hermes.status.countValue', { count: status.log_entries.length })}
                </span>
              </li>
            </ul>
          </section>

          <section className="card remote-card">
            <div className="remote-card-head">
              <div className="remote-card-heading">
                <h2 className="remote-card-title">{t('hermes.card.guideTitle')}</h2>
              </div>
            </div>
            <ol className="remote-guide">
              <li>{t('hermes.guide.step1')}</li>
              <li>{t('hermes.guide.step2')}</li>
              <li>{t('hermes.guide.step3')}</li>
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}
