import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { getCurrentWindow } from "@tauri-apps/api/window";
import WindowControlButtons from '../components/WindowControlButtons';
import { AgentIcon } from '../components/AgentIcon';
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
import AgentInstallTerminalModal from '../components/AgentInstallTerminalModal';
import type { AgentDiscoveryStatus, CliInstallStatus, CliTool, FetchedModel, Template } from '../types';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';
import { useDialog } from '../DialogContext';
import {
  cleanBaseUrlComment,
  formatCommandLine,
  maskSensitiveEnvValue,
  mergeCliArgs,
  normalizeAgyBaseUrl,
} from '../utils';

interface AgentManagementPageProps {
  onOpenTerminal?: (cmd: string) => void;
  /** 页面是否处于激活状态（用于切回页面时重新检测环境与最新版本） */
  active?: boolean;
  /** 当前主题（用于配置编辑弹窗内的 Monaco 编辑器） */
  theme?: 'day' | 'gray';
  /** 终端字号（用于独立页内置安装终端弹窗） */
  terminalFontSize?: string | number;
  /** 终端字体（用于独立页内置安装终端弹窗） */
  terminalFontFamily?: string;
  /** 左侧固定面板是否处于折叠状态（与项目区共用同一状态） */
  isSidebarCollapsed?: boolean;
  /** 点击左上角按钮切换左侧固定面板的折叠 / 展开 */
  onToggleSidebar?: () => void;
  /** 嵌入项目工作区 Tab 时为 true，隐藏自带顶栏与窗口控制按钮 */
  embedded?: boolean;
  /** 独立页模式下提供返回回调（例如从无项目空状态进入时返回） */
  onBack?: () => void;
}

type TargetAgentKey = 'mcode' | 'zcode' | 'agy' | 'opencode';

interface LatestVersionState {
  version: string | null;
  loading: boolean;
  error: string | null;
}

