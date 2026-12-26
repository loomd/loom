import React from 'react';
import { useOptionalI18n } from '../I18nContext';

export function TerminalPlaceholder() {
  const { t } = useOptionalI18n();
  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'var(--terminal-bg, #1E1F22)',
        color: 'var(--text-tertiary, #888)',
        fontSize: '13px',
        minHeight: '100%',
        width: '100%',
      }}
    >
      <div style={{ textAlign: 'center' }}>
        <div
          style={{
            width: 32,
            height: 32,
            border: '2px solid var(--border-subtle, #3e3e42)',
            borderTopColor: 'var(--accent, #6ee7b7)',
            borderRadius: '50%',
            animation: 'terminal-spin 0.8s linear infinite',
            margin: '0 auto 12px',
          }}
        />
        <div>{t('terminal.placeholder.loading')}</div>
      </div>
      <style>{`
        @keyframes terminal-spin {
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
}