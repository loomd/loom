import React, { useState, useEffect, useRef, useCallback } from 'react';
import * as monaco from 'monaco-editor';
import Editor, { loader } from '@monaco-editor/react';
import { listen } from '@tauri-apps/api/event';
import { readTextFile, unwatchEditorFile, watchEditorFile, writeTextFile } from '../api';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';
import type { FileReadError } from '../types';
import '../monacoEnv';

loader.config({ monaco });

interface EditorFileChangedPayload {
  path: string;
  kind: 'modified' | 'removed';
}

function normalizeEditorPathKey(filePath: string): string {
  const stripped = filePath.replace(/^\\\\\?\\/, '');
  if (/^[a-zA-Z]:[/\\]/.test(stripped) || stripped.startsWith('\\\\')) {
    return stripped.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  }
  return stripped === '/' ? stripped : stripped.replace(/\/+$/, '');
}

interface FileEditorProps {
  filePath: string;
  onContentDirtyChange: (isDirty: boolean) => void;
  theme?: 'day' | 'gray';
  /** Whether this editor instance is currently visible/active (scopes global Ctrl+S). */
  active?: boolean;
  /** Incremented externally to force a re-read from disk */
  refreshKey?: number;
  /** Optional fallback content when the target file does not exist yet */
  defaultContentWhenMissing?: string;
  /** Optional callback fired right after the file is saved to disk */
  onSaved?: () => void;
}

let monacoGlassThemesRegistered = false;

const ensureMonacoGlassThemes = () => {
  if (monacoGlassThemesRegistered) return;
  if (typeof monaco?.editor?.defineTheme !== 'function') return;
  monaco.editor.defineTheme('loom-glass-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#00000000',
      'editorGutter.background': '#00000000',
      'minimap.background': '#00000000',
    },
  });
  monaco.editor.defineTheme('loom-glass-light', {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#00000000',
      'editorGutter.background': '#00000000',
      'minimap.background': '#00000000',
    },
  });
  monacoGlassThemesRegistered = true;
};

const getMonacoTheme = (theme?: 'day' | 'gray', frosted?: boolean) => {
  if (frosted && typeof monaco?.editor?.defineTheme === 'function') {
    ensureMonacoGlassThemes();
    return theme === 'day' ? 'loom-glass-light' : 'loom-glass-dark';
  }
  switch (theme) {
    case 'day':
      return 'vs';
    case 'gray':
    default:
      return 'vs-dark';
  }
};

/**
 * 解析 Tauri 抛出的错误，兼容结构化对象与纯字符串两种形态。
 */
const parseInvokeError = (err: unknown): { code: string | null; message: string } => {
  if (err && typeof err === 'object' && 'message' in err) {
    const structured = err as Partial<FileReadError>;
    return {
      code: typeof structured.code === 'string' ? structured.code : null,
      message: String(structured.message ?? ''),
    };
  }
  return { code: null, message: String(err) };
};