function compareSemver(v1?: string | null, v2?: string | null): number {
  if (!v1 || !v2) return 0;
  const normalize = (v: string) => {
    const clean = v.replace(/^v/i, '').split('+')[0];
    const dashIdx = clean.indexOf('-');
    const core = (dashIdx >= 0 ? clean.slice(0, dashIdx) : clean)
      .split('.')
      .map(n => parseInt(n, 10) || 0);
    const pre = dashIdx >= 0 ? clean.slice(dashIdx + 1).split('.').filter(Boolean) : [];
    return { core, pre };
  };
  const a = normalize(v1);
  const b = normalize(v2);
  for (let i = 0; i < Math.max(a.core.length, b.core.length); i++) {
    const x = a.core[i] ?? 0;
    const y = b.core[i] ?? 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

const STORAGE_KEY_TARGET_AGENT = 'loom_auto_config_target_agent';
const STORAGE_KEY_PROVIDER_ID = 'loom_opencode_provider_id';
const STORAGE_KEY_PROTOCOL = 'loom_opencode_protocol';
const STORAGE_KEY_BASE_URL = 'loom_opencode_base_url';
const STORAGE_KEY_API_KEY = 'loom_opencode_api_key';
const STORAGE_KEY_SUPPORTS_IMAGE = 'loom_agent_supports_image';

const AGENT_LIST: Array<{ key: TargetAgentKey; label: string }> = [
  { key: 'mcode', label: 'MiniMax Code' },
  { key: 'zcode', label: 'ZCode' },
  { key: 'agy', label: 'Antigravity CLI' },
  { key: 'opencode', label: 'OpenCode' },
];

const AGENT_DISPLAY_NAMES: Record<string, string> = {
  mcode: 'MiniMax Code',
  zcode: 'ZCode',
  agy: 'Antigravity CLI',
  opencode: 'OpenCode',
};

const AGENT_CONFIG_FILENAMES: Record<TargetAgentKey, string> = {
  mcode: 'config.yaml',
  zcode: 'provider_config.json',
  agy: 'settings.json',
  opencode: 'opencode.json',
};

/** 「保存并绑定」按钮上标注的目标配置文件名：agy 实际写入的是独立的 settings.gemini.json。 */
const AGENT_SAVE_CONFIG_FILENAMES: Record<TargetAgentKey, string> = {
  mcode: 'config.yaml',
  zcode: 'provider_config.json',
  agy: 'settings.gemini.json',
  opencode: 'opencode.json',
};

function matchesAgentTool(
  tool: CliTool | undefined,
  tpl: Template,
  agentKey: TargetAgentKey,
  selectedToolId?: string,
): boolean {
  // 绑定优先：模板绑定的 CLI 工具正是当前 Agent 的工具时直接命中
  if (tool && selectedToolId && tool.id === selectedToolId) return true;
  const haystack = `${tool?.name || ''} ${tool?.path || ''} ${tpl.name}`.toLowerCase();
  if (agentKey === 'agy') return haystack.includes('agy') || haystack.includes('antigravity');
  // mcode 只认 'mcode' 或完整词组 'minimax code'，避免其它 Agent 模板里的 'minimax' 模型名误命中
  if (agentKey === 'mcode') return haystack.includes('mcode') || haystack.includes('minimax code');
  if (agentKey === 'zcode') return haystack.includes('zcode');
  return haystack.includes('opencode');
}

export const AgentManagementPage: React.FC<AgentManagementPageProps> = ({
  onOpenTerminal,
  active,
  theme,
  terminalFontSize,
  terminalFontFamily,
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
  const [skillVersion, setSkillVersion] = useState<string>('0.9.10');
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

  const [providerId, setProviderId] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_PROVIDER_ID) || 'loom';
    } catch {
      return 'loom';
    }
  });
  const [protocol, setProtocol] = useState<'openai' | 'openai-responses' | 'gemini'>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY_PROTOCOL);
      if (saved === 'openai-responses' || saved === 'gemini' || saved === 'openai') {
        return saved;
      }
      return 'openai';
    } catch {
      return 'openai';
    }
  });
  const [supportsImage, setSupportsImage] = useState<boolean>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY_SUPPORTS_IMAGE) === 'true';
    } catch {
      return false;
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
  const [installModalState, setInstallModalState] = useState<{
    title: string;
    command: string;
  } | null>(null);

  // 右侧派生启动项实时预览数据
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
          })
        );
      }
    },
    [discovery, toast, t]
  );

  const handleProtocolChange = useCallback((val: 'openai' | 'openai-responses' | 'gemini') => {
    setProtocol(val);
    try {
      localStorage.setItem(STORAGE_KEY_PROTOCOL, val);
    } catch {
      /* ignore */
    }
  }, []);

  const handleSupportsImageChange = useCallback((checked: boolean) => {
    setSupportsImage(checked);
    try {
      localStorage.setItem(STORAGE_KEY_SUPPORTS_IMAGE, String(checked));
    } catch {
      /* ignore */
    }
  }, []);

  const handleSelectTargetAgent = useCallback(
    (agentKey: TargetAgentKey) => {
      setTargetAgent(agentKey);
      try {
        localStorage.setItem(STORAGE_KEY_TARGET_AGENT, agentKey);
      } catch {
        /* ignore */
      }
      if (agentKey === 'mcode' && protocol === 'gemini') {
        handleProtocolChange('openai');
      } else if (agentKey === 'agy' && protocol !== 'gemini') {
        handleProtocolChange('gemini');
      } else if (agentKey === 'zcode' && protocol === 'gemini') {
        handleProtocolChange('openai');
      }
    },
    [protocol, handleProtocolChange]
  );

  const handleProviderIdChange = (val: string) => {
    setProviderId(val);
    try {
      localStorage.setItem(STORAGE_KEY_PROVIDER_ID, val);
    } catch {
      /* ignore */
    }
  };

  const handleBaseUrlChange = (val: string) => {
    setBaseUrl(val);
    try {
      localStorage.setItem(STORAGE_KEY_BASE_URL, val);
    } catch {
      /* ignore */
    }
  };

  const handleApiKeyChange = (val: string) => {
    setApiKey(val);
    try {
      localStorage.setItem(STORAGE_KEY_API_KEY, val);
    } catch {
      /* ignore */
    }
  };

  const loadSkillPaths = useCallback(async () => {
    try {
      const paths = await getInjectedSkillPaths();
      if (Array.isArray(paths)) setInjectedPaths(paths);
    } catch {
      // ignore
    }
  }, []);

  const syncDiscoveredAgents = useCallback(async (agents: { name: string; executable_path?: string }[]) => {
    try {
      const tools = await getCliTools();
      const safeTools = Array.isArray(tools) ? tools : [];
      let hasNew = false;
      for (const agent of agents) {
        if (!agent.executable_path) continue;
        const exists = safeTools.some(
          item => item.path === agent.executable_path || item.name.toLowerCase() === agent.name.toLowerCase()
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

  const applyDiscoveryResult = useCallback(
    (res: AgentDiscoveryStatus | null) => {
      if (!res) return;
      setDiscovery(res);
      if (Array.isArray(res.agents) && res.agents.length > 0) {
        const knownKeys = res.agents
          .map(a => a.name.toLowerCase())
          .filter((k): k is TargetAgentKey =>
            k === 'mcode' || k === 'zcode' || k === 'agy' || k === 'opencode'
          );
        if (knownKeys.length > 0 && !knownKeys.includes(targetAgent)) {
          handleSelectTargetAgent(knownKeys[0]);
        }
      }
    },
    [targetAgent, handleSelectTargetAgent]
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
    window.addEventListener('loom-refresh-data', onRefresh);
    return () => window.removeEventListener('loom-refresh-data', onRefresh);
  }, [loadPreviewData]);

  const handleRunInstallCommand = useCallback(
    (title: string, command: string) => {
      if (onOpenTerminal) {
        onOpenTerminal(command);
        return;
      }
      setInstallModalState({ title, command });
    },
    [onOpenTerminal]
  );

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
    const rawUrl = baseUrl.trim();
    if (!rawUrl) {
      toast.error(t('agents.toast.baseUrlRequired'));
      return;
    }
    const cleanUrl = targetAgent === 'agy' ? normalizeAgyBaseUrl(rawUrl) : cleanBaseUrlComment(rawUrl);
    if (cleanUrl !== baseUrl) {
      setBaseUrl(cleanUrl);
      try {
        localStorage.setItem(STORAGE_KEY_BASE_URL, cleanUrl);
      } catch {
        /* ignore */
      }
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
      toast.error(
        t('agents.toast.fetchModelsFailed', {
          error: err instanceof Error ? err.message : String(err),
        })
      );
    } finally {
      setFetchingModels(false);
    }
  };

  const handleToggleModel = (id: string) => {
    setSelectedModels(prev => (prev.includes(id) ? prev.filter(m => m !== id) : [...prev, id]));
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
      try {
        localStorage.setItem(STORAGE_KEY_BASE_URL, cleanUrl);
      } catch {
        /* ignore */
      }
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
        toast.success(t('agents.toast.savedConfig', { file: 'provider_config.json', protocol, count: selectedModels.length }));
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
          item => item.name.toLowerCase() === targetAgent || item.path === currentAgent.executable_path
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
          const existing = existingTemplates.find(item => item.cli_id === targetToolId && item.name === tplName);

          if (targetAgent === 'agy') {
            const normalizedUrl = normalizeAgyBaseUrl(baseUrl);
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
                existing.env_mode || 'inherit'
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
                existing.env_mode || 'inherit'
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
    } catch (err: unknown) {
      toast.error(
        t('agents.toast.configFailed', {
          error: err instanceof Error ? err.message : String(err),
        })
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
    [dialog, t, toast, loadPreviewData]
  );

  const selectedAgentDiscovery = useMemo(
    () => discovery?.agents.find(a => a.name.toLowerCase() === targetAgent),
    [discovery, targetAgent]
  );

  const selectedLatestInfo = latestVersions[targetAgent];
  const selectedHasNewVersion = Boolean(
    selectedAgentDiscovery?.installed &&
      selectedAgentDiscovery?.version &&
      selectedLatestInfo?.version &&
      compareSemver(selectedAgentDiscovery.version, selectedLatestInfo.version) < 0
  );

  const matchingCliToolForSelected = useMemo(
    () =>
      cliTools.find(
        item =>
          item.name.toLowerCase() === targetAgent ||
          item.path === selectedAgentDiscovery?.executable_path
      ),
    [cliTools, targetAgent, selectedAgentDiscovery]
  );

  const cliToolById = useMemo(
    () => new Map(cliTools.map(item => [item.id, item])),
    [cliTools]
  );

  const filteredPreviewTemplates = useMemo(() => {
    if (previewScope === 'all') return templates;
    return templates.filter(tpl => {
      const tool = cliToolById.get(tpl.cli_id);
      return matchesAgentTool(tool, tpl, targetAgent, matchingCliToolForSelected?.id);
    });
  }, [templates, cliToolById, previewScope, targetAgent, matchingCliToolForSelected]);

  const previewTemplateList = useMemo(() => {
    if (filteredPreviewTemplates.length === 0) return null;
    return (
      <div className="agent-preview-list">
        {filteredPreviewTemplates.map(tpl => {
          const tool = cliToolById.get(tpl.cli_id);
          const mergedArgs = mergeCliArgs(tool?.custom_args || [], tpl.args || []);
          const fullCmd = formatCommandLine([tool?.name || targetAgent, ...mergedArgs]);
          const envEntries = Object.entries(tpl.env || {});

          return (
            <div key={tpl.id} className="agent-preview-card">
              <div className="agent-preview-card-top">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
                  <AgentIcon
                    command={tool?.name || targetAgent}
                    cliPath={tool?.path}
                    name={tpl.name}
                    size={18}
                  />
                  <span
                    style={{
                      fontSize: '13px',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tpl.name}
                  </span>
                  {tool && (
                    <span className="badge badge-purple" style={{ fontSize: '10px', flexShrink: 0 }}>
                      {tool.name}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ fontSize: '11px', padding: '3px 8px' }}
                    onClick={() => setTemplateModalState({ open: true, template: tpl })}
                  >
                    {t('agents.preview.edit')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ fontSize: '11px', padding: '3px 8px', color: 'var(--accent-red)' }}
                    onClick={() => handleDeleteTemplate(tpl)}
                  >
                    {t('agents.preview.delete')}
                  </button>
                </div>
              </div>

              <div className="agent-preview-cmd" title={fullCmd}>
                {fullCmd}
              </div>

              {envEntries.length > 0 && (
                <div className="agent-preview-env-row">
                  {envEntries.map(([k, v]) => (
                    <span key={k} className="agent-preview-env-badge">
                      {k}={maskSensitiveEnvValue(k, v)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  }, [filteredPreviewTemplates, cliToolById, targetAgent, t, handleDeleteTemplate]);

  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', height: '100%', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      {!embedded && (
        <div
          data-tauri-drag-region
          style={{
            display: 'flex',
            alignItems: 'stretch',
            justifyContent: 'space-between',
            height: '30px',
            minHeight: '30px',
            padding: '0px',
            gap: '0px',
            flexShrink: 0,
          }}
        >
          <div
            data-tauri-drag-region
            style={{ display: 'flex', gap: '6px', alignItems: 'center', alignSelf: 'stretch', paddingLeft: '0px', minWidth: 0 }}
          >
            {onToggleSidebar && (
              <button
                onClick={onToggleSidebar}
                className="sidebar-toggle-mini-btn"
                title={isSidebarCollapsed ? t('proj.sidebar.expand') : t('proj.sidebar.collapse')}
                style={{ marginLeft: '0px', marginRight: '0px' }}
              >
                {isSidebarCollapsed ? '▶' : '◀'}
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
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
              style={{
                margin: 0,
                paddingLeft: onToggleSidebar || onBack ? '2px' : '16px',
                fontSize: '13px',
                fontWeight: 600,
                lineHeight: 1,
                color: 'var(--text-primary)',
                userSelect: 'none',
                cursor: 'default',
                whiteSpace: 'nowrap',
              }}
            >
              {t('agents.title')}
            </h1>
          </div>
          <div style={{ display: 'flex', gap: '0px', alignItems: 'stretch', alignSelf: 'stretch', height: '100%' }}>
            <WindowControlButtons />
          </div>
        </div>
      )}

      <div className="guide-scroll-container">
        <div data-tauri-drag-region={embedded ? undefined : ''} style={{ maxWidth: '1200px', margin: '0 auto', color: 'var(--text-primary)', minWidth: 0 }}>
          {/* 顶部环境速览 + 重新检测条 */}
          <div className="agent-env-strip">
            <div className="agent-env-pills">
              <span className={`agent-env-pill ${cliStatus?.installed || cliStatus?.is_dev ? 'ok' : 'warn'}`}>
                <span>{t('agents.cliTitle')}</span>
                {cliStatus?.version && <code>v{cliStatus.version}</code>}
                {!cliStatus?.is_dev && (
                  <button
                    type="button"
                    onClick={handleInstallCli}
                    disabled={installingCli}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: 'inherit',
                      textDecoration: 'underline',
                      cursor: 'pointer',
                      fontSize: '11px',
                      padding: '0 2px',
                    }}
                  >
                    {installingCli ? t('agents.installing') : t('agents.installRepair')}
                  </button>
                )}
              </span>

              <span className={`agent-env-pill ${injectedPaths.length > 0 ? 'ok' : 'warn'}`}>
                <span>{t('agents.skillTitle')}</span>
                <code>v{skillVersion}</code>
                <button
                  type="button"
                  onClick={handleInjectSkills}
                  disabled={injectingSkill}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'inherit',
                    textDecoration: 'underline',
                    cursor: 'pointer',
                    fontSize: '11px',
                    padding: '0 2px',
                  }}
                >
                  {injectingSkill ? t('agents.injecting') : t('agents.manualInject')}
                </button>
              </span>

              {discovery && (
                <span className={`agent-env-pill ${discovery.npm_installed ? 'ok' : 'warn'}`}>
                  <span>{t('agents.nodeTitle')}: {discovery.npm_installed ? t('agents.status.ready') : t('agents.status.notDetected')}</span>
                  {!discovery.npm_installed && (
                    <button
                      type="button"
                      onClick={() =>
                        handleRunInstallCommand(
                          t('agents.installModal.title.install', { name: t('agents.nodeTitle') }),
                          discovery.node_install_command
                        )
                      }
                      style={{
                        background: 'none',
                        border: 'none',
                        color: 'inherit',
                        textDecoration: 'underline',
                        cursor: 'pointer',
                        fontSize: '11px',
                        padding: '0 2px',
                      }}
                    >
                      {t('agents.btn.install')}
                    </button>
                  )}
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              style={{
                padding: '5px 12px',
                borderRadius: 'var(--radius-sm, 6px)',
                border: '1px solid var(--border-subtle)',
                background: 'var(--bg-elevated)',
                color: 'var(--text-secondary)',
                cursor: refreshing ? 'default' : 'pointer',
                fontSize: '12px',
                fontWeight: 500,
                flexShrink: 0,
              }}
            >
              {refreshing ? t('agents.detecting') : t('agents.reDetect')}
            </button>
          </div>

          {/* 顶部 Agent 选择卡网格（带品牌矢量图标与版本徽标） */}
          <div style={{ marginBottom: '18px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
              <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>{t('agents.subtitle')}</span>
            </div>
            <div className="guide-agent-selector-grid">
              {AGENT_LIST.map(agentItem => {
                const disc = discovery?.agents.find(a => a.name.toLowerCase() === agentItem.key);
                const latestInfo = latestVersions[agentItem.key];
                const isSelected = targetAgent === agentItem.key;
                const hasNewVersion = Boolean(
                  disc?.installed &&
                    disc?.version &&
                    latestInfo?.version &&
                    compareSemver(disc.version, latestInfo.version) < 0
                );
                const isLatest = Boolean(
                  disc?.installed &&
                    disc?.version &&
                    latestInfo?.version &&
                    compareSemver(disc.version, latestInfo.version) >= 0
                );

                return (
                  <button
                    key={agentItem.key}
                    type="button"
                    className={`agent-selector-card ${isSelected ? 'active' : ''}`}
                    onClick={() => handleSelectTargetAgent(agentItem.key)}
                    onDoubleClick={() => handleOpenConfigEditor(agentItem.key, disc?.config_path)}
                    title={t('agents.agentCardTip')}
                  >
                    <AgentIcon command={agentItem.key} size={22} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span
                          style={{
                            fontSize: '13px',
                            fontWeight: 600,
                            color: 'var(--text-primary)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {agentItem.label}
                        </span>
                        {isLatest && (
                          <span
                            style={{
                              padding: '1px 6px',
                              borderRadius: '999px',
                              fontSize: '10px',
                              background: 'var(--accent-emerald-dim)',
                              color: 'var(--accent-emerald)',
                              flexShrink: 0,
                            }}
                          >
                            {t('agents.badge.latest')}
                          </span>
                        )}
                        {hasNewVersion && (
                          <span
                            style={{
                              padding: '1px 6px',
                              borderRadius: '999px',
                              fontSize: '10px',
                              background: 'rgba(245, 158, 11, 0.14)',
                              color: 'var(--accent-amber)',
                              flexShrink: 0,
                            }}
                          >
                            {t('agents.badge.updateAvailable')}
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 3, fontSize: '11px', color: 'var(--text-secondary)' }}>
                        <span style={{ fontFamily: 'monospace' }}>
                          {disc?.installed
                            ? disc.version
                              ? `v${disc.version}`
                              : t('agents.version.unknown')
                            : t('agents.version.notInstalled')}
                        </span>
                        {!isLatest && !hasNewVersion && (
                          <span>· {disc?.installed ? t('agents.status.ready') : t('agents.status.notDetected')}</span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 底部所见即所得双栏：左侧聚焦当前 Agent 配置，右侧实时预览生成的派生启动项 */}
          <div className="guide-grid">
            {/* 左栏：当前选中 Agent 的聚焦配置区 */}
            <section className="guide-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '14px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                  <AgentIcon command={targetAgent} size={24} />
                  <h2 style={{ fontSize: '17px', margin: 0, color: 'var(--text-primary)' }}>
                    {AGENT_DISPLAY_NAMES[targetAgent]}
                  </h2>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => handleOpenConfigEditor(targetAgent, selectedAgentDiscovery?.config_path)}
                    title={t('agents.btn.editFile', { file: AGENT_CONFIG_FILENAMES[targetAgent] })}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 'var(--radius-sm, 6px)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-elevated)',
                      color: 'var(--text-primary)',
                      cursor: 'pointer',
                      fontSize: '12px',
                      fontWeight: 500,
                    }}
                  >
                    {t('agents.btn.editConfig')}
                  </button>
                  {targetAgent === 'agy' && (
                    <button
                      type="button"
                      onClick={() => handleOpenConfigEditor('agy-gemini')}
                      title={t('agents.editAgyGeminiTip')}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 'var(--radius-sm, 6px)',
                        border: '1px solid var(--border-subtle)',
                        background: 'var(--bg-elevated)',
                        color: 'var(--text-primary)',
                        cursor: 'pointer',
                        fontSize: '12px',
                        fontWeight: 500,
                      }}
                    >
                      {t('agents.btn.editFile', { file: 'settings.gemini.json' })}
                    </button>
                  )}
                </div>
              </div>

              {/* 当前 Agent 安装状态 / 新版本横幅 */}
              {selectedAgentDiscovery && (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    background: 'var(--bg-surface)',
                    marginBottom: '14px',
                    fontSize: '12px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {t('agents.version.current')}
                        <strong style={{ fontFamily: 'monospace', color: 'var(--text-primary)' }}>
                          {selectedAgentDiscovery.installed
                            ? selectedAgentDiscovery.version
                              ? `v${selectedAgentDiscovery.version}`
                              : t('agents.version.unknown')
                            : t('agents.version.notInstalled')}
                        </strong>
                      </span>
                      <span style={{ color: 'var(--text-tertiary)' }}>·</span>
                      <span style={{ color: 'var(--text-secondary)' }}>
                        {t('agents.version.latest')}
                        <strong style={{ fontFamily: 'monospace', color: 'var(--text-primary)' }}>
                          {selectedLatestInfo?.loading
                            ? t('agents.detecting')
                            : selectedLatestInfo?.version
                              ? `v${selectedLatestInfo.version}`
                              : selectedLatestInfo?.error
                                ? t('agents.version.checkFailed')
                                : '--'}
                        </strong>
                      </span>
                      {selectedLatestInfo?.error && (
                        <button
                          type="button"
                          onClick={() => retryCheckLatestVersion(targetAgent)}
                          style={{
                            background: 'none',
                            border: 'none',
                            color: 'var(--accent-blue, #3b82f6)',
                            fontSize: '11px',
                            cursor: 'pointer',
                            textDecoration: 'underline',
                            padding: 0,
                          }}
                        >
                          {t('agents.btn.retry')}
                        </button>
                      )}
                    </div>

                    {!selectedAgentDiscovery.installed &&
                      (!selectedAgentDiscovery.install_command.startsWith('npm') || discovery?.npm_installed ? (
                        <button
                          type="button"
                          onClick={() =>
                            handleRunInstallCommand(
                              t('agents.installModal.title.install', {
                                name: AGENT_DISPLAY_NAMES[targetAgent],
                              }),
                              selectedAgentDiscovery.install_command
                            )
                          }
                          style={{
                            padding: '4px 10px',
                            fontSize: '11px',
                            borderRadius: '5px',
                            background: 'var(--accent-blue, #3b82f6)',
                            color: '#fff',
                            border: 'none',
                            cursor: 'pointer',
                          }}
                        >
                          {t('agents.btn.install')}
                        </button>
                      ) : (
                        <span style={{ fontSize: '11px', color: 'var(--accent-amber)' }}>
                          {t('agents.btn.needNode')}
                        </span>
                      ))}
                  </div>

                  {selectedHasNewVersion && (
                    <div
                      style={{
                        padding: '7px 10px',
                        borderRadius: '6px',
                        background: 'rgba(245, 158, 11, 0.1)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '8px',
                      }}
                    >
                      <span style={{ color: 'var(--accent-amber)' }}>
                        {t('agents.updateBanner', {
                          latest: selectedLatestInfo?.version || '',
                          current: selectedAgentDiscovery.version || '',
                        })}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          handleRunInstallCommand(
                            t('agents.installModal.title.update', {
                              name: AGENT_DISPLAY_NAMES[targetAgent],
                            }),
                            targetAgent === 'agy' ? 'agy update' : selectedAgentDiscovery.install_command
                          )
                        }
                        style={{
                          padding: '3px 9px',
                          fontSize: '11px',
                          borderRadius: '4px',
                          background: 'var(--accent-amber)',
                          color: '#fff',
                          border: 'none',
                          cursor: 'pointer',
                          fontWeight: 500,
                        }}
                      >
                        {t('agents.btn.update')}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* 简洁模型配置表单 */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', minWidth: 0 }}>
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px', marginBottom: '6px' }}>
                    <label style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-secondary)' }}>
                      {t('agents.protocol.label')}
                    </label>
                    {targetAgent === 'mcode' && (
                      <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>{t('agents.protocol.mcodeHint')}</span>
                    )}
                    {targetAgent === 'zcode' && (
                      <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>{t('agents.protocol.zcodeHint')}</span>
                    )}
                    {targetAgent === 'agy' && (
                      <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>{t('agents.protocol.agyHint')}</span>
                    )}
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns:
                        targetAgent === 'agy' ? 'minmax(0, 1fr)' : 'repeat(auto-fit, minmax(min(100%, 116px), 1fr))',
                      gap: '6px',
                      background: 'var(--bg-surface)',
                      padding: '4px',
                      borderRadius: 'var(--radius-sm, 6px)',
                    }}
                  >
                    {(targetAgent === 'agy'
                      ? [{ id: 'gemini', label: 'Gemini' }]
                      : [
                          { id: 'openai', label: t('agents.protocol.openai') },
                          { id: 'openai-responses', label: t('agents.protocol.openaiResponses') },
                          ...(targetAgent === 'opencode' ? [{ id: 'gemini', label: 'Gemini' }] : []),
                        ]
                    ).map(p => {
                      const isActive = protocol === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handleProtocolChange(p.id as 'openai' | 'openai-responses' | 'gemini')}
                          style={{
                            padding: '6px 8px',
                            fontSize: '13px',
                            fontWeight: isActive ? 600 : 400,
                            borderRadius: '4px',
                            border: 'none',
                            background: isActive ? 'var(--accent-purple)' : 'transparent',
                            color: isActive ? '#ffffff' : 'var(--text-secondary)',
                            cursor: 'pointer',
                            textAlign: 'center',
                          }}
                        >
                          {p.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', marginBottom: '6px', fontWeight: 500, color: 'var(--text-secondary)' }}>
                    {t('agents.providerIdLabel')}
                  </label>
                  <input
                    type="text"
                    className="input"
                    value={providerId}
                    onChange={e => handleProviderIdChange(e.target.value)}
                    placeholder={t('agents.providerIdPlaceholder')}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', marginBottom: '6px', fontWeight: 500, color: 'var(--text-secondary)' }}>
                    {t('agents.field.baseUrl')}
                  </label>
                  <input
                    type="text"
                    className="input"
                    value={baseUrl}
                    onChange={e => handleBaseUrlChange(e.target.value)}
                    onBlur={() => {
                      const cleaned =
                        targetAgent === 'agy' ? normalizeAgyBaseUrl(baseUrl) : cleanBaseUrlComment(baseUrl);
                      if (cleaned !== baseUrl) {
                        handleBaseUrlChange(cleaned);
                      }
                    }}
                    placeholder={
                      targetAgent === 'agy'
                        ? t('agents.baseUrlPlaceholder.agy')
                        : protocol === 'gemini'
                          ? t('agents.baseUrlPlaceholder.gemini')
                          : t('agents.baseUrlPlaceholder.openai')
                    }
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '13px', marginBottom: '6px', fontWeight: 500, color: 'var(--text-secondary)' }}>
                    {t('agents.field.apiKey')}
                  </label>
                  <input
                    type="password"
                    className="input"
                    value={apiKey}
                    onChange={e => handleApiKeyChange(e.target.value)}
                    placeholder={t('agents.placeholder.apiKey')}
                  />
                </div>

                {targetAgent !== 'agy' && (
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '10px',
                      cursor: 'pointer',
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm, 6px)',
                      background: 'var(--bg-surface)',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={supportsImage}
                      onChange={e => handleSupportsImageChange(e.target.checked)}
                      style={{ marginTop: '2px', accentColor: 'var(--accent-purple)' }}
                    />
                    <span style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                      <span style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-primary)' }}>
                        {t('agents.field.supportsImage')}
                      </span>
                      <span style={{ fontSize: '11px', color: 'var(--text-tertiary)' }}>
                        {t('agents.field.supportsImageHint')}
                      </span>
                    </span>
                  </label>
                )}

                <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={handleFetchModels}
                    disabled={fetchingModels}
                    className="btn btn-ghost"
                    style={{
                      padding: '8px 16px',
                      borderRadius: 'var(--radius-sm, 6px)',
                      border: '1px solid var(--border-subtle)',
                      background: 'var(--bg-elevated)',
                    }}
                  >
                    {fetchingModels ? t('agents.btn.fetchingModels') : t('agents.btn.fetchModels')}
                  </button>
                </div>

                {models.length > 0 && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '8px' }}>
                      <label style={{ fontSize: '13px', fontWeight: 500, color: 'var(--text-secondary)' }}>
                        {t('agents.selectModels', { selected: selectedModels.length, total: models.length })}
                      </label>
                      <button
                        type="button"
                        onClick={handleSelectAllModels}
                        style={{
                          fontSize: '12px',
                          padding: '2px 8px',
                          borderRadius: 'var(--radius-sm, 4px)',
                          border: '1px solid var(--border-subtle)',
                          background: 'transparent',
                          color: 'var(--text-secondary)',
                          cursor: 'pointer',
                        }}
                      >
                        {selectedModels.length === models.length ? t('onboard.btn.unselectAll') : t('onboard.btn.selectAll')}
                      </button>
                    </div>
                    <div
                      style={{
                        maxHeight: '150px',
                        overflowY: 'auto',
                        border: '1px solid var(--border-subtle)',
                        borderRadius: 'var(--radius-sm, 6px)',
                        background: 'var(--bg-surface)',
                        padding: '6px',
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
                              padding: '5px 8px',
                              borderRadius: '4px',
                              cursor: 'pointer',
                              background: checked ? 'var(--bg-elevated)' : 'transparent',
                              color: 'var(--text-primary)',
                              fontSize: '13px',
                              userSelect: 'none',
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
                    type="button"
                    onClick={handleSaveConfig}
                    disabled={configuring}
                    style={{
                      marginTop: '2px',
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
                    {configuring
                      ? t('agents.btn.savingAndBinding')
                      : t('agents.btn.saveAndBind', { file: AGENT_SAVE_CONFIG_FILENAMES[targetAgent] })}
                  </button>
                )}
              </div>
            </section>

            {/* 右栏：所见即所得 —— 派生启动项实时预览与管理 */}
            <section className="guide-section">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
                <div style={{ minWidth: 0 }}>
                  <h2 style={{ fontSize: '17px', margin: 0, color: 'var(--text-primary)' }}>
                    {t('agents.preview.title')}
                  </h2>
                  <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
                    {t('agents.preview.subtitle')}
                  </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <div className="template-modal-segmented">
                    <button
                      type="button"
                      className={`template-modal-seg-btn ${previewScope === 'current' ? 'active' : ''}`}
                      onClick={() => setPreviewScope('current')}
                    >
                      {t('agents.preview.filterCurrent')}
                    </button>
                    <button
                      type="button"
                      className={`template-modal-seg-btn ${previewScope === 'all' ? 'active' : ''}`}
                      onClick={() => setPreviewScope('all')}
                    >
                      {t('agents.preview.filterAll')}
                    </button>
                  </div>

                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ fontSize: '12px', padding: '5px 12px' }}
                    onClick={() => setTemplateModalState({ open: true })}
                  >
                    {t('agents.preview.newBtn')}
                  </button>
                </div>
              </div>

              {filteredPreviewTemplates.length === 0 ? (
                <div className="ext-empty-card">{t('agents.preview.empty')}</div>
              ) : (
                previewTemplateList
              )}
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

      {installModalState && (
        <AgentInstallTerminalModal
          title={installModalState.title}
          command={installModalState.command}
          theme={theme}
          fontSize={terminalFontSize}
          fontFamily={terminalFontFamily}
          onClose={() => {
            setInstallModalState(null);
            void handleRefresh();
          }}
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
