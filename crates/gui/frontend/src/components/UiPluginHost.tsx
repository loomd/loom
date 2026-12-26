import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  listUiPluginDir,
  listUiPlugins,
  openUiPluginDir,
  readUiPluginData,
  syncUiPluginWatches,
  writeUiPluginData,
} from '../api';
import { useOptionalI18n } from '../I18nContext';
import type {
  UiPluginDataChangedEvent,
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
  const styles = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};
  for (const name of THEME_VAR_NAMES) {
    const val = styles.getPropertyValue(name).trim();
    if (val) vars[name] = val;
  }
  return vars;
}

function buildPluginUrl(pluginId: string, entry: string, nonce: number): string {
  const encodedEntry = entry
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
  const encodedId = encodeURIComponent(pluginId);
  const isWindows =
    typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent);
  const base = isWindows
    ? `http://loom-plugin.localhost/${encodedId}/${encodedEntry}`
    : `loom-plugin://localhost/${encodedId}/${encodedEntry}`;
  return `${base}?t=${nonce}`;
}

interface BridgeRequestMessage {
  __loomPlugin: 1;
  type: 'request';
  id: string;
  pluginId: string;
  method: string;
  params?: Record<string, unknown>;
}

interface Props {
  pluginId: string;
  projectRoot: string;
  theme?: string;
  active: boolean;
  onTitleChange?: (title: string) => void;
  onOpenEditorFile?: (filePath: string) => void;
}

export function UiPluginHost({
  pluginId,
  projectRoot,
  theme,
  active,
  onTitleChange,
  onOpenEditorFile,
}: Props) {
  const { t } = useOptionalI18n();
  const [plugin, setPlugin] = useState<UiPluginView | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(1);
  const [copied, setCopied] = useState(false);
  const [hovered, setHovered] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const pluginRef = useRef<UiPluginView | null>(null);
  const onTitleChangeRef = useRef(onTitleChange);
  const tRef = useRef(t);

  useEffect(() => {
    pluginRef.current = plugin;
  }, [plugin]);

  useEffect(() => {
    onTitleChangeRef.current = onTitleChange;
  }, [onTitleChange]);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const fetchPlugin = useCallback(async () => {
    try {
      const list = await listUiPlugins();
      const found = list.find((p) => p.id === pluginId) ?? null;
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
  }, [pluginId]);

  useEffect(() => {
    let cancelled = false;
    listUiPlugins()
      .then((list) => {
        if (cancelled) return;
        const found = list.find((p) => p.id === pluginId) ?? null;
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
  }, [pluginId]);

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
      if (!payload || !payload.pluginIds.includes(pluginId)) return;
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

    return () => {
      disposed = true;
      for (const fn of unlisteners) fn();
    };
  }, [pluginId, fetchPlugin, postToIframe]);

  // 监听沙箱 iframe 发来的 Bridge 请求（严格校验 event.source）
  useEffect(() => {
    const handleMessage = async (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const msg = ev.data as BridgeRequestMessage | undefined;
      if (!msg || msg.__loomPlugin !== 1 || msg.type !== 'request') return;
      if (msg.pluginId !== pluginId) return;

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
              name: p?.name ?? pluginId,
              dirPath: p?.dirPath ?? '',
              entryPath: p?.entryPath ?? '',
              dataRoots: p?.dataRoots ?? [],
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
            const res = await readUiPluginData(pluginId, filePath);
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
            );
            replyOk(res);
            return;
          }
          case 'listDir': {
            const dirPath =
              typeof params.path === 'string' && params.path.trim()
                ? params.path
                : null;
            const entries = await listUiPluginDir(pluginId, dirPath);
            replyOk({ entries });
            return;
          }
          case 'openInEditor': {
            const filePath = String(params.path ?? '');
            // 先经过后端作用域校验，防止越权打开任意文件
            const checked = await readUiPluginData(pluginId, filePath);
            if (onOpenEditorFile) {
              onOpenEditorFile(checked.path);
            }
            replyOk({ path: checked.path });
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
  }, [pluginId, projectRoot, theme, postToIframe, onOpenEditorFile]);

  const iframeSrc = useMemo(() => {
    if (!plugin || !plugin.entryExists || plugin.manifestError) return null;
    return buildPluginUrl(plugin.id, plugin.entry, reloadNonce);
  }, [plugin, reloadNonce]);

  const handleCopyPath = useCallback(() => {
    const dirPath = plugin?.dirPath;
    if (!dirPath) return;
    navigator.clipboard?.writeText(dirPath).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }).catch(() => {});
  }, [plugin]);

  const handleOpenDir = useCallback(() => {
    openUiPluginDir(pluginId).catch(() => {});
  }, [pluginId]);

  const handleManualReload = useCallback(() => {
    fetchPlugin().finally(() => setReloadNonce((n) => n + 1));
  }, [fetchPlugin]);

  return (
    <div
      style={{
        position: 'relative',
        flex: 1,
        minHeight: 0,
        width: '100%',
        height: '100%',
        display: active ? 'flex' : 'none',
        flexDirection: 'column',
        backgroundColor: 'var(--bg-base)',
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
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
            sandbox="allow-scripts"
            src={iframeSrc}
            style={{
              flex: 1,
              width: '100%',
              height: '100%',
              border: 'none',
              backgroundColor: 'var(--bg-base)',
            }}
          />
          <div
            style={{
              position: 'absolute',
              top: '8px',
              right: '10px',
              display: 'flex',
              gap: '4px',
              opacity: hovered ? 0.92 : 0,
              pointerEvents: hovered ? 'auto' : 'none',
              transition: 'opacity 140ms ease',
              backgroundColor: 'var(--bg-modal, var(--bg-base))',
              border: '1px solid var(--border-mid)',
              borderRadius: '6px',
              padding: '3px',
            }}
          >
            <button
              type="button"
              onClick={handleManualReload}
              title={t('plugin.action.reload')}
              style={{
                padding: '3px 7px',
                borderRadius: '4px',
                border: 'none',
                backgroundColor: 'transparent',
                color: 'var(--text-secondary)',
                fontSize: '0.72rem',
                cursor: 'pointer',
              }}
            >
              {t('plugin.action.reload')}
            </button>
            <button
              type="button"
              onClick={handleOpenDir}
              title={t('plugin.action.openDir')}
              style={{
                padding: '3px 7px',
                borderRadius: '4px',
                border: 'none',
                backgroundColor: 'transparent',
                color: 'var(--text-secondary)',
                fontSize: '0.72rem',
                cursor: 'pointer',
              }}
            >
              {t('plugin.action.openDir')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
