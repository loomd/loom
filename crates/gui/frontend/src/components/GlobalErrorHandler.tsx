import { useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';

export default function GlobalErrorHandler() {
  const toast = useToast();
  const { t } = useI18n();

  useEffect(() => {
    const handleError = (event: ErrorEvent) => {
      const msg = `${event.message} at ${event.filename}:${event.lineno}:${event.colno}`;
      invoke('log_frontend', { level: 'error', message: msg }).catch(() => {});
      toast.error(t('error.global.runtime'));
    };

    const handleRejection = (event: PromiseRejectionEvent) => {
      const reason =
        event.reason instanceof Error
          ? event.reason.stack || event.reason.message
          : String(event.reason);
      invoke('log_frontend', {
        level: 'error',
        message: `Unhandled rejection: ${reason}`,
      }).catch(() => {});
      toast.error(t('error.global.rejection'));
    };

    const handleErrorBoundary = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      console.error('[ErrorBoundary Error]', detail?.error, detail?.componentStack);
      toast.error(t('error.global.boundary'));
    };

    window.addEventListener('error', handleError);
    window.addEventListener('unhandledrejection', handleRejection);
    window.addEventListener('errorboundary:error', handleErrorBoundary);

    return () => {
      window.removeEventListener('error', handleError);
      window.removeEventListener('unhandledrejection', handleRejection);
      window.removeEventListener('errorboundary:error', handleErrorBoundary);
    };
  }, [toast, t]);

  return null;
}
