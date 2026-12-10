import React, { Suspense, useState, useEffect, useCallback, useRef } from 'react';
import { EditorPlaceholder } from './EditorPlaceholder';
import { openInManager } from '../api';
import { useDialog } from '../DialogContext';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';

const FileEditor = React.lazy(() =>
  import('./FileEditor').then((m) => ({ default: m.FileEditor }))
);

interface AgentConfigEditorModalProps {
  agentName: string;
  filePath: string;
  theme?: 'day' | 'gray';
  onClose: () => void;
}

function getDefaultConfigContent(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    return '# Agent configuration\n';
  }
  return '{}\n';
}

export default function AgentConfigEditorModal({
  agentName,
  filePath,
  theme,
  onClose,
}: AgentConfigEditorModalProps) {
  const dialog = useDialog();
  const toast = useToast();
  const { t } = useI18n();
  const [isDirty, setIsDirty] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const confirmingCloseRef = useRef(false);

  const handleRequestClose = useCallback(async () => {
    if (confirmingCloseRef.current) return;
    if (isDirty) {
      confirmingCloseRef.current = true;
      try {
        const ok = await dialog.confirm({
          title: t('configEditor.unsavedTitle'),
          message: t('configEditor.unsavedMsg'),
          danger: true,
        });
        if (!ok) return;
      } finally {
        confirmingCloseRef.current = false;
      }
    }
    onClose();
  }, [isDirty, dialog, onClose, t]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !confirmingCloseRef.current) {
        e.preventDefault();
        handleRequestClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRequestClose]);

  const handleRevealInFolder = async () => {
    try {
      await openInManager(filePath);
    } catch (err) {
      toast.error(t('configEditor.openDirFailed', { error: err instanceof Error ? err.message : String(err) }));
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={t('configEditor.title', { name: agentName })}
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 50,
        padding: '16px',
      }}
      onClick={handleRequestClose}
    >
      <div
        className="modal"
        style={{
          width: '100%',
          maxWidth: '900px',
          height: '80vh',
          maxHeight: '100%',
          padding: '20px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="modal-header"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '10px',
            flexShrink: 0,
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 220px' }}>
            <div className="modal-title" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>{t('configEditor.title', { name: agentName })}</span>
              {isDirty && (
                <span
                  style={{
                    fontSize: '11px',
                    padding: '1px 6px',
                    borderRadius: '10px',
                    background: 'rgba(245, 158, 11, 0.15)',
                    color: '#f59e0b',
                    border: '1px solid rgba(245, 158, 11, 0.3)',
                    fontWeight: 500,
                  }}
                >
                  {t('configEditor.unsavedBadge')}
                </span>
              )}
            </div>
            <div
              style={{
                fontSize: '12px',
                color: 'var(--text-tertiary)',
                fontFamily: 'monospace',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                marginTop: '2px',
              }}
              title={filePath}
            >
              {filePath}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', flexShrink: 0 }}>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setRefreshKey((k) => k + 1)}
              style={{ fontSize: '12px', padding: '4px 10px' }}
              title={t('configEditor.reloadTip')}
            >
              {t('editor.reload')}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={handleRevealInFolder}
              style={{ fontSize: '12px', padding: '4px 10px' }}
              title={t('configEditor.openFolderTip')}
            >
              {t('configEditor.openFolder')}
            </button>
            <button
              type="button"
              className="btn-icon"
              onClick={handleRequestClose}
              aria-label={t('configEditor.close')}
            >
              ✕
            </button>
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <Suspense fallback={<EditorPlaceholder />}>
            <FileEditor
              filePath={filePath}
              onContentDirtyChange={setIsDirty}
              theme={theme}
              refreshKey={refreshKey}
              defaultContentWhenMissing={getDefaultConfigContent(filePath)}
            />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
