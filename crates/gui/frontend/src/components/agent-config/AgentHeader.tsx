import React from 'react';
import { AgentIcon } from '../AgentIcon';
import type { SingleAgentDiscovery } from '../../types';
import { useI18n } from '../../I18nContext';
import {
  AGENT_CONFIG_FILENAMES,
  AGENT_DISPLAY_NAMES,
  type LatestVersionState,
  type TargetAgentKey,
} from './agentConfigTypes';

interface AgentHeaderProps {
  targetAgent: TargetAgentKey;
  agentDiscovery?: SingleAgentDiscovery;
  latestInfo?: LatestVersionState;
  hasNewVersion: boolean;
  npmInstalled: boolean;
  onRetryLatest: () => void;
  onOpenTerminal?: (cmd: string) => void;
  onOpenConfigEditor: (agentKey: string, knownPath?: string) => void;
  onOpenModelDrawer: () => void;
}

export const AgentHeader: React.FC<AgentHeaderProps> = ({
  targetAgent,
  agentDiscovery,
  latestInfo,
  hasNewVersion,
  npmInstalled,
  onRetryLatest,
  onOpenTerminal,
  onOpenConfigEditor,
  onOpenModelDrawer,
}) => {
  const { t } = useI18n();
  const displayName = AGENT_DISPLAY_NAMES[targetAgent];
  const installed = Boolean(agentDiscovery?.installed);

  const canInstallDirectly =
    agentDiscovery && (!agentDiscovery.install_command.startsWith('npm') || npmInstalled);

  return (
    <header className="agent-cfg-header">
      <div className="agent-cfg-header-main">
        <div className="agent-cfg-header-identity">
          <AgentIcon command={targetAgent} size={28} />
          <div className="agent-cfg-header-title-group">
            <div className="agent-cfg-header-title-row">
              <h2 className="agent-cfg-header-title">{displayName}</h2>
              {agentDiscovery && (
                <span className="agent-cfg-header-version">
                  {installed
                    ? agentDiscovery.version
                      ? `v${agentDiscovery.version}`
                      : t('agents.version.unknown')
                    : t('agents.version.notInstalled')}
                </span>
              )}
            </div>

            <div className="agent-cfg-header-status-row">
              {agentDiscovery && !installed && (
                canInstallDirectly ? (
                  <button
                    type="button"
                    className="agent-cfg-inline-action"
                    onClick={() => onOpenTerminal?.(agentDiscovery.install_command)}
                  >
                    {t('agents.btn.install')}
                  </button>
                ) : (
                  <span className="agent-cfg-inline-warn">{t('agents.btn.needNode')}</span>
                )
              )}

              {hasNewVersion && agentDiscovery && (
                <span className="agent-cfg-update-pill">
                  <span>
                    {t('agents.updateBanner', {
                      latest: latestInfo?.version || '',
                      current: agentDiscovery.version || '',
                    })}
                  </span>
                  <button
                    type="button"
                    className="agent-cfg-inline-action"
                    onClick={() =>
                      onOpenTerminal?.(
                        agentDiscovery.update_command ||
                          (targetAgent === 'agy' ? 'agy update' : agentDiscovery.install_command),
                      )
                    }
                  >
                    {t('agents.btn.update')}
                  </button>
                </span>
              )}

              {!hasNewVersion && latestInfo?.error && (
                <span className="agent-cfg-inline-muted">
                  {t('agents.version.checkFailed')}
                  <button
                    type="button"
                    className="agent-cfg-inline-action"
                    onClick={onRetryLatest}
                  >
                    {t('agents.btn.retry')}
                  </button>
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="agent-cfg-header-actions">
          <button
            type="button"
            className="btn btn-ghost agent-cfg-action-btn"
            onClick={() => onOpenConfigEditor(targetAgent, agentDiscovery?.config_path)}
            title={t('agents.btn.editFile', { file: AGENT_CONFIG_FILENAMES[targetAgent] })}
          >
            {t('agents.btn.editConfig')}
          </button>

          {targetAgent === 'agy' && (
            <button
              type="button"
              className="btn btn-ghost agent-cfg-action-btn"
              onClick={() => onOpenConfigEditor('agy-gemini')}
              title={t('agents.editAgyGeminiTip')}
            >
              {t('agents.btn.editFile', { file: 'settings.gemini.json' })}
            </button>
          )}

          <button
            type="button"
            className="btn btn-primary agent-cfg-action-btn"
            onClick={onOpenModelDrawer}
          >
            {t('agents.btn.configureModel')}
          </button>
        </div>
      </div>
    </header>
  );
};
