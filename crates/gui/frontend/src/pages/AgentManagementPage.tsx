import React, { useState, useEffect, useCallback } from 'react';
import { getCurrentWindow } from "@tauri-apps/api/window";
import WindowControlButtons from '../components/WindowControlButtons';
import { getAgentDiscoveryStatus, getAgentConfigPath, checkAgentLatestVersion, fetchProviderModels, configureOpencodeProvider, configureMcodeProvider, configureAgyProvider, configureZcodeProvider, triggerInjectLoomSkills, getInjectedSkillPaths, getLoomSkillVersion, installLoomCli, getLoomCliStatus, getTemplates, createTemplate, updateTemplate, importCliTool, getCliTools, openUrl } from '../api';
import AgentConfigEditorModal from '../components/AgentConfigEditorModal';
import type { AgentDiscoveryStatus, CliInstallStatus, FetchedModel } from '../types';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';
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

interface LatestVersionState {
  version: string | null;
  loading: boolean;
  error: string | null;
}

function compareSemver(v1?: string | null, v2?: string | null): number {
  if (!v1 || !v2) return 0;
  const parse = (v: string) => v.replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const p1 = parse(v1);
  const p2 = parse(v2);
  for (let i = 0; i < Math.max(p1.length, p2.length); i++) {
    const a = p1[i] ?? 0;
    const b = p2[i] ?? 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return 0;
}

const STORAGE_KEY_TARGET_AGENT = 'loom_auto_config_target_agent';
const STORAGE_KEY_PROVIDER_ID = 'loom_opencode_provider_id';
const STORAGE_KEY_PROTOCOL = 'loom_opencode_protocol';
const STORAGE_KEY_BASE_URL = 'loom_opencode_base_url';
const STORAGE_KEY_API_KEY = 'loom_opencode_api_key';

const AGENT_DISPLAY_NAMES: Record<string, string> = {
  mcode: 'MiniMax Code',
  zcode: 'ZCode',
  agy: 'Antigravity CLI',
  opencode: 'OpenCode',
};

const AGENT_CONFIG_FILENAMES: Record<'mcode' | 'zcode' | 'agy' | 'opencode', string> = {
  mcode: 'config.yaml',
  zcode: 'provider_config.json',
  agy: 'settings.json',
  opencode: 'opencode.json',
};

/** 「保存并绑定」按钮上标注的目标配置文件名：agy 实际写入的是独立的 settings.gemini.json。 */
const AGENT_SAVE_CONFIG_FILENAMES: Record<'mcode' | 'zcode' | 'agy' | 'opencode', string> = {
  mcode: 'config.yaml',
  zcode: 'provider_config.json',
  agy: 'settings.gemini.json',
  opencode: 'opencode.json',
};

export const AgentManagementPage: React.FC<AgentManagementPageProps> = ({ onOpenTerminal, active, theme, isSidebarCollapsed, onToggleSidebar, embedded = false, onBack }) => {
  const toast = useToast();
  const { t } = useI18n();

  const [discovery, setDiscovery] = useState<AgentDiscoveryStatus | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [injectingSkill, setInjectingSkill] = useState<boolean>(false);
  const [injectedPaths, setInjectedPaths] = useState<string[]>([]);
  const [skillVersion, setSkillVersion] = useState<string>('0.8.28');
  const [cliStatus, setCliStatus] = useState<CliInstallStatus | null>(null);
  const [installingCli, setInstallingCli] = useState<boolean>(false);

  // opencode / mcode / agy / zcode 最新版本检测状态（仅切入本页时触发）
  const [latestVersions, setLatestVersions] = useState<Record<string, LatestVersionState>>({
    opencode: { version: null, loading: false, error: null },
    mcode: { version: null, loading: false, error: null },
    agy: { version: null, loading: false, error: null },
    zcode: { version: null, loading: false, error: null },
  });

  // Target Agent selection (opencode / mcode / agy / zcode)
  const [targetAgent, setTargetAgent] = useState<'opencode' | 'mcode' | 'agy' | 'zcode'>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_TARGET_AGENT);
      if (saved === 'mcode' || saved === 'opencode' || saved === 'agy' || saved === 'zcode') {
        return saved;
      }
      return 'opencode';
    } catch {
      return 'opencode';
    }
  });

  // Provider config states with local persistence
  const [providerId, setProviderId] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_PROVIDER_ID) || 'loom';
    } catch {
      return 'loom';
    }
  });
  const [protocol, setProtocol] = useState<'openai' | 'anthropic' | 'gemini'>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_PROTOCOL);
      if (saved === 'anthropic' || saved === 'gemini' || saved === 'openai') {
        return saved;
      }
      return 'openai';
    } catch {
      return 'openai';
    }
  });
  const [baseUrl, setBaseUrl] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_BASE_URL) || '';
    } catch {
      return '';
    }
  });
  const [apiKey, setApiKey] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_API_KEY) || '';
    } catch {
      return '';
    }
  });
  const [models, setModels] = useState<FetchedModel[]>([]);
  const [fetchingModels, setFetchingModels] = useState<boolean>(false);
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [configuring, setConfiguring] = useState<boolean>(false);
  const [editingConfig, setEditingConfig] = useState<{
    agentName: string;
    filePath: string;
  } | null>(null);

  const handleOpenConfigEditor = useCallback(async (agentKey: string, knownPath?: string) => {
    const key = agentKey.toLowerCase();
    const displayName =
      key === 'agy-gemini'
        ? t('agents.displayName.agyGemini')
        : AGENT_DISPLAY_NAMES[key] || agentKey;
    try {
      const discoveredExtraPath =
        key === 'agy-gemini'
          ? discovery?.agents.find((a) => a.name.toLowerCase() === 'agy')?.extra_config_paths?.[0]?.path
          : undefined;
      const filePath =
        knownPath ||
        discoveredExtraPath ||
        discovery?.agents.find((a) => a.name.toLowerCase() === key)?.config_path ||
        (await getAgentConfigPath(key));
      if (!filePath) {
        toast.error(t('agents.toast.configPathFailed', { name: displayName }));
        return;
      }
      setEditingConfig({ agentName: displayName, filePath });
    } catch (err) {
      toast.error(t('agents.toast.openConfigFailed', { error: err instanceof Error ? err.message : String(err) }));
    }
  }, [discovery, toast, t]);

  const handleSelectTargetAgent = (agentKey: 'opencode' | 'mcode' | 'agy' | 'zcode') => {
    setTargetAgent(agentKey);
    try { localStorage.setItem(STORAGE_KEY_TARGET_AGENT, agentKey); } catch { /* ignore */ }
    if (agentKey === 'mcode' && protocol === 'gemini') {
      handleProtocolChange('openai');
    } else if (agentKey === 'agy' && protocol !== 'gemini') {
      handleProtocolChange('gemini');
    } else if (agentKey === 'zcode' && protocol === 'gemini') {
      // zcode 的 provider schema 没有 Gemini 原生协议
      handleProtocolChange('openai');
    }
  };

  const handleProviderIdChange = (val: string) => {
    setProviderId(val);
    try { localStorage.setItem(STORAGE_KEY_PROVIDER_ID, val); } catch { /* ignore */ }
  };

  const handleProtocolChange = (val: 'openai' | 'anthropic' | 'gemini') => {
    setProtocol(val);
    try { localStorage.setItem(STORAGE_KEY_PROTOCOL, val); } catch { /* ignore */ }
  };

  const handleBaseUrlChange = (val: string) => {
    setBaseUrl(val);
    try { localStorage.setItem(STORAGE_KEY_BASE_URL, val); } catch { /* ignore */ }
  };

  const handleApiKeyChange = (val: string) => {
    setApiKey(val);
    try { localStorage.setItem(STORAGE_KEY_API_KEY, val); } catch { /* ignore */ }
  };

  const loadSkillPaths = useCallback(async () => {
    try {
      const paths = await getInjectedSkillPaths();
      setInjectedPaths(paths);
    } catch {
      // ignore
    }
  }, []);

  const syncDiscoveredAgents = useCallback(async (agents: { name: string; executable_path?: string }[]) => {
    try {
      const cliTools = await getCliTools();
      let hasNew = false;
      for (const agent of agents) {
        if (!agent.executable_path) continue;
        const exists = cliTools.some(
          t => t.path === agent.executable_path || t.name.toLowerCase() === agent.name.toLowerCase()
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
  }, []);

  const loadDiscovery = useCallback(async () => {
    try {
      const res = await getAgentDiscoveryStatus();
      setDiscovery(res);
      await syncDiscoveredAgents(res.agents);
    } catch (err) {
      toast.error(err?.toString() || t('agents.toast.loadDiscoveryFailed'));
    }
  }, [toast, syncDiscoveredAgents, t]);

  const checkLatestVersions = useCallback(async () => {
    const agentsToCheck = ['mcode', 'zcode', 'agy', 'opencode'];
    for (const name of agentsToCheck) {
      setLatestVersions(prev => ({
        ...prev,
        [name]: { ...prev[name], loading: true, error: null }
      }));
      checkAgentLatestVersion(name)
        .then(ver => {
          setLatestVersions(prev => ({
            ...prev,
            [name]: { version: ver, loading: false, error: null }
          }));
        })
        .catch(err => {
          setLatestVersions(prev => ({
            ...prev,
            [name]: { version: null, loading: false, error: err instanceof Error ? err.message : String(err) }
          }));
        });
    }
  }, []);

  const retryCheckLatestVersion = useCallback((name: string) => {
    setLatestVersions(prev => ({
      ...prev,
      [name]: { ...prev[name], loading: true, error: null }
    }));
    checkAgentLatestVersion(name)
      .then(ver => {
        setLatestVersions(prev => ({
          ...prev,
          [name]: { version: ver, loading: false, error: null }
        }));
      })
      .catch(err => {
        setLatestVersions(prev => ({
          ...prev,
          [name]: { version: null, loading: false, error: err instanceof Error ? err.message : String(err) }
        }));
      });
  }, []);

  useEffect(() => {
    let cancelled = false;

    // 每次页面激活（含首次挂载）时重新检测环境及最新版本，切出时不检测
    if (active) {
      getAgentDiscoveryStatus()
        .then(async res => {
          if (!cancelled) {
            setDiscovery(res);
            await syncDiscoveredAgents(res.agents);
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
        if (!cancelled) setInjectedPaths(paths);
      })
      .catch(() => {});

    getLoomSkillVersion()
      .then(v => {
        if (!cancelled) setSkillVersion(v);
      })
      .catch(() => {});

    getLoomCliStatus()
      .then(s => {
        if (!cancelled) setCliStatus(s);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [active, toast, syncDiscoveredAgents, checkLatestVersions, t]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        loadDiscovery(),
        checkLatestVersions(),
      ]);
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
    const rawUrl = baseUrl.trim();
    if (!rawUrl) {
      toast.error(t('agents.toast.baseUrlRequired'));
      return;
    }
    const cleanUrl = targetAgent === 'agy' ? normalizeAgyBaseUrl(rawUrl) : cleanBaseUrlComment(rawUrl);
    if (cleanUrl !== baseUrl) {
      setBaseUrl(cleanUrl);
      try { localStorage.setItem(STORAGE_KEY_BASE_URL, cleanUrl); } catch { /* ignore */ }
    }
    setFetchingModels(true);
    try {
      const res = await fetchProviderModels(cleanUrl, apiKey, protocol);
      setModels(res);
      if (res.length > 0) {
        setSelectedModels([]);
        toast.success(t('agents.toast.fetchModelsSuccess', { count: res.length }));
      } else {
        toast.error(t('agents.toast.fetchModelsEmpty'));
      }
    } catch (err: unknown) {
      toast.error(t('agents.toast.fetchModelsFailed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleToggleModel = (id: string) => {
    setSelectedModels(prev =>
      prev.includes(id) ? prev.filter(m => m !== id) : [...prev, id]
    );
  };

  const handleSelectAllModels = () => {
    if (selectedModels.length === models.length) {
      setSelectedModels([]);
    } else {
      setSelectedModels(models.map(m => m.id));
    }
  };

  const handleSaveConfig = async () => {
    const cleanUrl = targetAgent === 'agy' ? normalizeAgyBaseUrl(baseUrl) : cleanBaseUrlComment(baseUrl);
    if (cleanUrl !== baseUrl) {
      setBaseUrl(cleanUrl);
      try { localStorage.setItem(STORAGE_KEY_BASE_URL, cleanUrl); } catch { /* ignore */ }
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
        await configureMcodeProvider(providerId, cleanUrl, apiKey, selectedModels, protocol);
        toast.success(t('agents.toast.savedConfig', { file: 'config.yaml', protocol, count: selectedModels.length }));
      } else if (targetAgent === 'zcode') {
        await configureZcodeProvider(providerId, cleanUrl, apiKey, selectedModels, protocol);
        toast.success(t('agents.toast.savedConfig', { file: 'provider_config.json', protocol, count: selectedModels.length }));
      } else if (targetAgent === 'agy') {
        agySettingsPath = (await configureAgyProvider(providerId, cleanUrl, apiKey, selectedModels, protocol)) || '';
        toast.success(t('agents.toast.savedAgyConfig', { protocol, count: selectedModels.length }));
      } else {
        await configureOpencodeProvider(providerId, cleanUrl, apiKey, selectedModels, protocol);
        toast.success(t('agents.toast.savedConfig', { file: 'opencode.json', protocol, count: selectedModels.length }));
      }

      const cliTools = await getCliTools();
      const currentAgent = discovery?.agents.find(a => a.name.toLowerCase().includes(targetAgent));
      if (currentAgent?.executable_path) {
        const existingTool = cliTools.find(t => t.name.toLowerCase() === targetAgent || t.path === currentAgent.executable_path);
        let targetToolId = existingTool?.id;

        if (!targetToolId) {
          const imported = await importCliTool(currentAgent.executable_path);
          targetToolId = imported.id;
        }

        const existingTemplates = await getTemplates();
        for (const model of selectedModels) {
          const tplName = `${targetAgent} ${model}`;
          const existing = existingTemplates.find(t => t.cli_id === targetToolId && t.name === tplName);

          if (targetAgent === 'agy') {
            const cleanBaseUrl = normalizeAgyBaseUrl(baseUrl);
            const envVars: Record<string, string> = {
              'GOOGLE_GEMINI_BASE_URL': cleanBaseUrl,
              'GEMINI_API_KEY': apiKey,
              'GEMINI_MODEL': model,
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
                existing.env_mode || 'inherit'
              );
            } else {
              await createTemplate(
                targetToolId,
                tplName,
                agyArgs,
                envVars,
                [],
                undefined,
                'inherit'
              );
            }
          } else {
            const modelArg = targetAgent === 'mcode'
              ? `custom_provider:${providerId}/${model}`
              : `${providerId}/${model}`;
            const modelArgs = ['--model', modelArg];
            if (existing) {
              await updateTemplate(
                existing.id,
                tplName,
                modelArgs,
                existing.env,
                existing.env_var_ids || [],
                existing.pwd,
                existing.env_mode || 'inherit'
              );
            } else {
              await createTemplate(
                targetToolId,
                tplName,
                modelArgs,
                {},
                [],
                undefined,
                'inherit'
              );
            }
          }
        }
        toast.success(t('agents.toast.templatesSynced', { count: selectedModels.length, agent: targetAgent }));
        window.dispatchEvent(new Event('loom-refresh-data'));
      }
    } catch (err: unknown) {
      toast.error(t('agents.toast.configFailed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setConfiguring(false);
    }
  };

  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      {/* 顶部窗口拖拽栏，左上角为侧边栏折叠开关、可选返回按钮与页面标题，右侧放置窗口控制按钮 */}
      {!embedded && (
        <div
          data-tauri-drag-region
          style={{
            display: 'flex',
            alignItems: 'stretch',
            justifyContent: 'space-between',
            height: '38px',
            flexShrink: 0,
          }}
        >
          <div
            data-tauri-drag-region
            style={{ display: 'flex', gap: '6px', alignItems: 'center', alignSelf: 'stretch', paddingLeft: '4px', minWidth: 0 }}
          >
            {onToggleSidebar && (
              <button onClick={onToggleSidebar} className="sidebar-toggle-mini-btn"
                title={isSidebarCollapsed ? t('proj.sidebar.expand') : t('proj.sidebar.collapse')}
                style={{ marginLeft: '0px', marginRight: '0px' }}>
                {isSidebarCollapsed ? "▶" : "◀"}
              </button>
            )}
            {onBack && (
              <button
                type="button"
                onClick={onBack}
                title={t('agents.btn.back')}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '3px 8px',
                  marginLeft: onToggleSidebar ? '2px' : '10px',
                  borderRadius: 'var(--radius-sm, 4px)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                  cursor: 'pointer',
                  fontSize: '12px',
                  fontWeight: 500,
                  lineHeight: 1.2,
                  flexShrink: 0,
                }}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="15 18 9 12 15 6" />
                </svg>
                <span>{t('agents.btn.back')}</span>
              </button>
            )}
            <h1
              data-tauri-drag-region
              onMouseDown={(e) => {
                if (e.button === 0) {
                  getCurrentWindow().startDragging();
                }
              }}
              style={{
                margin: 0,
                paddingLeft: (onToggleSidebar || onBack) ? '2px' : '16px',
                fontSize: '13px',
                fontWeight: 600,
                lineHeight: 1,
                color: 'var(--text-primary)',
                userSelect: 'none',
                cursor: 'default',
                whiteSpace: 'nowrap',
              }}
            >{t('agents.title')}</h1>
          </div>
          <div style={{ display: 'flex', gap: '2px', alignItems: 'stretch', alignSelf: 'stretch' }}>
            <WindowControlButtons />
          </div>
        </div>
      )}

      {/* 滚动内容区 */}
      <div className="guide-scroll-container">
        <div data-tauri-drag-region={embedded ? undefined : ''} style={{ maxWidth: '1200px', margin: '0 auto', color: 'var(--text-primary)', minWidth: 0 }}>
          <div data-tauri-drag-region={embedded ? undefined : ''} style={{ marginBottom: '20px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div data-tauri-drag-region={embedded ? undefined : ''} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              <p data-tauri-drag-region={embedded ? undefined : ''} style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '13px', minWidth: 0, flex: '1 1 260px' }}>
                {t('agents.subtitle')}
              </p>
              <button
                onClick={handleRefresh}
                disabled={refreshing}
                style={{
                  padding: '5px 14px',
                  borderRadius: 'var(--radius-sm, 4px)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                  cursor: refreshing ? 'default' : 'pointer',
                  fontSize: '12px',
                  fontWeight: 500,
                  flexShrink: 0,
                  transition: 'background 0.2s'
                }}
              >
                {refreshing ? t('agents.detecting') : t('agents.reDetect')}
              </button>
            </div>
            {cliStatus?.installed && injectedPaths.length > 0 && (
              <div className="rainbow-wave-banner" style={{ marginTop: 0 }}>
                <span className="rainbow-wave-text">
                  ✨ {t('agents.readyBanner')}
                </span>
              </div>
            )}
          </div>

      <div className="guide-grid">
        {/* Left Column: Environment Discovery */}
        <section className="guide-section">
          <h2 style={{ fontSize: '18px', marginTop: 0, marginBottom: '16px', color: 'var(--text-primary)' }}>
            {t('agents.envSection')}
          </h2>
          {!discovery ? (
            <div style={{ color: 'var(--text-secondary)' }}>{t('agents.detecting')}</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ padding: '16px', borderRadius: 'var(--radius-sm, 6px)', border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)', minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 }}>
                    <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '15px' }}>{t('agents.cliTitle')}</h3>
                    {cliStatus && cliStatus.version && (
                      <span className="badge badge-emerald" style={{ fontSize: '11px', fontFamily: 'monospace' }}>v{cliStatus.version}</span>
                    )}
                  </div>
                  <button
                    onClick={handleInstallCli}
                    disabled={installingCli || cliStatus?.is_dev}
                    style={{
                      padding: '4px 12px',
                      borderRadius: 'var(--radius-sm, 4px)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      cursor: cliStatus?.is_dev ? 'not-allowed' : 'pointer',
                      fontSize: '12px',
                      fontWeight: 500,
                      opacity: cliStatus?.is_dev ? 0.6 : 1,
                      transition: 'background 0.2s',
                      flexShrink: 0,
                    }}
                  >
                    {installingCli ? t('agents.installing') : cliStatus?.is_dev ? t('agents.devEnv') : t('agents.installRepair')}
                  </button>
                </div>
                {cliStatus?.is_dev ? (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '8px' }}>
                    {t('agents.devHint')}
                  </div>
                ) : cliStatus?.installed ? (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', fontFamily: 'monospace', marginTop: '8px', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>
                    {cliStatus.cli_path}
                    {cliStatus.bundled_version && cliStatus.version !== cliStatus.bundled_version && (
                      <span style={{ display: 'block', color: '#f59e0b', marginTop: '4px' }}>
                        {t('agents.cliMismatch', { bundled: cliStatus.bundled_version, installed: cliStatus.version })}
                      </span>
                    )}
                  </div>
                ) : (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '8px' }}>
                    {t('agents.cliMissing')}
                  </div>
                )}
              </div>

              <div style={{ padding: '16px', borderRadius: 'var(--radius-sm, 6px)', border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)', minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 }}>
                    <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '15px' }}>{t('agents.skillTitle')}</h3>
                    <span className="badge badge-emerald" style={{ fontSize: '11px', fontFamily: 'monospace' }}>v{skillVersion}</span>
                  </div>
                  <button
                    onClick={handleInjectSkills}
                    disabled={injectingSkill}
                    style={{
                      padding: '4px 12px',
                      borderRadius: 'var(--radius-sm, 4px)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      fontSize: '12px',
                      fontWeight: 500,
                      transition: 'background 0.2s',
                      flexShrink: 0,
                    }}
                  >
                    {injectingSkill ? t('agents.injecting') : t('agents.manualInject')}
                  </button>
                </div>
                {injectedPaths.length > 0 ? (
                  <div style={{ marginTop: '8px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    {injectedPaths.map(p => (
                      <div key={p} style={{ fontSize: '12px', color: 'var(--text-secondary)', fontFamily: 'monospace', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>
                        {p}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '8px' }}>
                    {t('agents.skillMissing')}
                  </div>
                )}
              </div>

              <div style={{ padding: '16px', borderRadius: 'var(--radius-sm, 6px)', border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)', minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '15px' }}>{t('agents.nodeTitle')}</h3>
                  <span style={{
                    padding: '2px 8px',
                    borderRadius: '12px',
                    fontSize: '12px',
                    background: discovery.npm_installed ? 'rgba(16, 185, 129, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                    color: discovery.npm_installed ? 'var(--accent-emerald, #10b981)' : '#f59e0b',
                    border: `1px solid ${discovery.npm_installed ? 'rgba(16, 185, 129, 0.3)' : 'rgba(245, 158, 11, 0.3)'}`,
                    flexShrink: 0,
                  }}>
                    {discovery.npm_installed ? t('agents.status.ready') : t('agents.status.notDetected')}
                  </span>
                </div>
                <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: '8px 0 0', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>
                  {discovery.npm_installed ? t('agents.nodePath', { path: discovery.npm_path || '' }) : t('agents.nodeMissing')}
                </p>
                {!discovery.npm_installed && (
                  <div style={{ display: 'flex', gap: '10px', marginTop: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      onClick={() => onOpenTerminal?.(discovery.node_install_command)}
                      style={{
                        padding: '6px 12px',
                        fontSize: '12px',
                        borderRadius: '4px',
                        background: 'var(--accent-primary, #3b82f6)',
                        color: '#fff',
                        border: 'none',
                        cursor: 'pointer'
                      }}
                    >
                      {t('agents.btn.install')}
                    </button>
                    <button
                      onClick={() => openUrl(discovery.node_download_url)}
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'var(--text-link, #3b82f6)',
                        fontSize: '12px',
                        cursor: 'pointer',
                        padding: 0,
                        alignSelf: 'center',
                        textDecoration: 'none'
                      }}
                    >
                      {t('agents.btn.officialDocs')}
                    </button>
                  </div>
                )}
              </div>

              {discovery.agents.map((agent) => {
                const agentKey = agent.name.toLowerCase();
                const latestInfo = latestVersions[agentKey];
                const hasNewVersion = Boolean(
                  agent.installed &&
                  agent.version &&
                  latestInfo?.version &&
                  compareSemver(agent.version, latestInfo.version) < 0
                );
                const isLatest = Boolean(
                  agent.installed &&
                  agent.version &&
                  latestInfo?.version &&
                  compareSemver(agent.version, latestInfo.version) >= 0
                );

                return (
                  <div
                    key={agent.name}
                    onDoubleClick={() => handleOpenConfigEditor(agent.name, agent.config_path)}
                    title={t('agents.card.dblClickTip')}
                    style={{ padding: '16px', borderRadius: 'var(--radius-sm, 6px)', border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)', minWidth: 0 }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                      <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '15px' }}>{agent.name}</h3>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                        {isLatest && (
                          <span style={{
                            padding: '2px 8px',
                            borderRadius: '12px',
                            fontSize: '11px',
                            background: 'rgba(16, 185, 129, 0.15)',
                            color: 'var(--accent-emerald, #10b981)',
                            border: '1px solid rgba(16, 185, 129, 0.3)'
                          }}>
                            {t('agents.badge.latest')}
                          </span>
                        )}
                        {hasNewVersion && (
                          <span style={{
                            padding: '2px 8px',
                            borderRadius: '12px',
                            fontSize: '11px',
                            background: 'rgba(245, 158, 11, 0.15)',
                            color: '#f59e0b',
                            border: '1px solid rgba(245, 158, 11, 0.3)'
                          }}>
                            {t('agents.badge.updateAvailable')}
                          </span>
                        )}
                        <span style={{
                          padding: '2px 8px',
                          borderRadius: '12px',
                          fontSize: '12px',
                          background: agent.installed ? 'rgba(16, 185, 129, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                          color: agent.installed ? 'var(--accent-emerald, #10b981)' : '#f59e0b',
                          border: `1px solid ${agent.installed ? 'rgba(16, 185, 129, 0.3)' : 'rgba(245, 158, 11, 0.3)'}`
                        }}>
                          {agent.installed ? t('agents.status.ready') : t('agents.status.notDetected')}
                        </span>
                      </div>
                    </div>

                    {/* 当前版本与最新版本状态栏 */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', marginTop: '8px', fontSize: '12px' }}>
                      <div>
                        <span style={{ color: 'var(--text-secondary)' }}>{t('agents.version.current')}</span>
                        <span style={{ fontFamily: 'monospace', fontWeight: 500, color: agent.installed ? 'var(--text-primary)' : 'var(--text-tertiary)' }}>
                          {agent.installed ? (agent.version ? `v${agent.version}` : t('agents.version.unknown')) : t('agents.version.notInstalled')}
                        </span>
                      </div>
                      <span style={{ color: 'var(--border-subtle)' }}>•</span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>{t('agents.version.latest')}</span>
                        <span style={{ fontFamily: 'monospace', fontWeight: 500, color: 'var(--text-primary)' }}>
                          {latestInfo?.loading ? t('agents.detecting') : latestInfo?.version ? `v${latestInfo.version}` : (latestInfo?.error ? t('agents.version.checkFailed') : '--')}
                        </span>
                        {latestInfo?.error && (
                          <button
                            onClick={() => retryCheckLatestVersion(agentKey)}
                            title={latestInfo.error}
                            style={{
                              background: 'none',
                              border: 'none',
                              color: 'var(--text-link, #3b82f6)',
                              fontSize: '11px',
                              cursor: 'pointer',
                              padding: '0 2px',
                              textDecoration: 'underline'
                            }}
                          >
                            {t('agents.btn.retry')}
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 检测到新版本时的提示与一键升级 */}
                    {hasNewVersion && (
                      <div style={{
                        marginTop: '10px',
                        padding: '8px 12px',
                        borderRadius: 'var(--radius-sm, 4px)',
                        background: 'rgba(245, 158, 11, 0.08)',
                        border: '1px solid rgba(245, 158, 11, 0.25)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '8px'
                      }}>
                        <span style={{ fontSize: '12px', color: '#f59e0b', minWidth: 0, flex: '1 1 180px' }}>
                          {t('agents.updateBanner', { latest: latestInfo?.version || '', current: agent.version || '' })}
                        </span>
                        <button
                          onClick={() => onOpenTerminal?.(agentKey === 'agy' ? 'agy update' : agent.install_command)}
                          style={{
                            padding: '3px 10px',
                            fontSize: '11px',
                            borderRadius: '3px',
                            background: '#f59e0b',
                            color: '#fff',
                            border: 'none',
                            cursor: 'pointer',
                            fontWeight: 500,
                            flexShrink: 0
                          }}
                        >
                          {t('agents.btn.update')}
                        </button>
                      </div>
                    )}

                    <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: '8px 0', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>
                      {agent.installed ? t('agents.pathLine', { path: agent.executable_path || '' }) : t('agents.suggestedCmd', { cmd: agent.install_command })}
                    </p>
                    {agent.config_path && (
                      <p
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenConfigEditor(agent.name, agent.config_path);
                        }}
                        title={t('agents.clickEditConfigTip')}
                        style={{
                          fontSize: '12px',
                          color: 'var(--text-secondary)',
                          margin: '4px 0 8px',
                          fontFamily: 'monospace',
                          cursor: 'pointer',
                          overflowWrap: 'anywhere',
                          wordBreak: 'break-all',
                        }}
                      >
                        {t('agents.configFileLabel')}<span style={{ color: 'var(--text-link, #3b82f6)', textDecoration: 'underline' }}>{agent.config_path}</span>
                      </p>
                    )}
                    {(agent.extra_config_paths || []).map((extra) => (
                      <p
                        key={extra.path}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenConfigEditor(`${agent.name}-gemini`, extra.path);
                        }}
                        title={t('agents.clickEditExtraTip', { label: extra.label })}
                        style={{
                          fontSize: '12px',
                          color: 'var(--text-secondary)',
                          margin: '4px 0 8px',
                          fontFamily: 'monospace',
                          cursor: 'pointer',
                          overflowWrap: 'anywhere',
                          wordBreak: 'break-all',
                        }}
                      >
                        {extra.label}: <span style={{ color: 'var(--text-link, #3b82f6)', textDecoration: 'underline' }}>{extra.path}</span>
                      </p>
                    ))}
                    <div style={{ display: 'flex', gap: '10px', marginTop: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
                      {!agent.installed && (
                        (!agent.install_command.startsWith('npm') || discovery.npm_installed) ? (
                          <button
                            onClick={() => onOpenTerminal?.(agent.install_command)}
                            style={{
                              padding: '6px 12px',
                              fontSize: '12px',
                              borderRadius: '4px',
                              background: 'var(--accent-primary, #3b82f6)',
                              color: '#fff',
                              border: 'none',
                              cursor: 'pointer'
                            }}
                          >
                            {t('agents.btn.install')}
                          </button>
                        ) : (
                          <button
                            disabled
                            style={{
                              padding: '6px 12px',
                              fontSize: '12px',
                              borderRadius: '4px',
                              background: 'var(--border-subtle)',
                              color: 'var(--text-tertiary)',
                              border: 'none',
                              cursor: 'not-allowed'
                            }}
                          >
                            {t('agents.btn.needNode')}
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenConfigEditor(agent.name, agent.config_path);
                        }}
                        style={{
                          padding: '4px 10px',
                          fontSize: '12px',
                          borderRadius: '4px',
                          background: 'var(--bg-elevated)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-subtle)',
                          cursor: 'pointer'
                        }}
                      >
                        {t('agents.btn.editConfig')}
                      </button>
                      {(agent.extra_config_paths || []).map((extra) => {
                        const fileName = extra.path.split(/[\\/]/).pop() || extra.label;
                        return (
                          <button
                            key={extra.path}
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenConfigEditor(`${agent.name}-gemini`, extra.path);
                            }}
                            style={{
                              padding: '4px 10px',
                              fontSize: '12px',
                              borderRadius: '4px',
                              background: 'var(--bg-elevated)',
                              color: 'var(--text-primary)',
                              border: '1px solid var(--border-subtle)',
                              cursor: 'pointer'
                            }}
                          >
                            {t('agents.btn.editFile', { file: fileName })}
                          </button>
                        );
                      })}
                      <button
                        onClick={() => openUrl(agent.download_url)}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: 'var(--text-link, #3b82f6)',
                          fontSize: '12px',
                          cursor: 'pointer',
                          padding: 0,
                          alignSelf: 'center',
                          textDecoration: 'none'
                        }}
                      >
                        {t('agents.btn.officialDocs')}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right Column: Model Configuration */}
        <section className="guide-section">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
            <h2 style={{ fontSize: '18px', margin: 0, color: 'var(--text-primary)', minWidth: 0 }}>
              <span style={{ color: 'var(--accent-primary, #3b82f6)', fontWeight: 600 }}>
                {AGENT_DISPLAY_NAMES[targetAgent]}
              </span>{' '}
              {t('agents.modelSectionSuffix')}
            </h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => handleOpenConfigEditor(targetAgent)}
                title={t('agents.btn.editFile', { file: AGENT_CONFIG_FILENAMES[targetAgent] })}
                style={{
                  padding: '5px 12px',
                  borderRadius: 'var(--radius-sm, 4px)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  cursor: 'pointer',
                  fontSize: '12px',
                  fontWeight: 500,
                  flexShrink: 0,
                }}
              >
                {t('agents.btn.editFile', { file: AGENT_CONFIG_FILENAMES[targetAgent] })}
              </button>
              {targetAgent === 'agy' && (
                <button
                  type="button"
                  onClick={() => handleOpenConfigEditor('agy-gemini')}
                  title={t('agents.editAgyGeminiTip')}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 'var(--radius-sm, 4px)',
                    border: '1px solid var(--border-subtle)',
                    background: 'var(--bg-elevated)',
                    color: 'var(--text-primary)',
                    cursor: 'pointer',
                    fontSize: '12px',
                    fontWeight: 500,
                    flexShrink: 0,
                  }}
                >
                  {t('agents.btn.editFile', { file: 'settings.gemini.json' })}
                </button>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
            {/* Target Agent Selector: 自适应网格点选切换 */}
            <div>
              <label style={{ display: 'block', fontSize: '14px', marginBottom: '8px', fontWeight: 500, color: 'var(--text-secondary)' }}>
                {t('agents.selectTargetLabel')}
              </label>
              <div className="guide-agent-selector-grid">
                {[
                  {
                    key: 'mcode' as const,
                    name: 'MiniMax Code',
                    installed: discovery?.agents.find(a => a.name.toLowerCase().includes('mcode'))?.installed,
                  },
                  {
                    key: 'zcode' as const,
                    name: 'ZCode',
                    installed: discovery?.agents.find(a => a.name.toLowerCase().includes('zcode'))?.installed,
                  },
                  {
                    key: 'agy' as const,
                    name: 'Antigravity CLI',
                    installed: discovery?.agents.find(a => a.name.toLowerCase().includes('agy'))?.installed,
                  },
                  {
                    key: 'opencode' as const,
                    name: 'OpenCode',
                    installed: discovery?.agents.find(a => a.name.toLowerCase().includes('opencode'))?.installed,
                  },
                ].map(agentItem => {
                  const isSelected = targetAgent === agentItem.key;
                  return (
                    <div
                      key={agentItem.key}
                      onClick={() => handleSelectTargetAgent(agentItem.key)}
                      onDoubleClick={() => handleOpenConfigEditor(agentItem.key)}
                      title={t('agents.agentCardTip')}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        padding: '10px 12px',
                        minWidth: 0,
                        borderRadius: 'var(--radius-sm, 6px)',
                        background: isSelected ? 'var(--bg-elevated)' : 'var(--bg-surface)',
                        border: isSelected ? '1px solid var(--accent-primary, #3b82f6)' : '1px solid var(--border-subtle)',
                        boxShadow: isSelected ? '0 0 0 1px var(--accent-primary, #3b82f6), 0 2px 4px rgba(0,0,0,0.08)' : 'none',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      <div
                        style={{
                          width: '8px',
                          height: '8px',
                          borderRadius: '50%',
                          background: agentItem.installed ? '#10b981' : '#f59e0b',
                          flexShrink: 0
                        }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: '13px',
                            fontWeight: isSelected ? 600 : 500,
                            color: isSelected ? 'var(--accent-primary, #3b82f6)' : 'var(--text-primary)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis'
                          }}
                        >
                          {agentItem.name}
                        </div>
                        <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                          {agentItem.installed ? t('agents.status.ready') : t('agents.status.notDetected')}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Protocol Selector (mcode does not support gemini, agy only supports gemini) */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginBottom: '6px' }}>
                <label style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('agents.protocol.label')}</label>
                {targetAgent === 'mcode' && (
                  <span style={{ fontSize: '11px', color: 'var(--text-tertiary, #9ca3af)' }}>
                    {t('agents.protocol.mcodeHint')}
                  </span>
                )}
                {targetAgent === 'zcode' && (
                  <span style={{ fontSize: '11px', color: 'var(--text-tertiary, #9ca3af)' }}>
                    {t('agents.protocol.zcodeHint')}
                  </span>
                )}
                {targetAgent === 'agy' && (
                  <span style={{ fontSize: '11px', color: 'var(--text-tertiary, #9ca3af)' }}>
                    {t('agents.protocol.agyHint')}
                  </span>
                )}
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: targetAgent === 'agy' ? 'minmax(0, 1fr)' : 'repeat(auto-fit, minmax(min(100%, 96px), 1fr))',
                  gap: '6px',
                  background: 'var(--bg-surface)',
                  padding: '4px',
                  borderRadius: 'var(--radius-sm, 6px)',
                  border: '1px solid var(--border-subtle)'
                }}
              >
                {(targetAgent === 'agy' ? [
                  { id: 'gemini', label: 'Gemini' }
                ] : [
                  { id: 'openai', label: t('agents.protocol.openai') },
                  { id: 'anthropic', label: 'Anthropic' },
                  ...(targetAgent === 'opencode' ? [{ id: 'gemini', label: 'Gemini' }] : []),
                ]).map(p => {
                  const isActive = protocol === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleProtocolChange(p.id as 'openai' | 'anthropic' | 'gemini')}
                      style={{
                        padding: '6px 8px',
                        fontSize: '13px',
                        fontWeight: isActive ? 600 : 400,
                        borderRadius: '4px',
                        border: 'none',
                        background: isActive ? 'var(--accent-primary, #3b82f6)' : 'transparent',
                        color: isActive ? '#ffffff' : 'var(--text-secondary)',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                        textAlign: 'center'
                      }}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '14px', marginBottom: '6px', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('agents.providerIdLabel')}</label>
              <input
                type="text"
                value={providerId}
                onChange={e => handleProviderIdChange(e.target.value)}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 12px',
                  borderRadius: 'var(--radius-sm, 4px)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-input)',
                  color: 'var(--text-primary)',
                  outline: 'none'
                }}
                placeholder={t('agents.providerIdPlaceholder')}
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '14px', marginBottom: '6px', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('agents.field.baseUrl')}</label>
              <input
                type="text"
                value={baseUrl}
                onChange={e => handleBaseUrlChange(e.target.value)}
                onBlur={() => {
                  const cleaned = targetAgent === 'agy' ? normalizeAgyBaseUrl(baseUrl) : cleanBaseUrlComment(baseUrl);
                  if (cleaned !== baseUrl) {
                    handleBaseUrlChange(cleaned);
                  }
                }}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 12px',
                  borderRadius: 'var(--radius-sm, 4px)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-input)',
                  color: 'var(--text-primary)',
                  outline: 'none'
                }}
                placeholder={
                  targetAgent === 'agy'
                    ? t('agents.baseUrlPlaceholder.agy')
                    : protocol === 'anthropic'
                    ? t('agents.baseUrlPlaceholder.anthropic')
                    : protocol === 'gemini'
                    ? t('agents.baseUrlPlaceholder.gemini')
                    : t('agents.baseUrlPlaceholder.openai')
                }
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '14px', marginBottom: '6px', fontWeight: 500, color: 'var(--text-secondary)' }}>{t('agents.field.apiKey')}</label>
              <input
                type="password"
                value={apiKey}
                onChange={e => handleApiKeyChange(e.target.value)}
                style={{
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '8px 12px',
                  borderRadius: 'var(--radius-sm, 4px)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-input)',
                  color: 'var(--text-primary)',
                  outline: 'none'
                }}
                placeholder={t('agents.placeholder.apiKey')}
              />
            </div>

            <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
              <button
                onClick={handleFetchModels}
                disabled={fetchingModels}
                style={{
                  padding: '8px 16px',
                  borderRadius: 'var(--radius-sm, 6px)',
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-elevated)',
                  color: 'var(--text-primary)',
                  cursor: 'pointer'
                }}
              >
                {fetchingModels ? t('agents.btn.fetchingModels') : t('agents.btn.fetchModels')}
              </button>
            </div>

            {models.length > 0 && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                  <label style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text-secondary)' }}>
                    {t('agents.selectModels', { selected: selectedModels.length, total: models.length })}
                  </label>
                  <button
                    onClick={handleSelectAllModels}
                    style={{
                      fontSize: '12px',
                      padding: '2px 8px',
                      borderRadius: 'var(--radius-sm, 4px)',
                      border: '1px solid var(--border-subtle)',
                      background: 'transparent',
                      color: 'var(--text-secondary)',
                      cursor: 'pointer'
                    }}
                  >
                    {selectedModels.length === models.length ? t('onboard.btn.unselectAll') : t('onboard.btn.selectAll')}
                  </button>
                </div>
                <div
                  style={{
                    maxHeight: '140px',
                    overflowY: 'auto',
                    border: '1px solid var(--border-subtle)',
                    borderRadius: 'var(--radius-sm, 6px)',
                    background: 'var(--bg-input)',
                    padding: '6px'
                  }}
                >
                  {models.map(m => {
                    const checked = selectedModels.includes(m.id);
                    return (
                      <label
                        key={m.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '4px 8px',
                          borderRadius: '4px',
                          cursor: 'pointer',
                          background: checked ? 'var(--bg-elevated)' : 'transparent',
                          color: 'var(--text-primary)',
                          fontSize: '13px',
                          userSelect: 'none'
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleModel(m.id)}
                          style={{ cursor: 'pointer' }}
                        />
                        <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {m.name || m.id}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {models.length > 0 && (
              <button
                onClick={handleSaveConfig}
                disabled={configuring}
                style={{
                  marginTop: '0',
                  width: '100%',
                  boxSizing: 'border-box',
                  padding: '10px 16px',
                  borderRadius: 'var(--radius-sm, 6px)',
                  border: 'none',
                  background: 'var(--accent-emerald, #10b981)',
                  color: '#fff',
                  fontSize: '14px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  whiteSpace: 'normal',
                  textAlign: 'center',
                  lineHeight: 1.4,
                }}
              >
                {configuring ? t('agents.btn.savingAndBinding') : t('agents.btn.saveAndBind', { file: AGENT_SAVE_CONFIG_FILENAMES[targetAgent] })}
              </button>
            )}
          </div>
        </section>
      </div>
    </div>
    </div>
    {editingConfig && (
      <AgentConfigEditorModal
        agentName={editingConfig.agentName}
        filePath={editingConfig.filePath}
        theme={theme}
        onClose={() => setEditingConfig(null)}
      />
    )}
    </div>
  );
};