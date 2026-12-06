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
  'agy-gemini': 'Antigravity CLI (自定义 API)',
  opencode: 'OpenCode',
};

const AGENT_CONFIG_FILENAMES: Record<'mcode' | 'zcode' | 'agy' | 'opencode', string> = {
  mcode: 'config.yaml',
  zcode: 'provider_config.json',
  agy: 'settings.json',
  opencode: 'opencode.json',
};

export const AgentManagementPage: React.FC<AgentManagementPageProps> = ({ onOpenTerminal, active, theme, isSidebarCollapsed, onToggleSidebar }) => {
  const toast = useToast();
  const { t } = useI18n();

  const [discovery, setDiscovery] = useState<AgentDiscoveryStatus | null>(null);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [injectingSkill, setInjectingSkill] = useState<boolean>(false);
  const [injectedPaths, setInjectedPaths] = useState<string[]>([]);
  const [skillVersion, setSkillVersion] = useState<string>('0.8.27');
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
    const displayName = AGENT_DISPLAY_NAMES[key] || agentKey;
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
        toast.error(`未能获取 ${displayName} 的配置文件路径`);
        return;
      }
      setEditingConfig({ agentName: displayName, filePath });
    } catch (err) {
      toast.error(`打开配置文件失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [discovery, toast]);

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
      toast.error(err?.toString() || '加载 Agent 发现状态失败');
    }
  }, [toast, syncDiscoveredAgents]);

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
          if (!cancelled) toast.error(err?.toString() || '加载 Agent 发现状态失败');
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
  }, [active, toast, syncDiscoveredAgents, checkLatestVersions]);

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
      toast.success(`Skill 注入/检查完成！修改或更新了 ${updatedCount} 个文件`);
    } catch (err: unknown) {
      toast.error(`Skill 注入失败: ${err}`);
    } finally {
      setInjectingSkill(false);
    }
  };

  const handleInstallCli = async () => {
    setInstallingCli(true);
    try {
      const s = await installLoomCli();
      setCliStatus(s);
      toast.success(`loom CLI v${s.version} 安装成功`);
    } catch (err: unknown) {
      toast.error(`loom CLI 安装失败: ${err}`);
    } finally {
      setInstallingCli(false);
    }
  };

  const handleFetchModels = async () => {
    const rawUrl = baseUrl.trim();
    if (!rawUrl) {
      toast.error('请输入 Base URL');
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
        toast.success(`获取成功！检索到 ${res.length} 个可用模型`);
      } else {
        toast.error('未检索到任何可用模型，请检查 Base URL / Key / 协议兼容性');
      }
    } catch (err: unknown) {
      toast.error(`模型拉取失败: ${err instanceof Error ? err.message : String(err)}`);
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
      toast.error('请完整填写 Provider、Base URL 并至少选择一个模型');
      return;
    }

    if (targetAgent === 'mcode' && protocol === 'gemini') {
      toast.error('mcode 暂不支持 Gemini 协议，请选择 OpenAI 兼容或 Anthropic 协议');
      return;
    }

    if (targetAgent === 'zcode' && protocol === 'gemini') {
      toast.error('zcode 暂不支持 Gemini 协议，请选择 OpenAI 兼容或 Anthropic 协议');
      return;
    }

    if (targetAgent === 'agy' && protocol !== 'gemini') {
      toast.error('agy 暂时仅支持 Gemini 协议');
      return;
    }

    setConfiguring(true);
    try {
      let agySettingsPath = '';
      if (targetAgent === 'mcode') {
        await configureMcodeProvider(providerId, cleanUrl, apiKey, selectedModels, protocol);
        toast.success(`已自动写入 config.yaml 配置文件！(协议: ${protocol}, 已配置 ${selectedModels.length} 个模型)`);
      } else if (targetAgent === 'zcode') {
        await configureZcodeProvider(providerId, cleanUrl, apiKey, selectedModels, protocol);
        toast.success(`已自动写入 provider_config.json 配置文件！(协议: ${protocol}, 已配置 ${selectedModels.length} 个模型)`);
      } else if (targetAgent === 'agy') {
        agySettingsPath = (await configureAgyProvider(providerId, cleanUrl, apiKey, selectedModels, protocol)) || '';
        toast.success(`已自动写入 settings.gemini.json 配置文件！(全局 settings.json 保持 GCP 默认通道，协议: ${protocol}, 已配置 ${selectedModels.length} 个模型)`);
      } else {
        await configureOpencodeProvider(providerId, cleanUrl, apiKey, selectedModels, protocol);
        toast.success(`已自动写入 opencode.json 配置文件！(协议: ${protocol}, 已配置 ${selectedModels.length} 个模型)`);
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
        toast.success(`已自动创建/同步 ${selectedModels.length} 个 ${targetAgent} 运行模板！`);
        window.dispatchEvent(new Event('loom-refresh-data'));
      }
    } catch (err: unknown) {
      toast.error(`配置失败: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setConfiguring(false);
    }
  };

  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      {/* 顶部窗口拖拽栏，左上角为侧边栏折叠开关与页面标题，右侧放置窗口控制按钮 */}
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
          <h1
            data-tauri-drag-region
            onMouseDown={(e) => {
              if (e.button === 0) {
                getCurrentWindow().startDragging();
              }
            }}
            style={{
              margin: 0,
              paddingLeft: onToggleSidebar ? '2px' : '16px',
              fontSize: '13px',
              fontWeight: 600,
              lineHeight: 1,
              color: 'var(--text-primary)',
              userSelect: 'none',
              cursor: 'default',
              whiteSpace: 'nowrap',
            }}
          >配置引导</h1>
        </div>
        <div style={{ display: 'flex', gap: '2px', alignItems: 'stretch', alignSelf: 'stretch' }}>
          <WindowControlButtons />
        </div>
      </div>

      {/* 滚动内容区 */}
      <div className="guide-scroll-container">
        <div data-tauri-drag-region style={{ maxWidth: '1200px', margin: '0 auto', color: 'var(--text-primary)', minWidth: 0 }}>
          <div data-tauri-drag-region style={{ marginBottom: '20px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div data-tauri-drag-region style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              <p data-tauri-drag-region style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '13px', minWidth: 0, flex: '1 1 260px' }}>
                安装并配置 Agent（MiniMax Code / ZCode / Antigravity CLI / OpenCode）自动注入模型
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
                {refreshing ? '检测中...' : '重新检测'}
              </button>
            </div>
            {cliStatus?.installed && injectedPaths.length > 0 && (
              <div className="rainbow-wave-banner" style={{ marginTop: 0 }}>
                <span className="rainbow-wave-text">
                  ✨ 当前已支持Agent直接配置loom，欢迎使用
                </span>
              </div>
            )}
          </div>

      <div className="guide-grid">
        {/* Left Column: Environment Discovery */}
        <section className="guide-section">
          <h2 style={{ fontSize: '18px', marginTop: 0, marginBottom: '16px', color: 'var(--text-primary)' }}>
            环境检测
          </h2>
          {!discovery ? (
            <div style={{ color: 'var(--text-secondary)' }}>检测中...</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ padding: '16px', borderRadius: 'var(--radius-sm, 6px)', border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)', minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 }}>
                    <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '15px' }}>loom CLI 全局命令</h3>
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
                    {installingCli ? '正在安装...' : cliStatus?.is_dev ? 'dev 环境' : '安装 / 修复'}
                  </button>
                </div>
                {cliStatus?.is_dev ? (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '8px' }}>
                    dev 环境，无法操作（发布版安装后自动注入全局 CLI）
                  </div>
                ) : cliStatus?.installed ? (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', fontFamily: 'monospace', marginTop: '8px', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>
                    {cliStatus.cli_path}
                    {cliStatus.bundled_version && cliStatus.version !== cliStatus.bundled_version && (
                      <span style={{ display: 'block', color: '#f59e0b', marginTop: '4px' }}>
                        内置版本 v{cliStatus.bundled_version} 与已装版本 v{cliStatus.version} 不一致，可点击“安装 / 修复”更新
                      </span>
                    )}
                  </div>
                ) : (
                  <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: '8px' }}>
                    未检测到全局 loom CLI，请点击右侧“安装 / 修复”使其进入 PATH
                  </div>
                )}
              </div>

              <div style={{ padding: '16px', borderRadius: 'var(--radius-sm, 6px)', border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)', minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 }}>
                    <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '15px' }}>loom skill自动注入</h3>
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
                    {injectingSkill ? '正在注入...' : '手动注入'}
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
                    未检测到已注入的 Skill 目录，请点击右侧“手动注入”
                  </div>
                )}
              </div>

              <div style={{ padding: '16px', borderRadius: 'var(--radius-sm, 6px)', border: '1px solid var(--border-subtle)', background: 'var(--bg-surface)', minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '15px' }}>node / npm 环境</h3>
                  <span style={{
                    padding: '2px 8px',
                    borderRadius: '12px',
                    fontSize: '12px',
                    background: discovery.npm_installed ? 'rgba(16, 185, 129, 0.15)' : 'rgba(245, 158, 11, 0.15)',
                    color: discovery.npm_installed ? 'var(--accent-emerald, #10b981)' : '#f59e0b',
                    border: `1px solid ${discovery.npm_installed ? 'rgba(16, 185, 129, 0.3)' : 'rgba(245, 158, 11, 0.3)'}`,
                    flexShrink: 0,
                  }}>
                    {discovery.npm_installed ? '已就绪' : '未检测到'}
                  </span>
                </div>
                <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: '8px 0 0', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>
                  {discovery.npm_installed ? `路径: ${discovery.npm_path}` : '未检测到全局 npm 包管理器，建议先安装 Node.js'}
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
                      点击安装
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
                      查看官方文档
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
                    title="双击编辑配置文件"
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
                            已是最新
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
                            有新版本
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
                          {agent.installed ? '已就绪' : '未检测到'}
                        </span>
                      </div>
                    </div>

                    {/* 当前版本与最新版本状态栏 */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', marginTop: '8px', fontSize: '12px' }}>
                      <div>
                        <span style={{ color: 'var(--text-secondary)' }}>当前版本: </span>
                        <span style={{ fontFamily: 'monospace', fontWeight: 500, color: agent.installed ? 'var(--text-primary)' : 'var(--text-tertiary)' }}>
                          {agent.installed ? (agent.version ? `v${agent.version}` : '已安装 (未知版本)') : '未安装'}
                        </span>
                      </div>
                      <span style={{ color: 'var(--border-subtle)' }}>•</span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        <span style={{ color: 'var(--text-secondary)' }}>最新版本: </span>
                        <span style={{ fontFamily: 'monospace', fontWeight: 500, color: 'var(--text-primary)' }}>
                          {latestInfo?.loading ? '检测中...' : latestInfo?.version ? `v${latestInfo.version}` : (latestInfo?.error ? '检测失败' : '--')}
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
                            重试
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
                          检测到新版本 v{latestInfo?.version}（当前 v{agent.version}），可点击右侧更新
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
                          点击更新
                        </button>
                      </div>
                    )}

                    <p style={{ fontSize: '13px', color: 'var(--text-secondary)', margin: '8px 0', overflowWrap: 'anywhere', wordBreak: 'break-all' }}>
                      {agent.installed ? `路径: ${agent.executable_path}` : `建议命令: ${agent.install_command}`}
                    </p>
                    {agent.config_path && (
                      <p
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenConfigEditor(agent.name, agent.config_path);
                        }}
                        title="点击编辑配置文件"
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
                        配置文件: <span style={{ color: 'var(--text-link, #3b82f6)', textDecoration: 'underline' }}>{agent.config_path}</span>
                      </p>
                    )}
                    {(agent.extra_config_paths || []).map((extra) => (
                      <p
                        key={extra.path}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenConfigEditor(`${agent.name}-gemini`, extra.path);
                        }}
                        title={`点击编辑${extra.label}`}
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
                            点击安装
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
                            需先安装 Node.js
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
                        编辑配置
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
                            编辑 {fileName}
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
                        查看官方文档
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
                {targetAgent === 'mcode' ? 'MiniMax Code' : targetAgent === 'zcode' ? 'ZCode' : targetAgent === 'agy' ? 'Antigravity CLI' : 'OpenCode'}
              </span> 模型自动配置
            </h2>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
              <button
                type="button"
                onClick={() => handleOpenConfigEditor(targetAgent)}
                title={`点击编辑 ${AGENT_CONFIG_FILENAMES[targetAgent]}`}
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
                编辑 {AGENT_CONFIG_FILENAMES[targetAgent]}
              </button>
              {targetAgent === 'agy' && (
                <button
                  type="button"
                  onClick={() => handleOpenConfigEditor('agy-gemini')}
                  title="点击编辑 AGY 自定义 Gemini API 独立配置文件 settings.gemini.json"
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
                  编辑 settings.gemini.json
                </button>
              )}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', minWidth: 0 }}>
            {/* Target Agent Selector: 自适应网格点选切换 */}
            <div>
              <label style={{ display: 'block', fontSize: '14px', marginBottom: '8px', fontWeight: 500, color: 'var(--text-secondary)' }}>
                选择配置目标 Agent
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
                      title="单击切换，双击编辑配置文件"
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
                          {agentItem.installed ? '已就绪' : '未检测到'}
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
                <label style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text-secondary)' }}>接口兼容性</label>
                {targetAgent === 'mcode' && (
                  <span style={{ fontSize: '11px', color: 'var(--text-tertiary, #9ca3af)' }}>
                    mcode 仅支持 OpenAI 兼容 / Anthropic
                  </span>
                )}
                {targetAgent === 'zcode' && (
                  <span style={{ fontSize: '11px', color: 'var(--text-tertiary, #9ca3af)' }}>
                    zcode 仅支持 OpenAI 兼容 / Anthropic
                  </span>
                )}
                {targetAgent === 'agy' && (
                  <span style={{ fontSize: '11px', color: 'var(--text-tertiary, #9ca3af)' }}>
                    agy 暂时仅支持 Gemini 原生接口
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
                  { id: 'openai', label: 'OpenAI 兼容' },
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
              <label style={{ display: 'block', fontSize: '14px', marginBottom: '6px', fontWeight: 500, color: 'var(--text-secondary)' }}>Provider 标识</label>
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
                placeholder="例如 loom, deepseek, siliconflow"
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '14px', marginBottom: '6px', fontWeight: 500, color: 'var(--text-secondary)' }}>Base URL</label>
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
                    ? '请输入站点根路径'
                    : protocol === 'anthropic'
                    ? 'https://api.anthropic.com/v1 或兼容端点'
                    : protocol === 'gemini'
                    ? 'https://generativelanguage.googleapis.com/v1beta 或兼容端点'
                    : 'https://api.openai.com/v1 或兼容端点'
                }
              />
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '14px', marginBottom: '6px', fontWeight: 500, color: 'var(--text-secondary)' }}>API Key</label>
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
                placeholder="sk-..."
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
                {fetchingModels ? '拉取中...' : '获取模型列表'}
              </button>
            </div>

            {models.length > 0 && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                  <label style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text-secondary)' }}>
                    选择模型 ({selectedModels.length}/{models.length})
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
                    {selectedModels.length === models.length ? '取消全选' : '全选'}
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
                {configuring ? '保存并绑定中...' : `写入 ${targetAgent === 'mcode' ? 'config.yaml' : targetAgent === 'zcode' ? 'provider_config.json' : targetAgent === 'agy' ? 'settings.gemini.json' : 'opencode.json'} & 自动创建 Loom 运行模板`}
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