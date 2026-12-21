import React from 'react';
import { AgentIcon } from '../AgentIcon';
import type { AgentDiscoveryStatus } from '../../types';
import { useI18n } from '../../I18nContext';
import {
  AGENT_LIST,
  compareSemver,
  type LatestVersionState,
  type TargetAgentKey,
} from './agentConfigTypes';

interface AgentSidebarProps {
  targetAgent: TargetAgentKey;
  discovery: AgentDiscoveryStatus | null;
  latestVersions: Record<string, LatestVersionState>;
  envIssueCount: number;
  refreshing: boolean;
  onSelectAgent: (key: TargetAgentKey) => void;
  onDoubleClickAgent: (key: TargetAgentKey, configPath?: string) => void;
  onOpenEnvModal: () => void;
}

export const AgentSidebar: React.FC<AgentSidebarProps> = ({
  targetAgent,
  discovery,
  latestVersions,
  envIssueCount,
  refreshing,
  onSelectAgent,
  onDoubleClickAgent,
  onOpenEnvModal,
}) => {
  const { t } = useI18n();

  const handleListWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    }
  };

  return (
    <aside className="agent-cfg-sidebar" aria-label={t('agents.selectTargetLabel')}>
      <div className="agent-cfg-sidebar-list" onWheel={handleListWheel}>
        {AGENT_LIST.map(agentItem => {
          const disc = discovery?.agents.find(a => a.name.toLowerCase() === agentItem.key);
          const latestInfo = latestVersions[agentItem.key];
          const isSelected = targetAgent === agentItem.key;
          const hasNewVersion = Boolean(
            disc?.installed &&
              disc?.version &&
              latestInfo?.version &&
              compareSemver(disc.version, latestInfo.version) < 0,
          );
          const isLatest = Boolean(
            disc?.installed &&
              disc?.version &&
              latestInfo?.version &&
              compareSemver(disc.version, latestInfo.version) >= 0,
          );

          const statusTone = hasNewVersion
            ? 'update'
            : disc?.installed
              ? 'ready'
              : 'missing';

          return (
            <button
              key={agentItem.key}
              type="button"
              className={`agent-cfg-nav-item ${isSelected ? 'active' : ''}`}
              onClick={() => onSelectAgent(agentItem.key)}
              onDoubleClick={() => onDoubleClickAgent(agentItem.key, disc?.config_path)}
              title={t('agents.agentCardTip')}
            >
              <AgentIcon command={agentItem.key} size={20} />
              <div className="agent-cfg-nav-meta">
                <div className="agent-cfg-nav-row">
                  <span className="agent-cfg-nav-name">{agentItem.label}</span>
                  <span
                    className={`agent-cfg-status-dot ${statusTone}`}
                    aria-label={
                      hasNewVersion
                        ? t('agents.badge.updateAvailable')
                        : isLatest
                          ? t('agents.badge.latest')
                          : disc?.installed
                            ? t('agents.status.ready')
                            : t('agents.version.notInstalled')
                    }
                  />
                </div>
                <div className="agent-cfg-nav-sub">
                  <span className="agent-cfg-nav-ver">
                    {disc?.installed
                      ? disc.version
                        ? `v${disc.version}`
                        : t('agents.version.unknown')
                      : t('agents.version.notInstalled')}
                  </span>
                  {hasNewVersion && (
                    <span className="agent-cfg-nav-tag update">
                      {t('agents.badge.updateAvailable')}
                    </span>
                  )}
                  {isLatest && (
                    <span className="agent-cfg-nav-tag latest">
                      {t('agents.badge.latest')}
                    </span>
                  )}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <div className="agent-cfg-sidebar-footer">
        <button
          type="button"
          className={`agent-cfg-env-trigger ${envIssueCount > 0 ? 'warn' : 'ok'}`}
          onClick={onOpenEnvModal}
        >
          <span className={`agent-cfg-status-dot ${envIssueCount > 0 ? 'update' : 'ready'}`} />
          <span className="agent-cfg-env-trigger-text">
            {refreshing
              ? t('agents.detecting')
              : envIssueCount > 0
                ? t('agents.env.issuesCount', { count: envIssueCount })
                : t('agents.env.allReady')}
          </span>
          <span className="agent-cfg-env-trigger-action">{t('agents.envSection')}</span>
        </button>
      </div>
    </aside>
  );
};
