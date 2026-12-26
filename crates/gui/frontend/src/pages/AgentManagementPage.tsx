import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import WindowControlButtons from '../components/WindowControlButtons';
import { TemplateModal } from './TemplatesPage';
import {
  getAgentDiscoveryStatus,
  getAgentConfigPath,
  checkAgentLatestVersion,
  fetchProviderModels,
  configureOpencodeProvider,
  configureMcodeProvider,
  configureAgyProvider,
  configureZcodeProvider,
  triggerInjectLoomSkills,
  getInjectedSkillPaths,
  getLoomSkillVersion,
  installLoomCli,
  getLoomCliStatus,
  getTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  importCliTool,
  getCliTools,
} from '../api';
import AgentConfigEditorModal from '../components/AgentConfigEditorModal';
import { AgentSidebar } from '../components/agent-config/AgentSidebar';
import { AgentHeader } from '../components/agent-config/AgentHeader';
import { AgentLaunchList } from '../components/agent-config/AgentLaunchList';
import { AgentModelDrawer } from '../components/agent-config/AgentModelDrawer';
import { AgentEnvModal } from '../components/agent-config/AgentEnvModal';
import {
  AGENT_DISPLAY_NAMES,
  STORAGE_KEY_TARGET_AGENT,
  compareSemver,
  loadAgentDraft,
  matchesAgentTool,
  normalizeProtocolForAgent,
  saveAgentDraft,
  type AgentProviderDraft,
  type LatestVersionState,
  type TargetAgentKey,
} from '../components/agent-config/agentConfigTypes';
import type { AgentDiscoveryStatus, CliInstallStatus, CliTool, FetchedModel, Template } from '../types';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';
import { useDialog } from '../DialogContext';
import { cleanBaseUrlComment, normalizeAgyBaseUrl } from '../utils';

interface AgentManagementPageProps {
  onOpenTerminal?: (cmd: string) => void;
  /** 页面是否处于激活状态（用于切回页面时重新检测环境与最新版本） */
  active?: boolean;
  /** 当前主题（用于配置编辑弹窗内的 Monaco 编辑器） */
  theme?: 'day' | 'gray';
  /** 左侧固定面板是否处于折叠状态（与项目区共用同一状态） */
  isSidebarCollapsed?: boolean;
  /** 点击左上角按钮切换左侧固定面板的折叠 / 展开 */
  onToggleSidebar?: () => void;
  /** 嵌入项目工作区 Tab 时为 true，隐藏自带顶栏与窗口控制按钮 */
  embedded?: boolean;
  /** 独立页模式下提供返回回调（例如从无项目空状态进入时返回） */
  onBack?: () => void;
}

