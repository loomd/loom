import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  abortRequestUiPlugin,
  cleanupUiPlugin,
  clearCookiesUiPlugin,
  downloadToFileUiPlugin,
  execUiPlugin,
  httpRequestUiPlugin,
  httpStreamUiPlugin,
  killProcessUiPlugin,
  kvDeleteUiPlugin,
  kvGetUiPlugin,
  kvKeysUiPlugin,
  kvSetUiPlugin,
  listProcessesUiPlugin,
  listUiPluginDir,
  listUiPlugins,
  openUiPluginDir,
  openUiPluginUrl,
  readUiPluginData,
  spawnUiPlugin,
  syncUiPluginWatches,
  writeUiPluginData,
} from '../api';
import { useOptionalI18n } from '../I18nContext';
import type {
  UiPluginDataChangedEvent,
  UiPluginDownloadOptions,
  UiPluginDownloadProgressEvent,
  UiPluginExecOptions,
  UiPluginHttpChunkEvent,
  UiPluginHttpOptions,
  UiPluginProcExitEvent,
  UiPluginProcOutputEvent,
  UiPluginSpawnOptions,
  UiPluginView,
  UiPluginsChangedEvent,
} from '../types';

const THEME_VAR_NAMES = [
  '--bg-base',
  '--bg-surface',
  '--bg-elevated',
  '--bg-hover',
  '--bg-card',
  '--bg-modal',
  '--border-subtle',
  '--border-mid',
  '--border-bright',
  '--text-primary',
  '--text-secondary',
  '--text-tertiary',
  '--accent',
  '--accent-purple',
  '--accent-green',
  '--font-family',
  '--radius-sm',
  '--radius-md',
];

function collectThemeVars(): Record<string, string> {
  // Theme overrides (body.theme-gray / body.theme-day) live on <body>, while
  // reading computed styles from document.body also inherits :root variables.
  const target = document.body ?? document.documentElement;
  const styles = getComputedStyle(target);
  const vars: Record<string, string> = {};
  for (const name of THEME_VAR_NAMES) {
    const val = styles.getPropertyValue(name).trim();
    if (val) vars[name] = val;
  }
  return vars;
}

function buildPluginUrl(
  pluginId: string,
  entry: string,
  nonce: number,
  projectId?: string | null,
): string {
  const encodedEntry = entry
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
  const encodedId = encodeURIComponent(pluginId);
  const isWindows =
    typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent);
  const origin = isWindows ? 'http://loom-plugin.localhost' : 'loom-plugin://localhost';
  const base = projectId
    ? `${origin}/__project/${encodeURIComponent(projectId)}/${encodedId}/${encodedEntry}`
    : `${origin}/${encodedId}/${encodedEntry}`;
  return `${base}?t=${nonce}`;
}

function matchesPluginScope(
  payloadProjectId: string | null | undefined,
  scopedProjectId: string | null,
): boolean {
  const a = payloadProjectId ?? null;
  return a === scopedProjectId;
}

const ALLOWED_PLUGIN_SHORTCUTS = new Set(['ctrl-w', 'ctrl-shift-w', 'ctrl-tab']);

interface BridgeRequestMessage {
  __loomPlugin: 1;
  type: 'request';
  id: string;
  pluginId: string;
  method: string;
  params?: Record<string, unknown>;
}

interface BridgeShortcutMessage {
  __loomPlugin: 1;
  type: 'shortcut';
  pluginId: string;
  shortcut: string;
}

interface BridgeFocusMessage {
  __loomPlugin: 1;
  type: 'focus';
  pluginId: string;
}

interface Props {
  pluginId: string;
  pluginScope?: 'global' | 'project';
  pluginProjectId?: string | null;
  projectRoot: string;
  theme?: string;
  active: boolean;
  onFocus?: () => void;
  onTitleChange?: (title: string) => void;
  onOpenEditorFile?: (filePath: string) => void;
}

