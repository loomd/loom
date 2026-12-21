import React, { useEffect, useMemo, useState } from 'react';
import { AgentIcon } from '../AgentIcon';
import type { FetchedModel } from '../../types';
import { useI18n } from '../../I18nContext';
import { cleanBaseUrlComment, normalizeAgyBaseUrl } from '../../utils';
import {
  AGENT_DISPLAY_NAMES,
  AGENT_SAVE_CONFIG_FILENAMES,
  type AgentProviderDraft,
  type ProviderProtocol,
  type TargetAgentKey,
} from './agentConfigTypes';

interface AgentModelDrawerProps {
  open: boolean;
  targetAgent: TargetAgentKey;
  draft: AgentProviderDraft;
  models: FetchedModel[];
  selectedModels: string[];
  fetchingModels: boolean;
  configuring: boolean;
  onClose: () => void;
  onChangeDraft: (patch: Partial<AgentProviderDraft>) => void;
  onFetchModels: () => void;
  onToggleModel: (id: string) => void;
  onAddManualModel: (id: string) => void;
  onSelectAllModels: () => void;
  onSave: () => void;
}

export const AgentModelDrawer: React.FC<AgentModelDrawerProps> = ({
  open,
  targetAgent,
  draft,
  models,
  selectedModels,
  fetchingModels,
  configuring,
  onClose,
  onChangeDraft,
  onFetchModels,
  onToggleModel,
  onAddManualModel,
  onSelectAllModels,
  onSave,
}) => {
  const { t } = useI18n();
  const [showApiKey, setShowApiKey] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [manualModelInput, setManualModelInput] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const filteredModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      m => m.id.toLowerCase().includes(q) || (m.name && m.name.toLowerCase().includes(q)),
    );
  }, [models, modelSearch]);

  if (!open) return null;

  const displayName = AGENT_DISPLAY_NAMES[targetAgent];
  const protocolOptions: Array<{ id: ProviderProtocol; label: string }> =
    targetAgent === 'agy'
      ? []
      : [
          { id: 'openai', label: t('agents.protocol.openai') },
          { id: 'openai-responses', label: t('agents.protocol.openaiResponses') },
          ...(targetAgent === 'opencode' ? [{ id: 'gemini' as const, label: 'Gemini' }] : []),
        ];

  const handleAddManual = () => {
    const trimmed = manualModelInput.trim();
    if (!trimmed) return;
    onAddManualModel(trimmed);
    setManualModelInput('');
  };

  return (
    <div
      className="agent-cfg-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${displayName} ${t('agents.modelSectionSuffix')}`}
      onClick={onClose}
    >
      <div className="agent-cfg-drawer" onClick={e => e.stopPropagation()}>
        <div className="agent-cfg-drawer-header">
          <div className="agent-cfg-drawer-title-group">
            <AgentIcon command={targetAgent} size={20} />
            <div>
              <h3 className="agent-cfg-drawer-title">
                {displayName} · {t('agents.modelSectionSuffix')}
              </h3>
              {targetAgent === 'agy' && (
                <p className="agent-cfg-drawer-subtitle">{t('agents.protocol.agyHint')}</p>
              )}
            </div>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={onClose}
            aria-label={t('configEditor.close')}
          >
            ✕
          </button>
        </div>

        <div className="agent-cfg-drawer-body">
          {/* 仅当存在多种协议可选时渲染分段器 */}
          {protocolOptions.length > 0 && (
            <div className="agent-cfg-field">
              <div className="agent-cfg-field-header">
                <label className="agent-cfg-label">{t('agents.protocol.label')}</label>
                {targetAgent === 'mcode' && (
                  <span className="agent-cfg-hint">{t('agents.protocol.mcodeHint')}</span>
                )}
                {targetAgent === 'zcode' && (
                  <span className="agent-cfg-hint">{t('agents.protocol.zcodeHint')}</span>
                )}
              </div>
              <div className="agent-cfg-segmented">
                {protocolOptions.map(p => {
                  const isActive = draft.protocol === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`agent-cfg-seg-btn ${isActive ? 'active' : ''}`}
                      onClick={() => onChangeDraft({ protocol: p.id })}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Base URL */}
          <div className="agent-cfg-field">
            <label className="agent-cfg-label">{t('agents.field.baseUrl')}</label>
            <input
              type="text"
              className="input"
              value={draft.baseUrl}
              onChange={e => onChangeDraft({ baseUrl: e.target.value })}
              onBlur={() => {
                const cleaned =
                  targetAgent === 'agy'
                    ? normalizeAgyBaseUrl(draft.baseUrl)
                    : cleanBaseUrlComment(draft.baseUrl);
                if (cleaned !== draft.baseUrl) {
                  onChangeDraft({ baseUrl: cleaned });
                }
              }}
              placeholder={
                targetAgent === 'agy'
                  ? t('agents.baseUrlPlaceholder.agy')
                  : draft.protocol === 'gemini'
                    ? t('agents.baseUrlPlaceholder.gemini')
                    : t('agents.baseUrlPlaceholder.openai')
              }
            />
          </div>

          {/* API Key */}
          <div className="agent-cfg-field">
            <div className="agent-cfg-field-header">
              <label className="agent-cfg-label">{t('agents.field.apiKey')}</label>
              <button
                type="button"
                className="agent-cfg-text-btn"
                onClick={() => setShowApiKey(v => !v)}
              >
                {showApiKey ? t('hermes.btn.hide') : t('hermes.btn.show')}
              </button>
            </div>
            <input
              type={showApiKey ? 'text' : 'password'}
              className="input"
              value={draft.apiKey}
              onChange={e => onChangeDraft({ apiKey: e.target.value })}
              placeholder={t('agents.placeholder.apiKey')}
            />
          </div>

          {/* 高级选项（默认折叠） */}
          <div className="agent-cfg-advanced-block">
            <button
              type="button"
              className="agent-cfg-advanced-toggle"
              onClick={() => setShowAdvanced(v => !v)}
              aria-expanded={showAdvanced}
            >
              <span>{t('agents.advanced.toggle')}</span>
              <span className="agent-cfg-advanced-summary">
                {!showAdvanced && (
                  <>
                    {draft.providerId || 'loom'}
                    {targetAgent !== 'agy' && draft.supportsImage
                      ? ` · ${t('agents.field.supportsImage')}`
                      : ''}
                  </>
                )}
              </span>
              <span className="agent-cfg-chevron">{showAdvanced ? '▾' : '▸'}</span>
            </button>

            {showAdvanced && (
              <div className="agent-cfg-advanced-body">
                <div className="agent-cfg-field">
                  <label className="agent-cfg-label">{t('agents.providerIdLabel')}</label>
                  <input
                    type="text"
                    className="input"
                    value={draft.providerId}
                    onChange={e => onChangeDraft({ providerId: e.target.value })}
                    placeholder={t('agents.providerIdPlaceholder')}
                  />
                </div>

                {targetAgent !== 'agy' && (
                  <label className="agent-cfg-checkbox-row">
                    <input
                      type="checkbox"
                      checked={draft.supportsImage}
                      onChange={e => onChangeDraft({ supportsImage: e.target.checked })}
                    />
                    <span className="agent-cfg-checkbox-copy">
                      <span className="agent-cfg-checkbox-title">{t('agents.field.supportsImage')}</span>
                      <span className="agent-cfg-checkbox-hint">{t('agents.field.supportsImageHint')}</span>
                    </span>
                  </label>
                )}
              </div>
            )}
          </div>

          {/* 模型选择区：拉取列表 + 手动输入 */}
          <div className="agent-cfg-field">
            <div className="agent-cfg-field-header">
              <label className="agent-cfg-label">
                {t('agents.models.sectionTitle', { count: selectedModels.length })}
              </label>
              <button
                type="button"
                className="btn btn-ghost agent-cfg-action-btn"
                onClick={onFetchModels}
                disabled={fetchingModels}
              >
                {fetchingModels ? t('agents.btn.fetchingModels') : t('agents.btn.fetchModels')}
              </button>
            </div>

            {/* 手动添加模型 ID */}
            <div className="agent-cfg-manual-model-row">
              <input
                type="text"
                className="input"
                value={manualModelInput}
                onChange={e => setManualModelInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddManual();
                  }
                }}
                placeholder={t('agents.models.manualPlaceholder')}
              />
              <button
                type="button"
                className="btn btn-ghost agent-cfg-action-btn"
                onClick={handleAddManual}
                disabled={!manualModelInput.trim()}
              >
                {t('agents.models.addBtn')}
              </button>
            </div>

            {/* 已选模型 Chips */}
            {selectedModels.length > 0 && (
              <div className="agent-cfg-selected-chips">
                {selectedModels.map(id => (
                  <span key={id} className="agent-cfg-selected-chip">
                    <span className="agent-cfg-selected-chip-text" title={id}>
                      {id}
                    </span>
                    <button
                      type="button"
                      className="agent-cfg-selected-chip-remove"
                      onClick={() => onToggleModel(id)}
                      aria-label={`${t('agents.preview.delete')} ${id}`}
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* 拉取到的模型列表 */}
            {models.length > 0 && (
              <div className="agent-cfg-model-picker">
                <div className="agent-cfg-model-picker-bar">
                  <input
                    type="text"
                    className="agent-cfg-model-search"
                    value={modelSearch}
                    onChange={e => setModelSearch(e.target.value)}
                    placeholder={t('agents.models.searchPlaceholder', { total: models.length })}
                  />
                  <button
                    type="button"
                    className="agent-cfg-text-btn"
                    onClick={onSelectAllModels}
                  >
                    {selectedModels.length >= models.length
                      ? t('onboard.btn.unselectAll')
                      : t('onboard.btn.selectAll')}
                  </button>
                </div>

                <div className="agent-cfg-model-list">
                  {filteredModels.map(m => {
                    const checked = selectedModels.includes(m.id);
                    return (
                      <label
                        key={m.id}
                        className={`agent-cfg-model-item ${checked ? 'checked' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggleModel(m.id)}
                        />
                        <span className="agent-cfg-model-name" title={m.id}>
                          {m.name || m.id}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="agent-cfg-drawer-footer">
          <button
            type="button"
            className="btn btn-ghost agent-cfg-action-btn"
            onClick={onClose}
          >
            {t('agents.btn.cancel')}
          </button>
          <button
            type="button"
            className="btn btn-primary agent-cfg-drawer-save-btn"
            onClick={onSave}
            disabled={configuring || selectedModels.length === 0}
          >
            {configuring
              ? t('agents.btn.savingAndBinding')
              : t('agents.btn.saveAndBind', { file: AGENT_SAVE_CONFIG_FILENAMES[targetAgent] })}
          </button>
        </div>
      </div>
    </div>
  );
};
