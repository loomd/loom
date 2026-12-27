import React, { useState, useEffect, useRef, useCallback } from 'react';
import * as monaco from 'monaco-editor';
import Editor, { loader } from '@monaco-editor/react';
import { readTextFile, writeTextFile } from '../api';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';
import type { FileReadError } from '../types';
import '../monacoEnv';

loader.config({ monaco });

interface FileEditorProps {
  filePath: string;
  onContentDirtyChange: (isDirty: boolean) => void;
  theme?: 'day' | 'gray';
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

export function FileEditor({ filePath, onContentDirtyChange, theme, refreshKey, defaultContentWhenMissing, onSaved }: FileEditorProps) {
  const [content, setContent] = useState<string>('');
  const [initialContent, setInitialContent] = useState<string>('');
  const [isNewFile, setIsNewFile] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const { t } = useI18n();
  const dirtyChangeRef = useRef(onContentDirtyChange);
  useEffect(() => { dirtyChangeRef.current = onContentDirtyChange; }, [onContentDirtyChange]);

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

  // Load file content (re-runs when filePath changes or refreshKey is bumped)
  useEffect(() => {
    let active = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true);
    setError(null);
    setIsNewFile(false);
    readTextFile(filePath)
      .then((data) => {
        if (!active) return;
        setContent(data);
        setInitialContent(data);
        setIsNewFile(false);
        dirtyChangeRef.current(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        const { code, message: errMsg } = parseInvokeError(err);
        if (defaultContentWhenMissing !== undefined && code === 'file_not_found') {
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
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [filePath, refreshKey, retryCount, defaultContentWhenMissing]);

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
    try {
      await writeTextFile(filePath, currentVal);
      setInitialContent(currentVal);
      setIsNewFile(false);
      dirtyChangeRef.current(false);
      toast.success(t('editor.toast.saved'));
      onSaved?.();
    } catch (err) {
      console.error('Failed to save file:', err);
      toast.error(t('editor.toast.saveFailed') + String(err));
    }
  }, [filePath, toast, t, onSaved]);

  const handleEditorChange = (value: string | undefined) => {
    const newVal = value || '';
    setContent(newVal);
    const isDirty = isNewFile || newVal !== initialContent;
    onContentDirtyChange(isDirty);
  };

  // Keyboard shortcut listener for Ctrl+S / Cmd+S
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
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
  }, [content, loading, error, handleSave]);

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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}>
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
          disabled={!isNewFile && content === initialContent}
          style={{
            background: !isNewFile && content === initialContent ? 'transparent' : 'var(--accent-purple)',
            color: !isNewFile && content === initialContent ? 'var(--text-tertiary)' : '#fff',
            border: !isNewFile && content === initialContent ? '1px solid var(--border-subtle)' : '1px solid transparent',
            padding: '3px 10px',
            borderRadius: 'var(--radius-sm)',
            cursor: !isNewFile && content === initialContent ? 'not-allowed' : 'pointer',
            fontSize: '0.72rem',
            fontWeight: 500,
            flexShrink: 0,
            transition: 'background 0.2s'
          }}
        >
          {t('editor.save')}
        </button>
      </div>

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
