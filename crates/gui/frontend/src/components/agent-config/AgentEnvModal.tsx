import React, { useEffect } from 'react';
import type { AgentDiscoveryStatus, CliInstallStatus } from '../../types';
import { useI18n } from '../../I18nContext';

interface AgentEnvModalProps {
  open: boolean;
  cliStatus: CliInstallStatus | null;
  installingCli: boolean;
  injectedPaths: string[];
  skillVersion: string;
  injectingSkill: boolean;
  discovery: AgentDiscoveryStatus | null;
  refreshing: boolean;
  onClose: () => void;
  onInstallCli: () => void;
  onInjectSkills: () => void;
  onRefresh: () => void;
  onOpenTerminal?: (cmd: string) => void;
}

export const AgentEnvModal: React.FC<AgentEnvModalProps> = ({
  open,
  cliStatus,
  installingCli,
  injectedPaths,
  skillVersion,
  injectingSkill,
  discovery,
  refreshing,
  onClose,
  onInstallCli,
  onInjectSkills,
  onRefresh,
  onOpenTerminal,
}) => {
  const { t } = useI18n();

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

  if (!open) return null;

  const cliReady = Boolean(cliStatus?.installed || cliStatus?.is_dev);
  const skillReady = injectedPaths.length > 0;
  const nodeReady = Boolean(discovery?.npm_installed);

  return (
    <div
      className="agent-cfg-env-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('agents.envSection')}
      onClick={onClose}
    >
      <div className="agent-cfg-env-modal" onClick={e => e.stopPropagation()}>
        <div className="agent-cfg-env-modal-header">
          <h3 className="agent-cfg-drawer-title">{t('agents.envSection')}</h3>
          <div className="agent-cfg-env-modal-header-actions">
            <button
              type="button"
              className="btn btn-ghost agent-cfg-action-btn"
              onClick={onRefresh}
              disabled={refreshing}
            >
              {refreshing ? t('agents.detecting') : t('agents.reDetect')}
            </button>
            <button
              type="button"
              className="btn-icon"
              onClick={onClose}
              aria-label={t('configEditor.close')}
            >
              ✕
            </button>
          </div>
        </div>

        <div className="agent-cfg-env-list">
          {/* loom CLI */}
          <div className="agent-cfg-env-item">
            <div className="agent-cfg-env-item-info">
              <div className="agent-cfg-env-item-title">
                <span className={`agent-cfg-status-dot ${cliReady ? 'ready' : 'update'}`} />
                <span>{t('agents.cliTitle')}</span>
                {cliStatus?.version && <code className="agent-cfg-code-tag">v{cliStatus.version}</code>}
              </div>
              <p className="agent-cfg-env-item-desc">
                {cliStatus?.is_dev
                  ? t('agents.devHint')
                  : cliReady
                    ? t('agents.status.ready')
                    : t('agents.cliMissing')}
              </p>
            </div>
            {!cliStatus?.is_dev && (
              <button
                type="button"
                className="btn btn-ghost agent-cfg-action-btn"
                onClick={onInstallCli}
                disabled={installingCli}
              >
                {installingCli ? t('agents.installing') : t('agents.installRepair')}
              </button>
            )}
          </div>

          {/* loom Skill */}
          <div className="agent-cfg-env-item">
            <div className="agent-cfg-env-item-info">
              <div className="agent-cfg-env-item-title">
                <span className={`agent-cfg-status-dot ${skillReady ? 'ready' : 'update'}`} />
                <span>{t('agents.skillTitle')}</span>
                <code className="agent-cfg-code-tag">v{skillVersion}</code>
              </div>
              <p className="agent-cfg-env-item-desc">
                {skillReady ? t('agents.status.ready') : t('agents.skillMissing')}
              </p>
            </div>
            <button
              type="button"
              className="btn btn-ghost agent-cfg-action-btn"
              onClick={onInjectSkills}
              disabled={injectingSkill}
            >
              {injectingSkill ? t('agents.injecting') : t('agents.manualInject')}
            </button>
          </div>

          {/* Node / npm */}
          {discovery && (
            <div className="agent-cfg-env-item">
              <div className="agent-cfg-env-item-info">
                <div className="agent-cfg-env-item-title">
                  <span className={`agent-cfg-status-dot ${nodeReady ? 'ready' : 'update'}`} />
                  <span>{t('agents.nodeTitle')}</span>
                </div>
                <p className="agent-cfg-env-item-desc">
                  {nodeReady ? t('agents.status.ready') : t('agents.nodeMissing')}
                </p>
              </div>
              {!nodeReady && (
                <button
                  type="button"
                  className="btn btn-ghost agent-cfg-action-btn"
                  onClick={() => onOpenTerminal?.(discovery.node_install_command)}
                >
                  {t('agents.btn.install')}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
