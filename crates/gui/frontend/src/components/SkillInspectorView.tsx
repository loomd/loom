import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { openInManager, readTextFile, skillInspectDir, writeTextFile } from '../api';
import { useDialog } from '../DialogContext';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import type { SkillFileEntry, SkillInspectDetail } from '../types';
import { parseSkillMarkdown } from '../utils/skillMarkdown';
import { EditorPlaceholder } from './EditorPlaceholder';
import { MarkdownPreview } from './MarkdownPreview';

const FileEditor = React.lazy(() =>
  import('./FileEditor').then((m) => ({ default: m.FileEditor })),
);

export interface SkillInspectorViewProps {
  dirPath: string;
  scopeLabel?: string;
  readOnly?: boolean;
  theme: 'day' | 'gray';
  headerActions?: React.ReactNode;
  onDirtyChange?: (dirty: boolean) => void;
  onChanged?: () => void;
}

function joinDirAndRel(dirPath: string, relPath: string): string {
  const sep = dirPath.includes('\\') && !dirPath.includes('/') ? '\\' : '/';
  const cleanDir = dirPath.replace(/[/\\]+$/, '');
  const cleanRel = relPath.replace(/^[/\\]+/, '').split('/').join(sep);
  return `${cleanDir}${sep}${cleanRel}`;
}