export function UiPluginHost({
  pluginId,
  pluginScope,
  pluginProjectId,
  projectRoot,
  theme,
  active,
  onFocus,
  onTitleChange,
  onOpenEditorFile,
}: Props) {
  const scopedProjectId =
    pluginScope === 'project' && pluginProjectId ? pluginProjectId : null;
  const { t } = useOptionalI18n();
  const [plugin, setPlugin] = useState<UiPluginView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(1);
  const [copied, setCopied] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [hoveredAction, setHoveredAction] = useState<'reload' | 'openDir' | null>(null);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const pluginRef = useRef<UiPluginView | null>(null);
  const activeRef = useRef(active);
  const onFocusRef = useRef(onFocus);
  const onTitleChangeRef = useRef(onTitleChange);
  const tRef = useRef(t);

  useEffect(() => {
    pluginRef.current = plugin;
  }, [plugin]);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    onFocusRef.current = onFocus;
  }, [onFocus]);

  useEffect(() => {
    onTitleChangeRef.current = onTitleChange;
  }, [onTitleChange]);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const fetchPlugin = useCallback(async () => {
    try {
      const list = await listUiPlugins();
      const found =
        list.find(
          (p) =>
            p.id === pluginId &&
            (scopedProjectId
              ? p.scope === 'project' && p.projectId === scopedProjectId
              : p.scope !== 'project'),
        ) ?? null;
      setPlugin(found);
      setLoadError(found ? null : tRef.current('plugin.error.notFound', { id: pluginId }));
      if (found && onTitleChangeRef.current) {
        onTitleChangeRef.current(found.name);
      }
      syncUiPluginWatches().catch(() => {});
    } catch (err) {
      setLoadError(String(err));
    } finally {
      setLoading(false);
    }
  }, [pluginId, scopedProjectId]);

  useEffect(() => {
    let cancelled = false;
    listUiPlugins()
      .then((list) => {
        if (cancelled) return;
        const found =
          list.find(
            (p) =>
              p.id === pluginId &&
              (scopedProjectId
                ? p.scope === 'project' && p.projectId === scopedProjectId
                : p.scope !== 'project'),
          ) ?? null;
        setPlugin(found);
        setLoadError(found ? null : tRef.current('plugin.error.notFound', { id: pluginId }));
        if (found && onTitleChangeRef.current) {
          onTitleChangeRef.current(found.name);
        }
        syncUiPluginWatches().catch(() => {});
      })
      .catch((err) => {
        if (!cancelled) setLoadError(String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pluginId, scopedProjectId]);

  const postToIframe = useCallback((payload: Record<string, unknown>) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage({ __loomHost: 1, ...payload }, '*');
  }, []);

  // 主题变化实时推送给插件
  useEffect(() => {
    postToIframe({
      type: 'theme-changed',
      payload: {
        theme: theme || 'dark',
        vars: collectThemeVars(),
      },
    });
  }, [theme, postToIframe]);

  // 监听插件目录变更（manifest / 静态资源热重载 / 私有数据文件无感刷新）
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    listen<UiPluginsChangedEvent>('ui-plugins-changed', (ev) => {
      if (disposed) return;
      const payload = ev.payload;
      if (!payload) return;
      if (!matchesPluginScope(payload.projectId, scopedProjectId)) return;
      const hit =
        payload.pluginIds.length === 0 || payload.pluginIds.includes(pluginId);
      if (!hit) return;

      if (payload.manifestChanged) {
        fetchPlugin();
      }
      if (payload.assetChanged) {
        fetchPlugin().finally(() => {
          if (!disposed) setReloadNonce((n) => n + 1);
        });
      }
      if (payload.dataPaths.length > 0) {
        postToIframe({
          type: 'data-changed',
          payload: { paths: payload.dataPaths },
        });
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      })
      .catch(() => {});

    listen<UiPluginDataChangedEvent>('ui-plugin-data-changed', (ev) => {
      if (disposed) return;
      const payload = ev.payload;
      if (
        !payload ||
        !matchesPluginScope(payload.projectId, scopedProjectId) ||
        !payload.pluginIds.includes(pluginId)
      ) {
        return;
      }
      postToIframe({
        type: 'data-changed',
        payload: { paths: payload.paths },
      });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      })
      .catch(() => {});

    listen<UiPluginHttpChunkEvent>('ui-plugin-http-chunk', (ev) => {
      if (disposed) return;
      if (
        !ev.payload ||
        ev.payload.pluginId !== pluginId ||
        !matchesPluginScope(ev.payload.projectId, scopedProjectId)
      ) {
        return;
      }
      postToIframe({ type: 'http-chunk', payload: ev.payload });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      })
      .catch(() => {});

    listen<UiPluginDownloadProgressEvent>('ui-plugin-download-progress', (ev) => {
      if (disposed) return;
      if (
        !ev.payload ||
        ev.payload.pluginId !== pluginId ||
        !matchesPluginScope(ev.payload.projectId, scopedProjectId)
      ) {
        return;
      }
      postToIframe({ type: 'download-progress', payload: ev.payload });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      })
      .catch(() => {});

    listen<UiPluginProcOutputEvent>('ui-plugin-proc-output', (ev) => {
      if (disposed) return;
      if (
        !ev.payload ||
        ev.payload.pluginId !== pluginId ||
        !matchesPluginScope(ev.payload.projectId, scopedProjectId)
      ) {
        return;
      }
      postToIframe({ type: 'proc-output', payload: ev.payload });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      })
      .catch(() => {});

    listen<UiPluginProcExitEvent>('ui-plugin-proc-exit', (ev) => {
      if (disposed) return;
      if (
        !ev.payload ||
        ev.payload.pluginId !== pluginId ||
        !matchesPluginScope(ev.payload.projectId, scopedProjectId)
      ) {
        return;
      }
      postToIframe({ type: 'proc-exit', payload: ev.payload });
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      })
      .catch(() => {});

    return () => {
      disposed = true;
      for (const fn of unlisteners) fn();
    };
  }, [pluginId, scopedProjectId, fetchPlugin, postToIframe]);

  // 真正关闭 Tab（组件卸载）时自动清理该插件的活跃流、下载和后台进程（切 Tab 保活隐藏不触发）
  useEffect(() => {
    return () => {
      cleanupUiPlugin(pluginId, scopedProjectId).catch(() => {});
    };
  }, [pluginId, scopedProjectId]);

  // 监听沙箱 iframe 发来的 Bridge 请求（严格校验 event.source）
  useEffect(() => {
    const handleMessage = async (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const msg = ev.data as
        | BridgeRequestMessage
        | BridgeShortcutMessage
        | BridgeFocusMessage
        | undefined;
      if (!msg || msg.__loomPlugin !== 1) return;
      if (msg.pluginId !== pluginId) return;

      if (msg.type === 'focus') {
        if (activeRef.current) onFocusRef.current?.();
        return;
      }

      if (msg.type === 'shortcut') {
        if (
          activeRef.current &&
          typeof msg.shortcut === 'string' &&
          ALLOWED_PLUGIN_SHORTCUTS.has(msg.shortcut)
        ) {
          onFocusRef.current?.();
          window.dispatchEvent(
            new CustomEvent('loom-shortcut', { detail: msg.shortcut }),
          );
        }
        return;
      }

      if (msg.type !== 'request') return;

      const replyOk = (result: unknown) => {
        postToIframe({ type: 'response', id: msg.id, ok: true, result });
      };
      const replyErr = (err: unknown) => {
        postToIframe({
          type: 'response',
          id: msg.id,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      };

      const params = msg.params || {};
      try {
        switch (msg.method) {
          case 'getContext': {
            const p = pluginRef.current;
            replyOk({
              pluginId,
              scope: scopedProjectId ? 'project' : 'global',
              projectId: scopedProjectId,
              name: p?.name ?? pluginId,
              dirPath: p?.dirPath ?? '',
              entryPath: p?.entryPath ?? '',
              dataRoots: p?.dataRoots ?? [],
              projectIds: p?.projectIds ?? [],
              permissions: p?.permissions ?? [],
              projectRoot,
            });
            return;
          }
          case 'getTheme': {
            replyOk({
              theme: theme || 'dark',
              vars: collectThemeVars(),
            });
            return;
          }
          case 'readFile': {
            const filePath = String(params.path ?? '');
            const res = await readUiPluginData(pluginId, filePath, scopedProjectId);
            replyOk(res);
            return;
          }
          case 'writeFile': {
            const filePath = String(params.path ?? '');
            const content = String(params.content ?? '');
            const expectedMtimeMs =
              typeof params.expectedMtimeMs === 'number'
                ? params.expectedMtimeMs
                : null;
            const res = await writeUiPluginData(
              pluginId,
              filePath,
              content,
              expectedMtimeMs,
              scopedProjectId,
            );
            replyOk(res);
            return;
          }
          case 'listDir': {
            const dirPath =
              typeof params.path === 'string' && params.path.trim()
                ? params.path
                : null;
            const entries = await listUiPluginDir(pluginId, dirPath, scopedProjectId);
            replyOk({ entries });
            return;
          }
          case 'openInEditor': {
            const filePath = String(params.path ?? '');
            // 先经过后端作用域校验，防止越权打开任意文件
            const checked = await readUiPluginData(pluginId, filePath, scopedProjectId);
            if (onOpenEditorFile) {
              onOpenEditorFile(checked.path);
            }
            replyOk({ path: checked.path });
            return;
          }
          case 'openUrl': {
            const url = String(params.url ?? '');
            await openUiPluginUrl(pluginId, url, scopedProjectId);
            replyOk({ ok: true });
            return;
          }
          case 'kvGet': {
            const key = String(params.key ?? '');
            const value = await kvGetUiPlugin(pluginId, key, scopedProjectId);
            replyOk(value);
            return;
          }
          case 'kvSet': {
            const key = String(params.key ?? '');
            await kvSetUiPlugin(pluginId, key, params.value ?? null, scopedProjectId);
            replyOk({ ok: true });
            return;
          }
          case 'kvDelete': {
            const key = String(params.key ?? '');
            const removed = await kvDeleteUiPlugin(pluginId, key, scopedProjectId);
            replyOk(removed);
            return;
          }
          case 'kvKeys': {
            const keys = await kvKeysUiPlugin(pluginId, scopedProjectId);
            replyOk(keys);
            return;
          }
          case 'httpRequest': {
            const res = await httpRequestUiPlugin(
              pluginId,
              params as unknown as UiPluginHttpOptions,
              scopedProjectId,
            );
            replyOk(res);
            return;
          }
          case 'httpStream': {
            const res = await httpStreamUiPlugin(
              pluginId,
              params as unknown as UiPluginHttpOptions,
              scopedProjectId,
            );
            replyOk(res);
            return;
          }
          case 'downloadToFile': {
            const res = await downloadToFileUiPlugin(
              pluginId,
              params as unknown as UiPluginDownloadOptions,
              scopedProjectId,
            );
            replyOk(res);
            return;
          }
          case 'abortRequest': {
            const requestId = String(params.requestId ?? '');
            const aborted = await abortRequestUiPlugin(pluginId, requestId, scopedProjectId);
            replyOk(aborted);
            return;
          }
          case 'clearCookies': {
            const domain =
              typeof params.domain === 'string' && params.domain.trim()
                ? params.domain
                : null;
            const removed = await clearCookiesUiPlugin(pluginId, domain, scopedProjectId);
            replyOk(removed);
            return;
          }
          case 'exec': {
            const res = await execUiPlugin(
              pluginId,
              params as unknown as UiPluginExecOptions,
              scopedProjectId,
            );
            replyOk(res);
            return;
          }
          case 'spawn': {
            const res = await spawnUiPlugin(
              pluginId,
              params as unknown as UiPluginSpawnOptions,
              scopedProjectId,
            );
            replyOk(res);
            return;
          }
          case 'killProcess': {
            const procId = String(params.procId ?? '');
            const killed = await killProcessUiPlugin(pluginId, procId, scopedProjectId);
            replyOk(killed);
            return;
          }
          case 'listProcesses': {
            const list = await listProcessesUiPlugin(pluginId, scopedProjectId);
            replyOk(list);
            return;
          }
          default:
            replyErr(`Unsupported bridge method: ${msg.method}`);
        }
      } catch (err) {
        replyErr(err);
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [pluginId, scopedProjectId, projectRoot, theme, postToIframe, onOpenEditorFile]);

  const iframeSrc = useMemo(() => {
    if (!plugin || !plugin.entryExists || plugin.manifestError) return null;
    return buildPluginUrl(plugin.id, plugin.entry, reloadNonce, scopedProjectId);
  }, [plugin, reloadNonce, scopedProjectId]);

  const handleCopyPath = useCallback(() => {
    const dirPath = plugin?.dirPath;
    if (!dirPath) return;
    navigator.clipboard?.writeText(dirPath).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  }, [plugin]);

  const handleOpenDir = useCallback(() => {
    openUiPluginDir(pluginId, scopedProjectId).catch(() => {});
  }, [pluginId, scopedProjectId]);

  const handleManualReload = useCallback(() => {
    fetchPlugin().finally(() => setReloadNonce((n) => n + 1));
  }, [fetchPlugin]);

  return (
    <div
      style={{
        position: 'relative',
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        width: '100%',
        height: '100%',
        display: active ? 'flex' : 'none',
        flexDirection: 'column',
      }}
    >
      {loading ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-secondary)',
            fontSize: '0.88rem',
          }}
        >
          {t('spawn.loading')}
        </div>
      ) : loadError || plugin?.manifestError ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
        >
          <div
            style={{
              maxWidth: '520px',
              width: '100%',
              backgroundColor: 'var(--bg-elevated)',
              border: '1px solid var(--border-mid)',
              borderRadius: '10px',
              padding: '20px 22px',
              display: 'flex',
              flexDirection: 'column',
              gap: '12px',
            }}
          >
            <div style={{ color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.95rem' }}>
              {t('plugin.error.title')}
            </div>
            <div style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', lineHeight: 1.5, wordBreak: 'break-word' }}>
              {plugin?.manifestError || loadError}
            </div>
            <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
              <button
                type="button"
                onClick={handleManualReload}
                style={{
                  padding: '6px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-mid)',
                  backgroundColor: 'var(--bg-hover)',
                  color: 'var(--text-primary)',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                {t('plugin.action.reload')}
              </button>
              {plugin && (
                <button
                  type="button"
                  onClick={handleOpenDir}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '6px',
                    border: '1px solid var(--border-mid)',
                    backgroundColor: 'transparent',
                    color: 'var(--text-secondary)',
                    fontSize: '0.8rem',
                    cursor: 'pointer',
                  }}
                >
                  {t('plugin.action.openDir')}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : !plugin?.entryExists || !iframeSrc ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
        >
          <div
            style={{
              maxWidth: '540px',
              width: '100%',
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              borderRadius: '10px',
              padding: '24px 26px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            <div style={{ color: 'var(--text-primary)', fontWeight: 600, fontSize: '0.96rem' }}>
              {plugin?.name ?? pluginId}
            </div>
            <div style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', lineHeight: 1.6 }}>
              {t('plugin.empty.hint', { entry: plugin?.entry ?? 'index.html' })}
            </div>
            <div
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderRadius: '6px',
                padding: '9px 12px',
                fontFamily: 'var(--font-mono, monospace)',
                fontSize: '0.78rem',
                color: 'var(--text-primary)',
                wordBreak: 'break-all',
                userSelect: 'text',
              }}
            >
              {plugin?.entryPath}
            </div>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={handleCopyPath}
                style={{
                  padding: '6px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-mid)',
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                {copied ? t('plugin.action.copied') : t('plugin.action.copyDir')}
              </button>
              <button
                type="button"
                onClick={handleOpenDir}
                style={{
                  padding: '6px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-mid)',
                  backgroundColor: 'transparent',
                  color: 'var(--text-secondary)',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                {t('plugin.action.openDir')}
              </button>
              <button
                type="button"
                onClick={handleManualReload}
                style={{
                  padding: '6px 12px',
                  borderRadius: '6px',
                  border: '1px solid var(--border-mid)',
                  backgroundColor: 'transparent',
                  color: 'var(--text-secondary)',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                {t('plugin.action.reload')}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <iframe
            ref={iframeRef}
            title={plugin.name}
            sandbox="allow-scripts allow-forms allow-popups"
            src={iframeSrc}
            style={{
              display: 'block',
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              width: '100%',
              height: '100%',
              border: 'none',
            }}
          />
          <div
            data-testid="ui-plugin-corner-actions"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => {
              setHovered(false);
              setHoveredAction(null);
            }}
            onFocus={() => setHovered(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) {
                setHovered(false);
                setHoveredAction(null);
              }
            }}
            style={{
              position: 'absolute',
              right: 0,
              bottom: 0,
              zIndex: 10,
              padding: '10px',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <button
              type="button"
              onClick={handleManualReload}
              onMouseEnter={() => setHoveredAction('reload')}
              onMouseLeave={() => setHoveredAction(null)}
              title={t('plugin.action.reload')}
              aria-label={t('plugin.action.reload')}
              style={{
                width: '28px',
                height: '28px',
                padding: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '6px',
                border: `1px solid ${hoveredAction === 'reload' ? 'var(--border-bright)' : 'var(--border-mid)'}`,
                backgroundColor: 'var(--bg-modal, var(--bg-base))',
                color: hoveredAction === 'reload' ? 'var(--text-primary)' : 'var(--text-secondary)',
                cursor: 'pointer',
                opacity: hovered ? 0.96 : 0,
                pointerEvents: hovered ? 'auto' : 'none',
                transition: 'opacity 140ms ease, color 140ms ease, border-color 140ms ease',
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                <polyline points="21 3 21 9 15 9" />
              </svg>
            </button>
            <button
              type="button"
              onClick={handleOpenDir}
              onMouseEnter={() => setHoveredAction('openDir')}
              onMouseLeave={() => setHoveredAction(null)}
              title={t('plugin.action.openDir')}
              aria-label={t('plugin.action.openDir')}
              style={{
                width: '28px',
                height: '28px',
                padding: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '6px',
                border: `1px solid ${hoveredAction === 'openDir' ? 'var(--border-bright)' : 'var(--border-mid)'}`,
                backgroundColor: 'var(--bg-modal, var(--bg-base))',
                color: hoveredAction === 'openDir' ? 'var(--text-primary)' : 'var(--text-secondary)',
                cursor: 'pointer',
                opacity: hovered ? 0.96 : 0,
                pointerEvents: hovered ? 'auto' : 'none',
                transition: 'opacity 140ms ease, color 140ms ease, border-color 140ms ease',
              }}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
              </svg>
            </button>
          </div>
        </>
      )}
    </div>
  );
}
