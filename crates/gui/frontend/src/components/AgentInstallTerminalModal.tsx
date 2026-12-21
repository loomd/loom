import React, { Suspense, useEffect, useState } from 'react';
import { getLoomHomeDir } from '../api';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import { TerminalPlaceholder } from './TerminalPlaceholder';

const TerminalTab = React.lazy(() =>
  import('./TerminalTab').then((m) => ({ default: m.TerminalTab }))
);

interface AgentInstallTerminalModalProps {
  title: string;
  command: string;
  theme?: 'day' | 'gray';
  fontSize?: string | number;
  fontFamily?: string;
  onClose: () => void;
}

export default function AgentInstallTerminalModal({
  title,
  command,
  theme,
  fontSize,
  fontFamily,
  onClose,
}: AgentInstallTerminalModalProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [sessionId] = useState(() => crypto.randomUUID());
  const [cwd, setCwd] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getLoomHomeDir()
      .then((dir) => {
        if (!cancelled) setCwd(dir || '');
      })
      .catch(() => {
        if (!cancelled) setCwd('');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCopyCommand = async () => {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(command);
      toast.success(t('agents.installModal.copied'));
    } catch (err) {
      toast.error(
        t('agents.installModal.copyFailed', {
          error: err instanceof Error ? err.message : String(err),
        })
      );
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 50,
        padding: '16px',
      }}
    >
      <div
        className="modal"
        style={{
          width: '100%',
          maxWidth: '900px',
          height: '72vh',
          maxHeight: '100%',
          padding: '20px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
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
            gap: '10px',
            flexShrink: 0,
            marginBottom: 0,
            paddingBottom: 0,
            borderBottom: 'none',
          }}
        >
          <div style={{ minWidth: 0, flex: '1 1 220px' }}>
            <div className="modal-title">{title}</div>
            <div
              style={{
                fontSize: '12px',
                color: 'var(--text-tertiary)',
                marginTop: '4px',
              }}
            >
              {t('agents.installModal.hint')}
            </div>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label={t('agents.installModal.close')}
          >
            ✕
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '10px',
            padding: '8px 12px',
            borderRadius: 'var(--radius-sm, 6px)',
            background: 'var(--bg-elevated)',
            flexShrink: 0,
          }}
        >
          <code
            style={{
              fontSize: '12px',
              color: 'var(--text-secondary)',
              fontFamily: 'Consolas, "Courier New", monospace',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              minWidth: 0,
              flex: 1,
            }}
            title={command}
          >
            {command}
          </code>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={handleCopyCommand}
            style={{ fontSize: '12px', padding: '4px 10px', flexShrink: 0 }}
          >
            {t('agents.installModal.copy')}
          </button>
        </div>

        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          {cwd === null ? (
            <TerminalPlaceholder />
          ) : (
            <Suspense fallback={<TerminalPlaceholder />}>
              <TerminalTab
                sessionId={sessionId}
                cwd={cwd}
                initialCommand={command}
                isVisible={true}
                isFocused={true}
                theme={theme}
                fontSize={fontSize}
                fontFamily={fontFamily}
              />
            </Suspense>
          )}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            alignItems: 'center',
            gap: '8px',
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            className="btn btn-primary"
            onClick={onClose}
            style={{ fontSize: '12px', padding: '6px 14px' }}
          >
            {t('agents.installModal.closeAndRefresh')}
          </button>
        </div>
      </div>
    </div>
  );
}