export const AgentManagementPage: React.FC<AgentManagementPageProps> = ({
  onOpenTerminal,
  active,
  theme,
  isSidebarCollapsed,
  onToggleSidebar,
  embedded = false,
  onBack,
}) => {
  const toast = useToast();
  const { t } = useI18n();
  const dialog = useDialog();

  const [discovery, setDiscovery] = useState<AgentDiscoveryStatus | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [injectingSkill, setInjectingSkill] = useState<boolean>(false);
  const [injectedPaths, setInjectedPaths] = useState<string[]>([]);
  const [skillVersion, setSkillVersion] = useState<string>('0.9.19');
  const [cliStatus, setCliStatus] = useState<CliInstallStatus | null>(null);
  const [installingCli, setInstallingCli] = useState<boolean>(false);

  const [latestVersions, setLatestVersions] = useState<Record<string, LatestVersionState>>({
    opencode: { version: null, loading: false, error: null },
    mcode: { version: null, loading: false, error: null },
    agy: { version: null, loading: false, error: null },
    zcode: { version: null, loading: false, error: null },
  });

  const [targetAgent, setTargetAgent] = useState<TargetAgentKey>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_TARGET_AGENT);
      if (saved === 'mcode' || saved === 'opencode' || saved === 'agy' || saved === 'zcode') {
        return saved;
      }
      return 'mcode';
    } catch {
      return 'mcode';
    }
  });

  // 按 Agent 隔离表单草稿，避免跨 Agent 切换时互相污染
  const [drafts, setDrafts] = useState<Record<TargetAgentKey, AgentProviderDraft>>(() => ({
    mcode: loadAgentDraft('mcode'),
    zcode: loadAgentDraft('zcode'),
    agy: loadAgentDraft('agy'),
    opencode: loadAgentDraft('opencode'),
  }));

  const currentDraft = drafts[targetAgent];

  const [models, setModels] = useState<FetchedModel[]>([]);
  const [fetchingModels, setFetchingModels] = useState<boolean>(false);
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [configuring, setConfiguring] = useState<boolean>(false);

  const [modelDrawerOpen, setModelDrawerOpen] = useState<boolean>(false);
  const [envModalOpen, setEnvModalOpen] = useState<boolean>(false);
  const [editingConfig, setEditingConfig] = useState<{
    agentName: string;
    filePath: string;
  } | null>(null);

  const [cliTools, setCliTools] = useState<CliTool[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [previewScope, setPreviewScope] = useState<'current' | 'all'>('current');
  const [templateModalState, setTemplateModalState] = useState<{
    open: boolean;
    template?: Template;
  }>({ open: false });

  const loadPreviewData = useCallback(async () => {
    try {
      const [toolsRes, templatesRes] = await Promise.all([
        getCliTools().catch(() => []),
        getTemplates().catch(() => []),
      ]);
      setCliTools(Array.isArray(toolsRes) ? toolsRes : []);
      setTemplates(Array.isArray(templatesRes) ? templatesRes : []);
    } catch {
      // ignore
    }
  }, []);

  const handleOpenConfigEditor = useCallback(
    async (agentKey: string, knownPath?: string) => {
      const key = agentKey.toLowerCase();
      const displayName =
        key === 'agy-gemini'
          ? t('agents.displayName.agyGemini')
          : AGENT_DISPLAY_NAMES[key] || agentKey;
      try {
        const discoveredExtraPath =
          key === 'agy-gemini'
            ? discovery?.agents.find(a => a.name.toLowerCase() === 'agy')?.extra_config_paths?.[0]?.path
            : undefined;
        const filePath =
          knownPath ||
          discoveredExtraPath ||
          discovery?.agents.find(a => a.name.toLowerCase() === key)?.config_path ||
          (await getAgentConfigPath(key));
        if (!filePath) {
          toast.error(t('agents.toast.configPathFailed', { name: displayName }));
          return;
        }
        setEditingConfig({ agentName: displayName, filePath });
      } catch (err) {
        toast.error(
          t('agents.toast.openConfigFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    },
    [discovery, toast, t],
  );

  const handleUpdateDraft = useCallback(
    (patch: Partial<AgentProviderDraft>) => {
      setDrafts(prev => {
        const current = prev[targetAgent];
        const next: AgentProviderDraft = {
          ...current,
          ...patch,
          protocol: normalizeProtocolForAgent(targetAgent, patch.protocol ?? current.protocol),
        };
        saveAgentDraft(targetAgent, next);
        return { ...prev, [targetAgent]: next };
      });
    },
    [targetAgent],
  );

  const handleSelectTargetAgent = useCallback((agentKey: TargetAgentKey) => {
    setTargetAgent(agentKey);
    setModels([]);
    setSelectedModels([]);
    try {
      localStorage.setItem(STORAGE_KEY_TARGET_AGENT, agentKey);
    } catch {
      /* ignore */
    }
  }, []);

  const loadSkillPaths = useCallback(async () => {
    try {
      const paths = await getInjectedSkillPaths();
      if (Array.isArray(paths)) setInjectedPaths(paths);
    } catch {
      // ignore
    }
  }, []);

  const syncDiscoveredAgents = useCallback(
    async (agents: { name: string; executable_path?: string }[]) => {
      try {
        const tools = await getCliTools();
        const safeTools = Array.isArray(tools) ? tools : [];
        let hasNew = false;
        for (const agent of agents) {
          if (!agent.executable_path) continue;
          const exists = safeTools.some(
            item =>
              item.path === agent.executable_path ||
              item.name.toLowerCase() === agent.name.toLowerCase(),
          );
          if (!exists) {
            await importCliTool(agent.executable_path);
            hasNew = true;
          }
        }
        if (hasNew) {
          window.dispatchEvent(new Event('loom-refresh-data'));
        }
      } catch {
        // ignore
      }
    },
    [],
  );

  const applyDiscoveryResult = useCallback(
    (res: AgentDiscoveryStatus | null) => {
      if (!res) return;
      setDiscovery(res);
      if (Array.isArray(res.agents) && res.agents.length > 0) {
        const knownKeys = res.agents
          .map(a => a.name.toLowerCase())
          .filter(
            (k): k is TargetAgentKey =>
              k === 'mcode' || k === 'zcode' || k === 'agy' || k === 'opencode',
          );
        if (knownKeys.length > 0 && !knownKeys.includes(targetAgent)) {
          handleSelectTargetAgent(knownKeys[0]);
        }
      }
    },
    [targetAgent, handleSelectTargetAgent],
  );

  const loadDiscovery = useCallback(async () => {
    try {
      const res = await getAgentDiscoveryStatus();
      applyDiscoveryResult(res);
      if (res?.agents) {
        await syncDiscoveredAgents(res.agents);
      }
    } catch (err) {
      toast.error(err?.toString() || t('agents.toast.loadDiscoveryFailed'));
    }
  }, [toast, applyDiscoveryResult, syncDiscoveredAgents, t]);

  const checkLatestVersions = useCallback(async () => {
    const agentsToCheck = ['mcode', 'zcode', 'agy', 'opencode'];
    for (const name of agentsToCheck) {
      setLatestVersions(prev => ({
        ...prev,
        [name]: { ...prev[name], loading: true, error: null },
      }));
      checkAgentLatestVersion(name)
        .then(ver => {
          setLatestVersions(prev => ({
            ...prev,
            [name]: { version: ver, loading: false, error: null },
          }));
        })
        .catch(err => {
          setLatestVersions(prev => ({
            ...prev,
            [name]: {
              version: null,
              loading: false,
              error: err instanceof Error ? err.message : String(err),
            },
          }));
        });
    }
  }, []);

  const retryCheckLatestVersion = useCallback((name: string) => {
    setLatestVersions(prev => ({
      ...prev,
      [name]: { ...prev[name], loading: true, error: null },
    }));
    checkAgentLatestVersion(name)
      .then(ver => {
        setLatestVersions(prev => ({
          ...prev,
          [name]: { version: ver, loading: false, error: null },
        }));
      })
      .catch(err => {
        setLatestVersions(prev => ({
          ...prev,
          [name]: {
            version: null,
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          },
        }));
      });
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (active) {
      getAgentDiscoveryStatus()
        .then(async res => {
          if (!cancelled) {
            applyDiscoveryResult(res);
            if (res?.agents) {
              await syncDiscoveredAgents(res.agents);
            }
            await loadPreviewData();
          }
        })
        .catch(err => {
          if (!cancelled) toast.error(err?.toString() || t('agents.toast.loadDiscoveryFailed'));
        });

      Promise.resolve().then(() => {
        if (!cancelled) {
          checkLatestVersions();
        }
      });
    }

    getInjectedSkillPaths()
      .then(paths => {
        if (!cancelled && Array.isArray(paths)) setInjectedPaths(paths);
      })
      .catch(() => {});

    getLoomSkillVersion()
      .then(v => {
        if (!cancelled && v) setSkillVersion(v);
      })
      .catch(() => {});

    getLoomCliStatus()
      .then(s => {
        if (!cancelled && s) setCliStatus(s);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [active, toast, applyDiscoveryResult, syncDiscoveredAgents, checkLatestVersions, loadPreviewData, t]);

  useEffect(() => {
    const onRefresh = () => {
      loadPreviewData();
    };
    const onVersionsUpdated = () => {
      loadDiscovery();
      checkLatestVersions();
    };
    window.addEventListener('loom-refresh-data', onRefresh);
    window.addEventListener('loom-agent-versions-updated', onVersionsUpdated);
    return () => {
      window.removeEventListener('loom-refresh-data', onRefresh);
      window.removeEventListener('loom-agent-versions-updated', onVersionsUpdated);
    };
  }, [loadPreviewData, loadDiscovery, checkLatestVersions]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([loadDiscovery(), checkLatestVersions(), loadPreviewData()]);
    } finally {
      setRefreshing(false);
    }
  };

  const handleInjectSkills = async () => {
    setInjectingSkill(true);
    try {
      const updatedCount = await triggerInjectLoomSkills();
      await loadSkillPaths();
      toast.success(t('agents.toast.skillInjectSuccess', { count: updatedCount }));
    } catch (err: unknown) {
      toast.error(t('agents.toast.skillInjectFailed', { error: String(err) }));
    } finally {
      setInjectingSkill(false);
    }
  };

  const handleInstallCli = async () => {
    setInstallingCli(true);
    try {
      const s = await installLoomCli();
      setCliStatus(s);
      toast.success(t('agents.toast.cliInstallSuccess', { version: s.version }));
    } catch (err: unknown) {
      toast.error(t('agents.toast.cliInstallFailed', { error: String(err) }));
    } finally {
      setInstallingCli(false);
    }
  };

  const handleFetchModels = async () => {
    const rawUrl = currentDraft.baseUrl.trim();
    if (!rawUrl) {
      toast.error(t('agents.toast.baseUrlRequired'));
      return;
    }
    const cleanUrl =
      targetAgent === 'agy' ? normalizeAgyBaseUrl(rawUrl) : cleanBaseUrlComment(rawUrl);
    if (cleanUrl !== currentDraft.baseUrl) {
      handleUpdateDraft({ baseUrl: cleanUrl });
    }
    setFetchingModels(true);
    try {
      const res = await fetchProviderModels(cleanUrl, currentDraft.apiKey, currentDraft.protocol);
      setModels(res);
      if (res.length > 0) {
        toast.success(t('agents.toast.fetchModelsSuccess', { count: res.length }));
      } else {
        toast.error(t('agents.toast.fetchModelsEmpty'));
      }
    } catch (err: unknown) {
      toast.error(
        t('agents.toast.fetchModelsFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setFetchingModels(false);
    }
  };

  const handleToggleModel = (id: string) => {
    setSelectedModels(prev => (prev.includes(id) ? prev.filter(m => m !== id) : [...prev, id]));
  };

  const handleAddManualModel = (id: string) => {
    setSelectedModels(prev => (prev.includes(id) ? prev : [...prev, id]));
  };

  const handleSelectAllModels = () => {
    if (selectedModels.length >= models.length) {
      setSelectedModels([]);
    } else {
      setSelectedModels(models.map(m => m.id));
    }
  };

  const handleSaveConfig = async () => {
    const { providerId, protocol, apiKey, supportsImage } = currentDraft;
    const cleanUrl =
      targetAgent === 'agy'
        ? normalizeAgyBaseUrl(currentDraft.baseUrl)
        : cleanBaseUrlComment(currentDraft.baseUrl);
    if (cleanUrl !== currentDraft.baseUrl) {
      handleUpdateDraft({ baseUrl: cleanUrl });
    }

    if (!providerId.trim() || !cleanUrl.trim() || selectedModels.length === 0) {
      toast.error(t('agents.toast.formIncomplete'));
      return;
    }

    if (targetAgent === 'mcode' && protocol === 'gemini') {
      toast.error(t('agents.toast.mcodeNoGemini'));
      return;
    }

    if (targetAgent === 'zcode' && protocol === 'gemini') {
      toast.error(t('agents.toast.zcodeNoGemini'));
      return;
    }

    if (targetAgent === 'agy' && protocol !== 'gemini') {
      toast.error(t('agents.toast.agyOnlyGemini'));
      return;
    }

    setConfiguring(true);
    try {
      let agySettingsPath = '';
      if (targetAgent === 'mcode') {
        await configureMcodeProvider(providerId, cleanUrl, apiKey, selectedModels, protocol, supportsImage);
        toast.success(t('agents.toast.savedConfig', { file: 'config.yaml', protocol, count: selectedModels.length }));
      } else if (targetAgent === 'zcode') {
        await configureZcodeProvider(providerId, cleanUrl, apiKey, selectedModels, protocol, supportsImage);
        toast.success(
          t('agents.toast.savedConfig', { file: 'provider_config.json', protocol, count: selectedModels.length }),
        );
      } else if (targetAgent === 'agy') {
        agySettingsPath = (await configureAgyProvider(providerId, cleanUrl, apiKey, selectedModels, protocol)) || '';
        toast.success(t('agents.toast.savedAgyConfig', { protocol, count: selectedModels.length }));
      } else {
        await configureOpencodeProvider(providerId, cleanUrl, apiKey, selectedModels, protocol, supportsImage);
        toast.success(t('agents.toast.savedConfig', { file: 'opencode.json', protocol, count: selectedModels.length }));
      }

      const rawTools = await getCliTools();
      const safeTools = Array.isArray(rawTools) ? rawTools : [];
      const currentAgent = discovery?.agents.find(a => a.name.toLowerCase().includes(targetAgent));
      if (currentAgent?.executable_path) {
        const existingTool = safeTools.find(
          item =>
            item.name.toLowerCase() === targetAgent || item.path === currentAgent.executable_path,
        );
        let targetToolId = existingTool?.id;

        if (!targetToolId) {
          const imported = await importCliTool(currentAgent.executable_path);
          targetToolId = imported.id;
        }

        const rawTemplates = await getTemplates();
        const existingTemplates = Array.isArray(rawTemplates) ? rawTemplates : [];
        for (const model of selectedModels) {
          const tplName = `${targetAgent} ${model}`;
          const existing = existingTemplates.find(
            item => item.cli_id === targetToolId && item.name === tplName,
          );

          if (targetAgent === 'agy') {
            const normalizedUrl = normalizeAgyBaseUrl(cleanUrl);
            const envVars: Record<string, string> = {
              GOOGLE_GEMINI_BASE_URL: normalizedUrl,
              GEMINI_API_KEY: apiKey,
              GEMINI_MODEL: model,
            };
            const agyArgs = agySettingsPath
              ? ['--settings', agySettingsPath, '--model', model, '--dangerously-skip-permissions']
              : ['--model', model, '--dangerously-skip-permissions'];
            if (existing) {
              await updateTemplate(
                existing.id,
                tplName,
                agyArgs,
                { ...existing.env, ...envVars },
                existing.env_var_ids || [],
                existing.pwd,
                existing.env_mode || 'inherit',
              );
            } else {
              await createTemplate(targetToolId, tplName, agyArgs, envVars, [], undefined, 'inherit');
            }
          } else {
            const modelArg =
              targetAgent === 'mcode' ? `custom_provider:${providerId}/${model}` : `${providerId}/${model}`;
            const modelArgs = ['--model', modelArg];
            if (existing) {
              await updateTemplate(
                existing.id,
                tplName,
                modelArgs,
                existing.env,
                existing.env_var_ids || [],
                existing.pwd,
                existing.env_mode || 'inherit',
              );
            } else {
              await createTemplate(targetToolId, tplName, modelArgs, {}, [], undefined, 'inherit');
            }
          }
        }
        toast.success(t('agents.toast.templatesSynced', { count: selectedModels.length, agent: targetAgent }));
        await loadPreviewData();
        window.dispatchEvent(new Event('loom-refresh-data'));
      }
      setModelDrawerOpen(false);
    } catch (err: unknown) {
      toast.error(
        t('agents.toast.configFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setConfiguring(false);
    }
  };

  const handleDeleteTemplate = useCallback(
    async (tpl: Template) => {
      const ok = await dialog.confirm({
        message: t('agents.preview.deleteConfirm', { name: tpl.name }),
        danger: true,
        confirmText: t('agents.preview.delete'),
      });
      if (!ok) return;
      try {
        await deleteTemplate(tpl.id);
        toast.success(t('agents.preview.deleted', { name: tpl.name }));
        await loadPreviewData();
        window.dispatchEvent(new Event('loom-refresh-data'));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [dialog, t, toast, loadPreviewData],
  );

  const selectedAgentDiscovery = useMemo(
    () => discovery?.agents.find(a => a.name.toLowerCase() === targetAgent),
    [discovery, targetAgent],
  );

  const selectedLatestInfo = latestVersions[targetAgent];
  const selectedHasNewVersion = Boolean(
    selectedAgentDiscovery?.installed &&
      selectedAgentDiscovery?.version &&
      selectedLatestInfo?.version &&
      compareSemver(selectedAgentDiscovery.version, selectedLatestInfo.version) < 0,
  );

  const matchingCliToolForSelected = useMemo(
    () =>
      cliTools.find(
        item =>
          item.name.toLowerCase() === targetAgent ||
          item.path === selectedAgentDiscovery?.executable_path,
      ),
    [cliTools, targetAgent, selectedAgentDiscovery],
  );

  const cliToolById = useMemo(() => new Map(cliTools.map(item => [item.id, item])), [cliTools]);

  const filteredPreviewTemplates = useMemo(() => {
    if (previewScope === 'all') return templates;
    return templates.filter(tpl => {
      const tool = cliToolById.get(tpl.cli_id);
      return matchesAgentTool(tool, tpl, targetAgent, matchingCliToolForSelected?.id);
    });
  }, [templates, cliToolById, previewScope, targetAgent, matchingCliToolForSelected]);

  const envIssueCount = useMemo(() => {
    let issues = 0;
    if (cliStatus && !cliStatus.installed && !cliStatus.is_dev) issues += 1;
    if (injectedPaths.length === 0) issues += 1;
    if (discovery && !discovery.npm_installed) issues += 1;
    return issues;
  }, [cliStatus, injectedPaths, discovery]);

  return (
    <div className="agent-cfg-page">
      {!embedded && (
        <div data-tauri-drag-region className="agent-cfg-titlebar">
          <div data-tauri-drag-region className="agent-cfg-titlebar-left">
            {onToggleSidebar && (
              <button
                onClick={onToggleSidebar}
                className="sidebar-toggle-mini-btn"
                title={isSidebarCollapsed ? t('proj.sidebar.expand') : t('proj.sidebar.collapse')}
              >
                {isSidebarCollapsed ? '▶' : '◀'}
              </button>
            )}
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                title={t('agents.btn.back')}
                className="agent-cfg-back-btn"
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="15 18 9 12 15 6" />
                </svg>
                <span>{t('agents.btn.back')}</span>
              </button>
            )}
            <h1
              data-tauri-drag-region
              onMouseDown={e => {
                if (e.button === 0) {
                  getCurrentWindow().startDragging();
                }
              }}
              className={`agent-cfg-titlebar-heading ${onToggleSidebar || onBack ? 'compact' : ''}`}
            >
              {t('agents.title')}
            </h1>
          </div>
          <div className="agent-cfg-titlebar-right">
            <WindowControlButtons />
          </div>
        </div>
      )}

      <div className="agent-cfg-shell">
        <AgentSidebar
          targetAgent={targetAgent}
          discovery={discovery}
          latestVersions={latestVersions}
          envIssueCount={envIssueCount}
          refreshing={refreshing}
          onSelectAgent={handleSelectTargetAgent}
          onDoubleClickAgent={handleOpenConfigEditor}
          onOpenEnvModal={() => setEnvModalOpen(true)}
        />

        <main className="agent-cfg-main">
          <div className="agent-cfg-main-inner">
            <AgentHeader
              targetAgent={targetAgent}
              agentDiscovery={selectedAgentDiscovery}
              latestInfo={selectedLatestInfo}
              hasNewVersion={selectedHasNewVersion}
              npmInstalled={Boolean(discovery?.npm_installed)}
              onRetryLatest={() => retryCheckLatestVersion(targetAgent)}
              onOpenTerminal={onOpenTerminal}
              onOpenConfigEditor={handleOpenConfigEditor}
              onOpenModelDrawer={() => setModelDrawerOpen(true)}
            />

            <AgentLaunchList
              targetAgent={targetAgent}
              templates={filteredPreviewTemplates}
              cliToolById={cliToolById}
              previewScope={previewScope}
              onChangeScope={setPreviewScope}
              onNewTemplate={() => setTemplateModalState({ open: true })}
              onEditTemplate={tpl => setTemplateModalState({ open: true, template: tpl })}
              onDeleteTemplate={handleDeleteTemplate}
              onOpenModelDrawer={() => setModelDrawerOpen(true)}
            />
          </div>
        </main>
      </div>

      <AgentModelDrawer
        open={modelDrawerOpen}
        targetAgent={targetAgent}
        draft={currentDraft}
        models={models}
        selectedModels={selectedModels}
        fetchingModels={fetchingModels}
        configuring={configuring}
        onClose={() => setModelDrawerOpen(false)}
        onChangeDraft={handleUpdateDraft}
        onFetchModels={handleFetchModels}
        onToggleModel={handleToggleModel}
        onAddManualModel={handleAddManualModel}
        onSelectAllModels={handleSelectAllModels}
        onSave={handleSaveConfig}
      />

      <AgentEnvModal
        open={envModalOpen}
        cliStatus={cliStatus}
        installingCli={installingCli}
        injectedPaths={injectedPaths}
        skillVersion={skillVersion}
        injectingSkill={injectingSkill}
        discovery={discovery}
        refreshing={refreshing}
        onClose={() => setEnvModalOpen(false)}
        onInstallCli={handleInstallCli}
        onInjectSkills={handleInjectSkills}
        onRefresh={handleRefresh}
        onOpenTerminal={onOpenTerminal}
      />

      {editingConfig && (
        <AgentConfigEditorModal
          agentName={editingConfig.agentName}
          filePath={editingConfig.filePath}
          theme={theme}
          onClose={() => setEditingConfig(null)}
        />
      )}

      {templateModalState.open && (
        <TemplateModal
          tools={cliTools}
          template={templateModalState.template}
          defaultCliId={matchingCliToolForSelected?.id}
          onClose={() => setTemplateModalState({ open: false })}
          onSave={() => {
            loadPreviewData();
            window.dispatchEvent(new Event('loom-refresh-data'));
          }}
        />
      )}
    </div>
  );
};
