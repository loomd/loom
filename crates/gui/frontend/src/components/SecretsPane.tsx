import React, { useEffect, useMemo, useState } from 'react';
import {
  createGlobalEnvVar,
  deleteGlobalEnvVar,
  updateGlobalEnvVar,
} from '../api';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import type { GlobalEnvVar } from '../types';

const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function maskSecretValue(value: string): string {
  if (!value) return '';
  if (value.length <= 6) {
    return '••••••';
  }
  return `${value.slice(0, 3)}••••${value.slice(-2)}`;
}

async function copyText(text: string): Promise<boolean> {
  if (!navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface SecretDraft {
  mode: 'add' | 'edit';
  item?: GlobalEnvVar;
}

export function SecretsPane({
  globalVars,
  onRefresh,
  onEdit,
}: {
  globalVars: GlobalEnvVar[];
  onRefresh: () => Promise<void>;
  onEdit: (item: GlobalEnvVar) => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [search, setSearch] = useState('');
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (!armedDeleteId) return;
    const handleMouseDown = () => setArmedDeleteId(null);
    window.addEventListener('mousedown', handleMouseDown);
    return () => window.removeEventListener('mousedown', handleMouseDown);
  }, [armedDeleteId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return globalVars;
    return globalVars.filter(
      (gv) =>
        gv.key.toLowerCase().includes(q) ||
        gv.description.toLowerCase().includes(q),
    );
  }, [globalVars, search]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopyValue = async (item: GlobalEnvVar) => {
    const ok = await copyText(item.value);
    if (ok) toast.success(t('console.secrets.msg.copiedValue'));
    else toast.error(t('console.secrets.msg.copyFailed'));
  };

  const handleCopyRef = async (item: GlobalEnvVar) => {
    const ref = `$LOOM:${item.key}`;
    const ok = await copyText(ref);
    if (ok) toast.success(t('console.secrets.msg.copiedRef', { ref }));
    else toast.error(t('console.secrets.msg.copyFailed'));
  };

  const handleDeleteClick = async (item: GlobalEnvVar) => {
    if (armedDeleteId !== item.id) {
      setArmedDeleteId(item.id);
      return;
    }
    setArmedDeleteId(null);
    try {
      await deleteGlobalEnvVar(item.id);
      toast.success(t('console.secrets.msg.deleted', { key: item.key }));
      setRevealedIds((prev) => {
        if (!prev[item.id]) return prev;
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      await onRefresh();
    } catch (e) {
      toast.error(String(e));
    }
  };

  return (
    <div className="ext-card-list">
      <div className="ext-hub-banner ext-secrets-banner">
        <div className="ext-secrets-banner-main">
          <div className="ext-secrets-banner-title-row">
            <span className="ext-secrets-banner-title">{t('console.secrets.title')}</span>
            <span className="ext-badge">
              {t('console.secrets.count', { count: String(globalVars.length) })}
            </span>
          </div>
          <span className="ext-modal-hint">{t('console.secrets.subtitle')}</span>
        </div>
        <div className="ext-secrets-toolbar">
          <input
            type="search"
            className="input ext-secrets-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('console.secrets.searchPlaceholder')}
            aria-label={t('console.secrets.searchPlaceholder')}
          />
          <button
            type="button"
            className="ext-act-btn"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            {t('console.refresh')}
          </button>
        </div>
      </div>

      {globalVars.length === 0 && (
        <div className="ext-empty-card">{t('console.secrets.empty')}</div>
      )}

      {globalVars.length > 0 && filtered.length === 0 && (
        <div className="ext-empty-card">{t('console.secrets.emptySearch')}</div>
      )}

      {filtered.map((item) => {
        const revealed = Boolean(revealedIds[item.id]);
        const displayVal = revealed ? item.value : maskSecretValue(item.value);
        const isArmed = armedDeleteId === item.id;
        return (
          <div key={item.id} className="ext-item-card">
            <div className="ext-card-head">
              <div className="ext-card-title-block">
                <div className="ext-card-title-row">
                  <span className="ext-card-name ext-secrets-key">{item.key}</span>
                  <span className="ext-badge sky">{`$LOOM:${item.key}`}</span>
                </div>
                {item.description && (
                  <div className="ext-desc-text">{item.description}</div>
                )}
              </div>
              <div className="ext-card-actions" onMouseDown={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  className="ext-act-btn"
                  onClick={() => toggleReveal(item.id)}
                >
                  {revealed ? t('console.secrets.hide') : t('console.secrets.show')}
                </button>
                <button
                  type="button"
                  className="ext-act-btn"
                  onClick={() => void handleCopyValue(item)}
                >
                  {t('console.secrets.copyValue')}
                </button>
                <button
                  type="button"
                  className="ext-act-btn"
                  onClick={() => void handleCopyRef(item)}
                >
                  {t('console.secrets.copyRef')}
                </button>
                <button
                  type="button"
                  className="ext-act-btn"
                  onClick={() => onEdit(item)}
                >
                  {t('console.edit')}
                </button>
                <button
                  type="button"
                  className={`ext-act-btn is-armed ${isArmed ? 'is-danger-armed' : ''}`}
                  onClick={() => void handleDeleteClick(item)}
                >
                  {isArmed ? t('console.delete.confirm') : t('console.delete')}
                </button>
              </div>
            </div>
            <div className={`ext-code-well ext-secrets-value ${revealed ? 'is-revealed' : ''}`}>
              {displayVal || '—'}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function SecretEntryModal({
  draft,
  existingVars,
  onClose,
  onSaved,
}: {
  draft: SecretDraft;
  existingVars: GlobalEnvVar[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [key, setKey] = useState(draft.item?.key ?? '');
  const [value, setValue] = useState(draft.item?.value ?? '');
  const [description, setDescription] = useState(draft.item?.description ?? '');
  const [showValue, setShowValue] = useState(false);
  const [saving, setSaving] = useState(false);

  const trimmedKey = key.trim();
  const isValidKey = VALID_ENV_KEY_RE.test(trimmedKey);

  const handleSubmit = async () => {
    if (!isValidKey) {
      toast.error(t('console.secrets.validation.keyInvalid'));
      return;
    }
    if (!value.trim()) {
      toast.error(t('console.secrets.validation.valueRequired'));
      return;
    }
    const duplicate = existingVars.find(
      (gv) => gv.key === trimmedKey && gv.id !== draft.item?.id,
    );
    if (duplicate) {
      toast.error(t('console.secrets.validation.keyDuplicate', { key: trimmedKey }));
      return;
    }

    setSaving(true);
    try {
      if (draft.mode === 'edit' && draft.item) {
        await updateGlobalEnvVar(
          draft.item.id,
          trimmedKey,
          value,
          description.trim(),
        );
      } else {
        await createGlobalEnvVar(trimmedKey, value, description.trim());
      }
      onSaved();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal ext-console-modal ext-secrets-modal"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="modal-header">
          <div className="modal-title">
            {draft.mode === 'edit'
              ? t('console.secrets.modal.editTitle')
              : t('console.secrets.modal.addTitle')}
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label={t('console.modal.cancel')}
          >
            <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
              <path d="M2 2 L10 10 M10 2 L2 10" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" fill="none" />
            </svg>
          </button>
        </div>

        <div className="modal-body">
          <div className="form-group">
            <label className="form-label" htmlFor="secret-key-input">
              {t('console.secrets.field.key')}
            </label>
            <input
              id="secret-key-input"
              type="text"
              className="input ext-mono-input"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              placeholder={t('console.secrets.placeholder.key')}
              spellCheck={false}
              autoFocus
            />
            {isValidKey && (
              <div className="ext-modal-hint">
                {t('console.secrets.refHint', { ref: `$LOOM:${trimmedKey}` })}
              </div>
            )}
          </div>

          <div className="form-group">
            <div className="ext-secrets-field-head">
              <label className="form-label" htmlFor="secret-value-input">
                {t('console.secrets.field.value')}
              </label>
              <button
                type="button"
                className="ext-act-btn"
                onClick={() => setShowValue((prev) => !prev)}
              >
                {showValue ? t('console.secrets.hide') : t('console.secrets.show')}
              </button>
            </div>
            <input
              id="secret-value-input"
              type={showValue ? 'text' : 'password'}
              className="input ext-mono-input"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={t('console.secrets.placeholder.value')}
              spellCheck={false}
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="secret-desc-input">
              {t('console.secrets.field.description')}
            </label>
            <input
              id="secret-desc-input"
              type="text"
              className="input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('console.secrets.placeholder.description')}
            />
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('console.modal.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={saving}
            onClick={() => void handleSubmit()}
          >
            {saving ? t('console.loading') : t('console.modal.save')}
          </button>
        </div>
      </div>
    </div>
  );
}