function resolveRelativePath(currentRel: string, targetHref: string): string | null {
  const cleanTarget = targetHref.trim().replace(/\\/g, '/').split('#')[0].split('?')[0];
  if (!cleanTarget || cleanTarget.startsWith('/')) return null;
  const parts = currentRel.replace(/\\/g, '/').split('/');
  parts.pop(); // current directory segments
  for (const seg of cleanTarget.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isMarkdownPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.md.disabled') || lower.endsWith('.markdown');
}

export function SkillInspectorView({
  dirPath,
  scopeLabel,
  readOnly = false,
  theme,
  headerActions,
  onDirtyChange,
  onChanged,
}: SkillInspectorViewProps) {
  const { t } = useI18n();
  const toast = useToast();
  const dialog = useDialog();

  const [detailState, setDetailState] = useState<{
    key: string;
    data: SkillInspectDetail | null;
    error: string | null;
  }>({ key: '', data: null, error: null });
  const [reloadTick, setReloadTick] = useState(0);

  const [selectedRelPath, setSelectedRelPath] = useState<string>('');
  const [viewMode, setViewMode] = useState<'preview' | 'edit'>('preview');
  const [fileState, setFileState] = useState<{
    key: string;
    content: string;
    error: string | null;
  }>({ key: '', content: '', error: null });
  const [isDirty, setIsDirty] = useState(false);

  const [creatingFile, setCreatingFile] = useState(false);
  const [newFileRelPath, setNewFileRelPath] = useState('');

  const updateDirty = useCallback(
    (dirty: boolean) => {
      setIsDirty(dirty);
      onDirtyChange?.(dirty);
    },
    [onDirtyChange],
  );

  const detailKey = `${dirPath}:${reloadTick}`;

  useEffect(() => {
    let cancelled = false;
    skillInspectDir(dirPath)
      .then((res) => {
        if (cancelled) return;
        setDetailState({ key: detailKey, data: res, error: null });
      })
      .catch((err) => {
        if (!cancelled) {
          setDetailState({ key: detailKey, data: null, error: String(err) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [dirPath, detailKey]);

  const detail = detailState.data?.dir_path === dirPath ? detailState.data : null;
  const loadingDetail = detailState.key !== detailKey && detail === null;
  const detailError = detailState.key === detailKey ? detailState.error : null;

  const selectedFile: SkillFileEntry | null = useMemo(() => {
    if (!detail) return null;
    return detail.files.find((f) => f.rel_path === selectedRelPath) ?? detail.files[0] ?? null;
  }, [detail, selectedRelPath]);

  const fileKey =
    selectedFile && viewMode === 'preview' ? `${selectedFile.abs_path}:${reloadTick}` : '';

  useEffect(() => {
    if (!selectedFile || viewMode !== 'preview' || !fileKey) return;
    let cancelled = false;
    readTextFile(selectedFile.abs_path)
      .then((text) => {
        if (!cancelled) setFileState({ key: fileKey, content: text ?? '', error: null });
      })
      .catch((err) => {
        if (!cancelled) setFileState({ key: fileKey, content: '', error: String(err) });
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFile, viewMode, fileKey]);

  const loadingFile = Boolean(fileKey && fileState.key !== fileKey);
  const fileError = fileKey && fileState.key === fileKey ? fileState.error : null;
  const fileContent = fileKey && fileState.key === fileKey ? fileState.content : '';

  const confirmDiscardIfDirty = useCallback(async () => {
    if (!isDirty) return true;
    return dialog.confirm({
      message: t('inspector.confirmDiscard'),
      danger: true,
      confirmText: t('dialog.btn.confirm'),
    });
  }, [isDirty, dialog, t]);

  const handleSelectFile = useCallback(
    async (relPath: string) => {
      if (relPath === selectedFile?.rel_path) return;
      if (!(await confirmDiscardIfDirty())) return;
      updateDirty(false);
      setSelectedRelPath(relPath);
    },
    [selectedFile?.rel_path, confirmDiscardIfDirty, updateDirty],
  );

  const handleModeSwitch = useCallback(
    async (nextMode: 'preview' | 'edit') => {
      if (readOnly && nextMode === 'edit') return;
      if (nextMode === viewMode) return;
      if (viewMode === 'edit' && !(await confirmDiscardIfDirty())) return;
      updateDirty(false);
      setViewMode(nextMode);
    },
    [readOnly, viewMode, confirmDiscardIfDirty, updateDirty],
  );

  const handleNavigateRelativePath = useCallback(
    (href: string) => {
      if (!detail || !selectedFile) return;
      const resolved = resolveRelativePath(selectedFile.rel_path, href);
      if (!resolved) return;
      const matched = detail.files.find(
        (f) =>
          f.rel_path === resolved ||
          f.rel_path.toLowerCase() === resolved.toLowerCase(),
      );
      if (matched) {
        void handleSelectFile(matched.rel_path);
      }
    },
    [detail, selectedFile, handleSelectFile],
  );

  const handleCreateSubFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const cleanRel = newFileRelPath.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
    if (!cleanRel || cleanRel.split('/').some((seg) => !seg || seg === '.' || seg === '..')) {
      toast.error(t('inspector.invalidRelPath'));
      return;
    }
    if (detail?.files.some((f) => f.rel_path.toLowerCase() === cleanRel.toLowerCase())) {
      toast.error(t('inspector.fileAlreadyExists'));
      return;
    }
    const targetAbs = joinDirAndRel(dirPath, cleanRel);
    const initialBody = isMarkdownPath(cleanRel) ? `# ${cleanRel}\n\n` : '';
    try {
      await writeTextFile(targetAbs, initialBody);
      setCreatingFile(false);
      setNewFileRelPath('');
      setSelectedRelPath(cleanRel);
      setViewMode('edit');
      setReloadTick((n) => n + 1);
      onChanged?.();
      toast.success(t('inspector.fileCreated', { path: cleanRel }));
    } catch (err) {
      toast.error(String(err));
    }
  };

  const handleEditorSaved = useCallback(() => {
    updateDirty(false);
    setReloadTick((n) => n + 1);
    onChanged?.();
  }, [updateDirty, onChanged]);

  const parsedMarkdown = useMemo(() => {
    if (!selectedFile || !isMarkdownPath(selectedFile.rel_path)) {
      return null;
    }
    return parseSkillMarkdown(fileContent);
  }, [selectedFile, fileContent]);

  if (loadingDetail && !detail) {
    return (
      <div className="skill-inspector-empty">
        <span>{t('console.loading')}</span>
      </div>
    );
  }

  if (detailError || !detail) {
    return (
      <div className="skill-inspector-empty">
        <span>{detailError || t('inspector.emptyFiles')}</span>
      </div>
    );
  }

  return (
    <div className="skill-inspector-root">
      <div className="skill-inspector-header">
        <div className="skill-inspector-title-group">
          <div className="skill-inspector-title-row">
            <h3 className="skill-inspector-name">{detail.name}</h3>
            {scopeLabel && <span className="ext-badge">{scopeLabel}</span>}
            <span
              className={`ext-badge ${
                detail.state === 'enabled' ? 'ok' : detail.state === 'disabled' ? 'warn' : ''
              }`}
            >
              {t(`console.skill.state.${detail.state}`)}
            </span>
            {detail.version && <span className="ext-badge">v{detail.version}</span>}
            <span className="ext-badge">
              {t('inspector.fileCount', { count: String(detail.files.length) })}
            </span>
            {readOnly && <span className="ext-badge">{t('inspector.readOnly')}</span>}
          </div>
          <div className="skill-inspector-path" title={detail.dir_path}>
            {detail.dir_path}
          </div>
        </div>

        <div className="skill-inspector-controls">
          {headerActions}
          <button
            type="button"
            className="ext-act-btn"
            onClick={() => openInManager(detail.dir_path).catch((err) => toast.error(String(err)))}
          >
            {t('inspector.revealFolder')}
          </button>
          {!readOnly && selectedFile && (
            <div className="ext-seg-pill skill-inspector-mode-pill" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'preview'}
                className={`ext-seg-btn ${viewMode === 'preview' ? 'active' : ''}`}
                onClick={() => handleModeSwitch('preview')}
              >
                {t('inspector.mode.preview')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'edit'}
                className={`ext-seg-btn ${viewMode === 'edit' ? 'active' : ''}`}
                onClick={() => handleModeSwitch('edit')}
              >
                {t('inspector.mode.edit')}
              </button>
            </div>
          )}
        </div>
      </div>

      {detail.description && (
        <div className="skill-inspector-trigger-card">
          <span className="skill-inspector-trigger-label">{t('inspector.triggerSummary')}</span>
          <p className="skill-inspector-trigger-text">{detail.description}</p>
        </div>
      )}

      <div className="skill-inspector-file-strip">
        <div className="skill-inspector-file-tabs" role="tablist">
          {detail.files.map((file) => {
            const active = selectedFile?.rel_path === file.rel_path;
            return (
              <button
                key={file.rel_path}
                type="button"
                role="tab"
                aria-selected={active}
                className={`skill-inspector-file-pill ${active ? 'active' : ''} ${file.is_main ? 'is-main' : ''}`}
                onClick={() => handleSelectFile(file.rel_path)}
                title={`${file.rel_path} (${formatBytes(file.size)})`}
              >
                <span>{file.rel_path}</span>
                <span className="skill-inspector-file-size">{formatBytes(file.size)}</span>
              </button>
            );
          })}
          {!readOnly && !creatingFile && (
            <button
              type="button"
              className="skill-inspector-new-file-btn"
              onClick={() => setCreatingFile(true)}
            >
              + {t('inspector.newFile')}
            </button>
          )}
        </div>

        {!readOnly && creatingFile && (
          <form className="skill-inspector-new-file-form" onSubmit={handleCreateSubFile}>
            <input
              type="text"
              value={newFileRelPath}
              onChange={(e) => setNewFileRelPath(e.target.value)}
              placeholder={t('inspector.newFilePlaceholder')}
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setCreatingFile(false);
                  setNewFileRelPath('');
                }
              }}
            />
            <button type="submit" className="ext-act-btn">
              {t('cat.modal.btn.create')}
            </button>
            <button
              type="button"
              className="ext-act-btn"
              onClick={() => {
                setCreatingFile(false);
                setNewFileRelPath('');
              }}
            >
              {t('cat.modal.btn.cancel')}
            </button>
          </form>
        )}
      </div>

      <div className="skill-inspector-stage">
        {!selectedFile ? (
          <div className="skill-inspector-empty">{t('inspector.emptyFiles')}</div>
        ) : viewMode === 'edit' && !readOnly ? (
          <div className="skill-inspector-editor-wrap">
            <Suspense fallback={<EditorPlaceholder />}>
              <FileEditor
                filePath={selectedFile.abs_path}
                theme={theme}
                onContentDirtyChange={updateDirty}
                onSaved={handleEditorSaved}
              />
            </Suspense>
          </div>
        ) : loadingFile ? (
          <div className="skill-inspector-empty">{t('console.loading')}</div>
        ) : fileError ? (
          <div className="skill-inspector-empty">{fileError}</div>
        ) : parsedMarkdown ? (
          <div className="skill-inspector-preview-scroll">
            <MarkdownPreview
              content={parsedMarkdown.body || fileContent}
              onNavigateRelativePath={handleNavigateRelativePath}
            />
          </div>
        ) : (
          <div className="skill-inspector-preview-scroll">
            <pre className="skill-inspector-raw-pre">
              <code>{fileContent}</code>
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
