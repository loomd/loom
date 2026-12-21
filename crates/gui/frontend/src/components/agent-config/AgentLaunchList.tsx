import React, { useState } from 'react';
import { AgentIcon } from '../AgentIcon';
import type { CliTool, Template } from '../../types';
import { useI18n } from '../../I18nContext';
import { formatCommandLine, maskSensitiveEnvValue, mergeCliArgs } from '../../utils';
import type { TargetAgentKey } from './agentConfigTypes';

interface AgentLaunchListProps {
  targetAgent: TargetAgentKey;
  templates: Template[];
  cliToolById: Map<string, CliTool>;
  previewScope: 'current' | 'all';
  onChangeScope: (scope: 'current' | 'all') => void;
  onNewTemplate: () => void;
  onEditTemplate: (tpl: Template) => void;
  onDeleteTemplate: (tpl: Template) => void;
  onOpenModelDrawer: () => void;
}

export const AgentLaunchList: React.FC<AgentLaunchListProps> = ({
  targetAgent,
  templates,
  cliToolById,
  previewScope,
  onChangeScope,
  onNewTemplate,
  onEditTemplate,
  onDeleteTemplate,
  onOpenModelDrawer,
}) => {
  const { t } = useI18n();
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const toggleExpand = (id: string) => {
    setExpandedIds(prev => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <section className="agent-cfg-launch-section">
      <div className="agent-cfg-section-bar">
        <div className="agent-cfg-section-heading">
          <h3 className="agent-cfg-section-title">{t('agents.preview.title')}</h3>
          <span className="agent-cfg-count-pill">{templates.length}</span>
        </div>

        <div className="agent-cfg-section-controls">
          <div className="template-modal-segmented">
            <button
              type="button"
              className={`template-modal-seg-btn ${previewScope === 'current' ? 'active' : ''}`}
              onClick={() => onChangeScope('current')}
            >
              {t('agents.preview.filterCurrent')}
            </button>
            <button
              type="button"
              className={`template-modal-seg-btn ${previewScope === 'all' ? 'active' : ''}`}
              onClick={() => onChangeScope('all')}
            >
              {t('agents.preview.filterAll')}
            </button>
          </div>

          <button
            type="button"
            className="btn btn-ghost agent-cfg-action-btn"
            onClick={onNewTemplate}
          >
            {t('agents.preview.newBtn')}
          </button>
        </div>
      </div>

      {templates.length === 0 ? (
        <div className="agent-cfg-empty-state">
          <p className="agent-cfg-empty-text">{t('agents.preview.empty')}</p>
          <div className="agent-cfg-empty-actions">
            <button
              type="button"
              className="btn btn-primary agent-cfg-action-btn"
              onClick={onOpenModelDrawer}
            >
              {t('agents.btn.configureModel')}
            </button>
            <button
              type="button"
              className="btn btn-ghost agent-cfg-action-btn"
              onClick={onNewTemplate}
            >
              {t('agents.preview.newBtn')}
            </button>
          </div>
        </div>
      ) : (
        <div className="agent-cfg-launch-list">
          {templates.map(tpl => {
            const tool = cliToolById.get(tpl.cli_id);
            const mergedArgs = mergeCliArgs(tool?.custom_args || [], tpl.args || []);
            const fullCmd = formatCommandLine([tool?.name || targetAgent, ...mergedArgs]);
            const envEntries = Object.entries(tpl.env || {});
            const isExpanded = Boolean(expandedIds[tpl.id]);

            return (
              <div key={tpl.id} className={`agent-cfg-launch-row ${isExpanded ? 'expanded' : ''}`}>
                <div className="agent-cfg-launch-row-main">
                  <div className="agent-cfg-launch-identity">
                    <AgentIcon
                      command={tool?.name || targetAgent}
                      cliPath={tool?.path}
                      name={tpl.name}
                      size={18}
                    />
                    <span className="agent-cfg-launch-name" title={tpl.name}>
                      {tpl.name}
                    </span>
                    {tool && <span className="agent-cfg-launch-chip">{tool.name}</span>}
                    {envEntries.length > 0 && (
                      <span className="agent-cfg-launch-chip muted">
                        {t('agents.preview.envCount', { count: envEntries.length })}
                      </span>
                    )}
                  </div>

                  <div className="agent-cfg-launch-actions">
                    <button
                      type="button"
                      className="agent-cfg-row-btn"
                      onClick={() => toggleExpand(tpl.id)}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? t('agents.preview.hideDetails') : t('agents.preview.showDetails')}
                    </button>
                    <button
                      type="button"
                      className="agent-cfg-row-btn"
                      onClick={() => onEditTemplate(tpl)}
                    >
                      {t('agents.preview.edit')}
                    </button>
                    <button
                      type="button"
                      className="agent-cfg-row-btn danger"
                      onClick={() => onDeleteTemplate(tpl)}
                    >
                      {t('agents.preview.delete')}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="agent-cfg-launch-details">
                    <div className="agent-cfg-launch-cmd" title={fullCmd}>
                      {fullCmd}
                    </div>
                    {envEntries.length > 0 && (
                      <div className="agent-cfg-launch-env-row">
                        {envEntries.map(([k, v]) => (
                          <span key={k} className="agent-cfg-launch-env-badge">
                            {k}={maskSensitiveEnvValue(k, v)}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