export function FileEditor({ filePath, onContentDirtyChange, theme, active = true, refreshKey, defaultContentWhenMissing, onSaved }: FileEditorProps) {
  const [content, setContent] = useState<string>('');
  const [initialContent, setInitialContent] = useState<string>('');
  const [isNewFile, setIsNewFile] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [externalChange, setExternalChange] = useState<'modified' | 'removed' | null>(null);
  const toast = useToast();
  const { t } = useI18n();
  const dirtyChangeRef = useRef(onContentDirtyChange);
  useEffect(() => { dirtyChangeRef.current = onContentDirtyChange; }, [onContentDirtyChange]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const contentRef = useRef<string>('');
  const initialContentRef = useRef<string>('');
  const isNewFileRef = useRef<boolean>(false);
  const isDirtyRef = useRef<boolean>(false);
  const loadingRef = useRef<boolean>(true);
  const inFlightSaveCountRef = useRef<number>(0);
  const loadSeqRef = useRef<number>(0);

  useEffect(() => { contentRef.current = content; }, [content]);
  useEffect(() => { initialContentRef.current = initialContent; }, [initialContent]);
  useEffect(() => { isNewFileRef.current = isNewFile; }, [isNewFile]);
  useEffect(() => { loadingRef.current = loading; }, [loading]);

  const [retryCount, setRetryCount] = useState<number>(0);
  const [isFrosted, setIsFrosted] = useState<boolean>(
    () => typeof document !== 'undefined' && document.body.classList.contains('material-frosted'),
  );

  useEffect(() => {
    const onMaterialChanged = () => {
      setIsFrosted(document.body.classList.contains('material-frosted'));
    };
    window.addEventListener('loom-material-changed', onMaterialChanged);
    return () => window.removeEventListener('loom-material-changed', onMaterialChanged);
  }, []);

  const applyDiskContent = useCallback((data: string, preserveCursor: boolean) => {
    contentRef.current = data;
    initialContentRef.current = data;
    isNewFileRef.current = false;
    isDirtyRef.current = false;
    setInitialContent(data);
    setIsNewFile(false);
    setExternalChange(null);
    dirtyChangeRef.current(false);

    const editor = editorRef.current;
    const model = editor?.getModel?.();
    if (preserveCursor && editor && model && typeof model.pushEditOperations === 'function') {
      const prevPos = editor.getPosition?.() ?? null;
      const prevScrollTop = editor.getScrollTop?.() ?? null;
      const prevScrollLeft = editor.getScrollLeft?.() ?? null;
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: data }], () => null);
      setContent(data);
      if (prevPos && typeof editor.setPosition === 'function') editor.setPosition(prevPos);
      if (typeof prevScrollTop === 'number' && typeof editor.setScrollTop === 'function') editor.setScrollTop(prevScrollTop);
      if (typeof prevScrollLeft === 'number' && typeof editor.setScrollLeft === 'function') editor.setScrollLeft(prevScrollLeft);
    } else {
      setContent(data);
    }
  }, []);

  // Load file content (re-runs when filePath changes or refreshKey is bumped)
  useEffect(() => {
    let isActive = true;
    const seq = ++loadSeqRef.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    loadingRef.current = true;
    setError(null);
    setIsNewFile(false);
    isNewFileRef.current = false;
    setExternalChange(null);
    readTextFile(filePath)
      .then((data) => {
        if (!isActive || seq !== loadSeqRef.current) return;
        applyDiskContent(data, false);
      })
      .catch((err: unknown) => {
        if (!isActive || seq !== loadSeqRef.current) return;
        const { code, message: errMsg } = parseInvokeError(err);
        if (defaultContentWhenMissing !== undefined && code === 'file_not_found') {
          contentRef.current = defaultContentWhenMissing;
          initialContentRef.current = defaultContentWhenMissing;
          isNewFileRef.current = true;
          isDirtyRef.current = true;
          setContent(defaultContentWhenMissing);
          setInitialContent(defaultContentWhenMissing);
          setIsNewFile(true);
          dirtyChangeRef.current(true);
          return;
        }
        console.error('Failed to read file:', err);
        setError(errMsg);
      })
      .finally(() => {
        if (isActive && seq === loadSeqRef.current) {
          loadingRef.current = false;
          setLoading(false);
        }
      });

    return () => {
      isActive = false;
    };
  }, [filePath, refreshKey, retryCount, defaultContentWhenMissing, applyDiskContent]);

  // 监听当前已打开文件的外部修改：干净时自动无感刷新，有未保存草稿时顶部提示用户选择
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    const targetKey = normalizeEditorPathKey(filePath);

    watchEditorFile(filePath).catch(() => {});

    listen<EditorFileChangedPayload>('editor-file-changed', (event) => {
      if (cancelled || !event.payload || typeof event.payload.path !== 'string') return;
      if (normalizeEditorPathKey(event.payload.path) !== targetKey) return;
      if (loadingRef.current || inFlightSaveCountRef.current > 0) return;

      if (event.payload.kind === 'removed') {
        setExternalChange('removed');
        return;
      }

      const seq = ++loadSeqRef.current;
      readTextFile(filePath)
        .then((latest) => {
          if (cancelled || seq !== loadSeqRef.current || inFlightSaveCountRef.current > 0) return;
          if (latest === contentRef.current) {
            if (initialContentRef.current !== latest || isNewFileRef.current) {
              initialContentRef.current = latest;
              isNewFileRef.current = false;
              isDirtyRef.current = false;
              setInitialContent(latest);
              setIsNewFile(false);
              dirtyChangeRef.current(false);
            }
            setExternalChange(null);
            return;
          }
          if (!isDirtyRef.current) {
            applyDiskContent(latest, true);
          } else {
            setExternalChange('modified');
          }
        })
        .catch((err: unknown) => {
          if (cancelled || seq !== loadSeqRef.current) return;
          const { code } = parseInvokeError(err);
          if (code === 'file_not_found') {
            setExternalChange('removed');
          }
        });
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      unlisten?.();
      unwatchEditorFile(filePath).catch(() => {});
    };
  }, [filePath, applyDiskContent]);

  const handleReloadFromDisk = useCallback(() => {
    const seq = ++loadSeqRef.current;
    setError(null);
    readTextFile(filePath)
      .then((latest) => {
        if (seq !== loadSeqRef.current) return;
        applyDiskContent(latest, true);
      })
      .catch((err: unknown) => {
        if (seq !== loadSeqRef.current) return;
        const { code, message: errMsg } = parseInvokeError(err);
        if (code === 'file_not_found') {
          setExternalChange('removed');
          return;
        }
        toast.error(t('editor.error') + errMsg);
      });
  }, [filePath, applyDiskContent, toast, t]);

  // Determine Monaco Editor language mode from file extension
  const getLanguage = (path: string): string => {
    const ext = path.split('.').pop()?.toLowerCase();
    switch (ext) {
      case 'js':
      case 'jsx':
        return 'javascript';
      case 'ts':
      case 'tsx':
        return 'typescript';
      case 'json':
        return 'json';
      case 'yml':
      case 'yaml':
        return 'yaml';
      case 'rs':
        return 'rust';
      case 'toml':
        return 'toml';
      case 'md':
        return 'markdown';
      case 'html':
        return 'html';
      case 'css':
        return 'css';
      case 'sh':
      case 'bash':
        return 'shell';
      case 'bat':
      case 'cmd':
        return 'bat';
      case 'py':
        return 'python';
      case 'go':
        return 'go';
      case 'sql':
        return 'sql';
      case 'xml':
        return 'xml';
      default:
        return 'plaintext';
    }
  };

  const handleSave = useCallback(async (currentVal: string) => {
    inFlightSaveCountRef.current += 1;
    try {
      await writeTextFile(filePath, currentVal);
      initialContentRef.current = currentVal;
      isNewFileRef.current = false;
      isDirtyRef.current = contentRef.current !== currentVal;
      setInitialContent(currentVal);
      setIsNewFile(false);
      setExternalChange(null);
      dirtyChangeRef.current(isDirtyRef.current);
      toast.success(t('editor.toast.saved'));
      onSaved?.();
    } catch (err) {
      console.error('Failed to save file:', err);
      toast.error(t('editor.toast.saveFailed') + String(err));
    } finally {
      inFlightSaveCountRef.current = Math.max(0, inFlightSaveCountRef.current - 1);
    }
  }, [filePath, toast, t, onSaved]);

  const handleEditorChange = (value: string | undefined) => {
    const newVal = value || '';
    contentRef.current = newVal;
    setContent(newVal);
    const isDirty = isNewFileRef.current || newVal !== initialContentRef.current;
    isDirtyRef.current = isDirty;
    onContentDirtyChange(isDirty);
  };

  // Keyboard shortcut listener for Ctrl+S / Cmd+S（仅在当前可见且未被其他编辑器/终端抢占焦点时触发）
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!active) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        const activeEl = document.activeElement;
        if (activeEl?.closest?.('.xterm')) return;
        const focusedEditor = activeEl?.closest?.('[data-loom-editor-root]');
        if (focusedEditor && focusedEditor !== containerRef.current) return;
        e.preventDefault();
        if (!loading && !error) {
          handleSave(content);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [active, content, loading, error, handleSave]);

  if (loading) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        color: 'var(--text-tertiary)',
        gap: '12px'
      }}>
        <div style={{
          width: '24px',
          height: '24px',
          border: '2px solid var(--border-subtle)',
          borderTopColor: 'var(--accent-purple)',
          borderRadius: '50%',
          animation: 'spin 1s linear infinite'
        }} />
        <span style={{ fontSize: '0.85rem' }}>{t('editor.loading')}</span>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '100%',
        color: 'var(--accent-red)',
        gap: '16px',
        padding: '24px',
        textAlign: 'center'
      }}>
        <div style={{ fontSize: '2rem' }}>⚠️</div>
        <div style={{ fontSize: '0.9rem', maxWidth: '400px', wordBreak: 'break-all' }}>
          {t('editor.error') + error}
        </div>
        <button
          onClick={() => setRetryCount((c) => c + 1)}
          style={{
            padding: '6px 14px',
            backgroundColor: 'var(--bg-elevated, #27272a)',
            color: 'var(--text-primary, #fff)',
            border: '1px solid var(--border-subtle, #3f3f46)',
            borderRadius: 'var(--radius-sm, 6px)',
            cursor: 'pointer',
            fontSize: '0.8rem',
          }}
        >
          {t('editor.reload')}
        </button>
      </div>
    );
  }

  const saveDisabled = !isNewFile && externalChange !== 'removed' && content === initialContent;

  return (
    <div
      ref={containerRef}
      data-loom-editor-root=""
      style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}
    >
      {/* Editor Header Bar with Save Button */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        padding: '6px 12px',
        backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.01))',
        borderBottom: '1px solid var(--border-subtle)',
        fontSize: '0.75rem',
        color: 'var(--text-secondary)',
        minWidth: 0,
      }}>
        <span style={{ fontFamily: 'monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }} title={filePath}>
          {filePath}
        </span>
        <button
          onClick={() => handleSave(content)}
          disabled={saveDisabled}
          style={{
            background: saveDisabled ? 'transparent' : 'var(--accent-purple)',
            color: saveDisabled ? 'var(--text-tertiary)' : '#fff',
            border: saveDisabled ? '1px solid var(--border-subtle)' : '1px solid transparent',
            padding: '3px 10px',
            borderRadius: 'var(--radius-sm)',
            cursor: saveDisabled ? 'not-allowed' : 'pointer',
            fontSize: '0.72rem',
            fontWeight: 500,
            flexShrink: 0,
            transition: 'background 0.2s'
          }}
        >
          {t('editor.save')}
        </button>
      </div>

      {externalChange && (
        <div
          data-testid="editor-external-change-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            padding: '6px 12px',
            backgroundColor: externalChange === 'removed' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(245, 158, 11, 0.12)',
            color: externalChange === 'removed' ? 'var(--accent-red, #ef4444)' : '#f59e0b',
            fontSize: '0.75rem',
            flexShrink: 0,
          }}
        >
          <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {externalChange === 'removed' ? t('editor.external.removed') : t('editor.external.modified')}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
            {externalChange === 'modified' && (
              <button
                type="button"
                onClick={handleReloadFromDisk}
                style={{
                  border: 'none',
                  borderRadius: '4px',
                  padding: '2px 8px',
                  cursor: 'pointer',
                  fontSize: '0.72rem',
                  fontWeight: 500,
                  backgroundColor: 'var(--accent-purple)',
                  color: '#fff',
                }}
              >
                {t('editor.external.reload')}
              </button>
            )}
            <button
              type="button"
              onClick={() => setExternalChange(null)}
              style={{
                border: '1px solid var(--border-subtle)',
                borderRadius: '4px',
                padding: '2px 8px',
                cursor: 'pointer',
                fontSize: '0.72rem',
                backgroundColor: 'transparent',
                color: 'var(--text-secondary)',
              }}
            >
              {t('editor.external.dismiss')}
            </button>
          </div>
        </div>
      )}

      {isNewFile && (
        <div
          style={{
            padding: '6px 12px',
            backgroundColor: 'rgba(245, 158, 11, 0.12)',
            borderBottom: '1px solid rgba(245, 158, 11, 0.3)',
            color: '#f59e0b',
            fontSize: '0.75rem',
          }}
        >
          {t('editor.newFileBanner')}
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, width: '100%' }}>
        <Editor
          height="100%"
          width="100%"
          language={getLanguage(filePath)}
          theme={getMonacoTheme(theme, isFrosted)}
          value={content}
          onMount={(editor) => {
            editorRef.current = editor;
          }}
          onChange={handleEditorChange}
          options={{
            fontSize: 13,
            fontFamily: 'Consolas, "Courier New", monospace',
            minimap: { enabled: true },
            automaticLayout: true,
            scrollBeyondLastLine: false,
            wordWrap: 'on',
            lineNumbers: 'on',
            tabSize: 2,
            insertSpaces: true
          }}
        />
      </div>
    </div>
  );
}
