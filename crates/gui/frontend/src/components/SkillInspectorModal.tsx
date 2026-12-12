import React, { useCallback, useEffect, useState } from 'react';
import { useDialog } from '../DialogContext';
import { useI18n } from '../I18nContext';
import { SkillInspectorView } from './SkillInspectorView';

interface SkillInspectorModalProps {
  dirPath: string;
  scopeLabel?: string;
  readOnly?: boolean;
  theme: 'day' | 'gray';
  onChanged?: () => void;
  onClose: () => void;
}

export function SkillInspectorModal({
  dirPath,
  scopeLabel,
  readOnly = false,
  theme,
  onChanged,
  onClose,
}: SkillInspectorModalProps) {
  const { t } = useI18n();
  const dialog = useDialog();
  const [isDirty, setIsDirty] = useState(false);

  const handleClose = useCallback(async () => {
    if (isDirty) {
      const ok = await dialog.confirm({
        message: t('inspector.confirmDiscard'),
        danger: true,
        confirmText: t('dialog.btn.confirm'),
      });
      if (!ok) return;
    }
    onClose();
  }, [isDirty, dialog, t, onClose]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        void handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  return (
    <div
      className="skill-inspector-modal-backdrop"
      role="dialog"
      aria-modal="true"
      onClick={() => void handleClose()}
    >
      <div
        className="skill-inspector-modal-shell"
        onClick={(e) => e.stopPropagation()}
      >
        <SkillInspectorView
          key={dirPath}
          dirPath={dirPath}
          scopeLabel={scopeLabel}
          readOnly={readOnly}
          theme={theme}
          onDirtyChange={setIsDirty}
          onChanged={onChanged}
          headerActions={
            <button
              type="button"
              className="ext-act-btn"
              onClick={() => void handleClose()}
              aria-label={t('proj.modal.closeBtn')}
            >
              {t('proj.modal.closeBtn')}
            </button>
          }
        />
      </div>
    </div>
  );
}
