/**
 * 右栏推进式 MCP 商店视图（spec 106）。
 *
 * 全程在右栏容器内通过两级推进视图交互，不使用任何弹窗：
 * - Stage 1（browse）：数据源切换（精选 / GitHub / Official / 自定义）、搜索、分类、卡片列表与分页加载
 * - Stage 2（install）：安装方式选择、动态参数 / 目录选取 / $LOOM:KEY 绑定或行内新建、实时预览与一键写入同步
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createGlobalEnvVar,
  hubSync,
  hubUpsert,
  mcpRegistryGetSettings,
  mcpRegistryRefreshRuntimes,
  mcpRegistrySaveSettings,
  mcpRegistrySearch,
  selectDirectory,
  updateGlobalEnvVar,
} from '../api';
import { useI18n } from '../I18nContext';
import { useToast } from '../ToastContext';
import { formatCommandLine } from '../utils';
import type {
  GlobalEnvVar,
  HubServer,
  HubServerView,
  RegistryInputVar,
  RegistryInstallOption,
  RegistryPage,
  RegistryServerItem,
  RegistrySettings,
  RegistrySortBy,
  RegistrySource,
} from '../types';

export interface McpStoreSnapshot {
  source: RegistrySource;
  customUrlInput: string;
  activeCustomUrl: string | null;
  query: string;
  category: string;
  sortBy?: RegistrySortBy;
  page: RegistryPage | null;
  runtimes: string[] | null;
  lastSyncTargets: string[];
}

export interface McpStorePaneProps {
  active: boolean;
  agents: string[];
  hubServers: HubServerView[];
  globalVars: GlobalEnvVar[];
  initialSettings?: RegistrySettings | null;
  initialSnapshot?: McpStoreSnapshot | null;
  onSnapshotChange?: (snapshot: McpStoreSnapshot) => void;
  onSettingsChanged?: (settings: RegistrySettings) => void;
  onRefreshGlobalVars: () => Promise<void>;
  onInstalled: () => Promise<void>;
  onBack: () => void;
}

const SOURCES: RegistrySource[] = ['curated', 'github', 'official', 'custom'];
const SORT_OPTIONS: RegistrySortBy[] = ['default', 'stars', 'recent', 'name'];
const CATEGORIES = [
  'all',
  'docs',
  'browser',
  'search',
  'filesystem',
  'git',
  'database',
  'thinking',
  'productivity',
  'cloud',
  'other',
] as const;

const FALLBACK_AGENTS = ['opencode', 'mcode', 'zcode', 'agy'];
const PATH_HINT_RE = /(dir|path|repo|folder|root|workspace)/i;
const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function formatStarCount(stars: number): string {
  if (stars >= 1_000_000) {
    return `${(stars / 1_000_000).toFixed(1).replace(/\.0$/, '')}m`;
  }
  if (stars >= 1_000) {
    return `${(stars / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  }
  return String(stars);
}

function toEpochMs(raw?: string | null): number {
  if (!raw) return -1;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? -1 : parsed;
}

function applyTemplateToken(template: string, token: string, value: string): string {
  return template.replaceAll(`{${token}}`, value);
}

function formatVarRef(input: RegistryInputVar, key: string): string {
  const refToken = `$LOOM:${key}`;
  if (input.value_template && input.value_template.includes(`{${input.name}}`)) {
    return applyTemplateToken(input.value_template, input.name, refToken);
  }
  return refToken;
}

function pickInitialOption(item: RegistryServerItem, runtimes: string[]): RegistryInstallOption | null {
  if (item.install_options.length === 0) return null;
  const readyOpt = item.install_options.find(
    (opt) => !opt.runtime || runtimes.includes(opt.runtime),
  );
  return readyOpt ?? item.install_options[0];
}

function buildInitialParamValues(option: RegistryInstallOption | null): Record<string, string> {
  if (!option) return {};
  const next: Record<string, string> = {};
  for (const inp of option.inputs) {
    if (inp.default_value) {
      next[inp.name] = inp.default_value;
    } else if (inp.kind === 'header' && inp.value_template && inp.value_template.includes(`{${inp.name}}`)) {
      next[inp.name] = '';
    } else {
      next[inp.name] = '';
    }
  }
  return next;
}

function buildHubServerFromOption(
  option: RegistryInstallOption,
  values: Record<string, string>,
  targets: string[],
): { server: HubServer; missingRequired: RegistryInputVar[] } {
  const missingRequired: RegistryInputVar[] = [];
  for (const inp of option.inputs) {
    const raw = (values[inp.name] ?? '').trim();
    if (inp.required && !raw) {
      missingRequired.push(inp);
    }
  }

  const normalizedTargets = targets.length > 0 ? targets : ['all'];

  if (option.kind === 'stdio') {
    const argsOut: string[] = [];
    const argInputsByToken = new Map<string, RegistryInputVar>();
    for (const inp of option.inputs) {
      if (inp.kind === 'arg') argInputsByToken.set(inp.name, inp);
    }

    for (const rawArg of option.args_template) {
      let replaced = rawArg;
      let shouldSkipArg = false;

      for (const [token] of argInputsByToken) {
        const marker = `{${token}}`;
        if (replaced.includes(marker)) {
          const val = (values[token] ?? '').trim();
          if (!val) {
            shouldSkipArg = true;
            break;
          }
          replaced = replaced.replaceAll(marker, val);
        }
      }

      if (shouldSkipArg) {
        // 若前一个参数是专门引导此值的独立 flag（如 --repository），一并省略避免残留孤立参数。
        if (argsOut.length > 0 && argsOut[argsOut.length - 1].startsWith('-')) {
          argsOut.pop();
        }
        continue;
      }
      argsOut.push(replaced);
    }

    const envOut: Record<string, string> = {};
    const envInputsByToken = new Map<string, RegistryInputVar>();
    for (const inp of option.inputs) {
      if (inp.kind === 'env') envInputsByToken.set(inp.name, inp);
    }
    for (const [envKey, tpl] of Object.entries(option.env_template)) {
      let resolved = tpl;
      let matchedEmpty = false;
      for (const [token] of envInputsByToken) {
        const marker = `{${token}}`;
        if (resolved.includes(marker)) {
          const val = (values[token] ?? '').trim();
          if (!val) {
            matchedEmpty = true;
            break;
          }
          resolved = resolved.replaceAll(marker, val);
        }
      }
      if (!matchedEmpty && resolved.trim()) {
        envOut[envKey] = resolved;
      }
    }

    return {
      server: {
        transport: 'stdio',
        command: option.command ?? '',
        args: argsOut,
        env: envOut,
        url: null,
        headers: {},
        enabled: true,
        targets: normalizedTargets,
      },
      missingRequired,
    };
  }

  // http / sse remote
  let urlOut = option.url_template ?? '';
  for (const inp of option.inputs) {
    if (inp.kind === 'url_var') {
      const marker = `{${inp.name}}`;
      if (urlOut.includes(marker)) {
        urlOut = urlOut.replaceAll(marker, (values[inp.name] ?? '').trim());
      }
    }
  }

  const headersOut: Record<string, string> = {};
  const headerInputsByToken = new Map<string, RegistryInputVar>();
  for (const inp of option.inputs) {
    if (inp.kind === 'header') headerInputsByToken.set(inp.name, inp);
  }

  for (const [headerName, tpl] of Object.entries(option.headers_template)) {
    let resolved = tpl;
    let emptyInput = false;
    for (const [token] of headerInputsByToken) {
      const marker = `{${token}}`;
      if (resolved.includes(marker)) {
        const val = (values[token] ?? '').trim();
        if (!val) {
          emptyInput = true;
          break;
        }
        // 若用户在输入框中自己写了完整前缀（如已经输入 "Bearer $LOOM:KEY" 或 "Bearer ghp_xxx"），
        // 且模板本身恰好是 "Bearer {TOKEN}"，避免重复拼接成 "Bearer Bearer ..."。
        if (
          tpl.toLowerCase().startsWith('bearer ') &&
          val.toLowerCase().startsWith('bearer ')
        ) {
          resolved = val;
        } else {
          resolved = resolved.replaceAll(marker, val);
        }
      }
    }
    if (!emptyInput && resolved.trim()) {
      headersOut[headerName] = resolved;
    }
  }

  return {
    server: {
      transport: option.kind === 'sse' ? 'sse' : 'http',
      command: null,
      args: [],
      env: {},
      url: urlOut,
      headers: headersOut,
      enabled: true,
      targets: normalizedTargets,
    },
    missingRequired,
  };
}

export function McpStorePane({
  active,
  agents,
  hubServers,
  globalVars,
  initialSettings,
  initialSnapshot,
  onSnapshotChange,
  onSettingsChanged,
  onRefreshGlobalVars,
  onInstalled,
  onBack,
}: McpStorePaneProps) {
  const { language, t } = useI18n();
  const toast = useToast();
  const initialSnap = initialSnapshot ?? null;

  // 右栏商店内部两级视图状态（目录 browse -> 单条目配置 install）
  const [stage, setStage] = useState<'browse' | 'install'>('browse');
  const [stageDir, setStageDir] = useState<'idle' | 'push' | 'pop'>('idle');

  // Stage 1 状态（优先从会话快照或预读持久化配置恢复，避免切回商店时重拉闪烁）
  const [source, setSource] = useState<RegistrySource>(
    () => initialSnap?.source ?? initialSettings?.default_source ?? 'curated',
  );
  const [customUrlInput, setCustomUrlInput] = useState(
    () => initialSnap?.customUrlInput ?? initialSettings?.custom_url ?? '',
  );
  const [activeCustomUrl, setActiveCustomUrl] = useState<string | null>(
    () => initialSnap?.activeCustomUrl ?? initialSettings?.custom_url ?? null,
  );
  const [query, setQuery] = useState(() => initialSnap?.query ?? '');
  const [category, setCategory] = useState<string>(() => initialSnap?.category ?? 'all');
  const [sortBy, setSortBy] = useState<RegistrySortBy>(() => initialSnap?.sortBy ?? 'default');
  const [page, setPage] = useState<RegistryPage | null>(() => initialSnap?.page ?? null);
  const [runtimes, setRuntimes] = useState<string[] | null>(
    () => initialSnap?.runtimes ?? initialSettings?.detected_runtimes ?? null,
  );
  const [refreshingRuntimes, setRefreshingRuntimes] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(() =>
    Boolean(initialSnap || initialSettings),
  );
  const [lastSyncTargets, setLastSyncTargets] = useState<string[]>(() => {
    if (initialSnap?.lastSyncTargets?.length) return initialSnap.lastSyncTargets;
    if (initialSettings?.last_sync_targets?.length) return initialSettings.last_sync_targets;
    return ['all'];
  });

  // Stage 2 状态
  const [selectedItem, setSelectedItem] = useState<RegistryServerItem | null>(null);
  const [selectedOptionId, setSelectedOptionId] = useState<string>('');
  const [hubName, setHubName] = useState('');
  const [paramValues, setParamValues] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState<string[]>(() => {
    if (initialSnap?.lastSyncTargets?.length) return initialSnap.lastSyncTargets;
    if (initialSettings?.last_sync_targets?.length) return initialSettings.last_sync_targets;
    return ['all'];
  });
  const [syncAfterInstall, setSyncAfterInstall] = useState(true);
  const [installing, setInstalling] = useState(false);

  // 行内 "$LOOM:KEY" 创建折叠面板状态（零弹窗）
  const [inlineVarFor, setInlineVarFor] = useState<string | null>(null);
  const [inlineVarKey, setInlineVarKey] = useState('');
  const [inlineVarVal, setInlineVarVal] = useState('');
  const [savingVar, setSavingVar] = useState(false);

  const searchReqSeq = useRef(0);
  const prevQueryRef = useRef(query);

  const resolvedRuntimes: string[] | null =
    runtimes ??
    (Array.isArray(initialSettings?.detected_runtimes)
      ? initialSettings.detected_runtimes
      : null);
  const availableRuntimes = useMemo(() => resolvedRuntimes ?? [], [resolvedRuntimes]);

  // 同步当前商店状态到父级会话快照，支持同会话往返秒开恢复
  useEffect(() => {
    onSnapshotChange?.({
      source,
      customUrlInput,
      activeCustomUrl,
      query,
      category,
      sortBy,
      page,
      runtimes: resolvedRuntimes,
      lastSyncTargets,
    });
  }, [
    onSnapshotChange,
    source,
    customUrlInput,
    activeCustomUrl,
    query,
    category,
    sortBy,
    page,
    resolvedRuntimes,
    lastSyncTargets,
  ]);

  const hubNameSet = useMemo(
    () => new Set(hubServers.map((s) => s.name)),
    [hubServers],
  );

  const targetAgentList = useMemo(
    () => (agents.length > 0 ? agents : FALLBACK_AGENTS),
    [agents],
  );

  const runSearch = useCallback(
    async (
      targetSource: RegistrySource,
      targetQuery: string,
      cursor: string | null,
      append: boolean,
      explicitCustomUrl?: string | null,
    ) => {
      const seq = ++searchReqSeq.current;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setLoadError(null);
      }
      try {
        const trimmedQ = targetQuery.trim() || null;
        const customToUse =
          targetSource === 'custom'
            ? (explicitCustomUrl ?? activeCustomUrl ?? (customUrlInput.trim() || null))
            : null;
        const pageLimit = targetSource === 'github' ? 12 : 24;
        const res = await mcpRegistrySearch(targetSource, trimmedQ, cursor, pageLimit, customToUse);
        if (seq !== searchReqSeq.current) return;
        setPage((prev) => {
          if (append && prev) {
            const seen = new Set(prev.items.map((i) => i.id));
            const merged = [...prev.items, ...res.items.filter((i) => !seen.has(i.id))];
            return { ...res, items: merged };
          }
          return res;
        });
        setRuntimes((prev) => {
          const next = res.available_runtimes ?? [];
          if (
            prev !== null &&
            prev.length === next.length &&
            prev.every((v, idx) => v === next[idx])
          ) {
            return prev;
          }
          return next;
        });
      } catch (e) {
        if (seq !== searchReqSeq.current) return;
        setLoadError(String(e));
      } finally {
        if (seq === searchReqSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [activeCustomUrl, customUrlInput],
  );

  // 初始化读取商店偏好配置并拉取首页目录（若快照已有缓存则跳过重复加载）
  useEffect(() => {
    if (initialSnap?.page) {
      return;
    }
    let cancelled = false;
    (async () => {
      let loadedSettings: RegistrySettings | null = initialSettings ?? null;
      if (!loadedSettings) {
        try {
          loadedSettings = await mcpRegistryGetSettings();
        } catch {
          // 首次启动使用默认 curated 源即可
        }
      }
      if (cancelled) return;
      const resolved: RegistrySettings = loadedSettings ?? {
        default_source: 'curated',
        custom_url: null,
        last_sync_targets: ['all'],
      };
      const src = resolved.default_source || 'curated';
      setSource(src);
      setCustomUrlInput(resolved.custom_url ?? '');
      setActiveCustomUrl(resolved.custom_url ?? null);
      const savedTargets =
        resolved.last_sync_targets.length > 0 ? resolved.last_sync_targets : ['all'];
      setLastSyncTargets(savedTargets);
      setTargets(savedTargets);
      if (Array.isArray(resolved.detected_runtimes)) {
        setRuntimes(resolved.detected_runtimes);
      }
      onSettingsChanged?.(resolved);
      setSettingsLoaded(true);

      // 若默认是 custom 但尚未配置 URL，先不发空请求报错，待用户输入 URL
      if (src !== 'custom' || resolved.custom_url) {
        await runSearch(src, initialSnap?.query ?? '', null, false, resolved.custom_url);
      }
    })();
    return () => {
      cancelled = true;
    };
    // 仅挂载时执行一次初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 搜索输入防抖触发（跳过初始挂载且 query 未发生变化时的重复触发）
  useEffect(() => {
    if (!settingsLoaded) return;
    if (prevQueryRef.current === query) return;
    prevQueryRef.current = query;
    if (source === 'custom' && !activeCustomUrl) return;
    const delay = source === 'curated' ? 120 : 320;
    const timer = setTimeout(() => {
      void runSearch(source, query, null, false, activeCustomUrl);
    }, delay);
    return () => clearTimeout(timer);
    // runSearch 自身会在 source / activeCustomUrl 切换时显式触发，避免重复发请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, settingsLoaded]);

  // 键盘 Escape 逐级回退（仅激活态生效）
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('.modal-overlay')) return;
      if (inlineVarFor) {
        e.preventDefault();
        setInlineVarFor(null);
        return;
      }
      if (stage === 'install') {
        e.preventDefault();
        setStageDir('pop');
        setStage('browse');
        return;
      }
      e.preventDefault();
      onBack();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, inlineVarFor, stage, onBack]);

  const handleRefreshRuntimes = async () => {
    if (refreshingRuntimes) return;
    setRefreshingRuntimes(true);
    try {
      const fresh = await mcpRegistryRefreshRuntimes();
      setRuntimes(fresh);
      setPage((prev) => (prev ? { ...prev, available_runtimes: fresh } : prev));
      if (initialSettings) {
        onSettingsChanged?.({ ...initialSettings, detected_runtimes: fresh });
      }
    } catch (e) {
      toast.error(String(e));
    } finally {
      setRefreshingRuntimes(false);
    }
  };

  const handleSelectSource = async (nextSource: RegistrySource) => {
    setSource(nextSource);
    setCategory('all');
    setLoadError(null);
    if (nextSource !== 'custom') {
      mcpRegistrySaveSettings({
        default_source: nextSource,
        custom_url: activeCustomUrl,
        last_sync_targets: lastSyncTargets,
      })
        .then((saved) => onSettingsChanged?.(saved))
        .catch(() => {});
      await runSearch(nextSource, query, null, false, null);
    } else if (activeCustomUrl) {
      mcpRegistrySaveSettings({
        default_source: 'custom',
        custom_url: activeCustomUrl,
        last_sync_targets: lastSyncTargets,
      })
        .then((saved) => onSettingsChanged?.(saved))
        .catch(() => {});
      await runSearch('custom', query, null, false, activeCustomUrl);
    } else {
      setPage(null);
    }
  };

  const handleApplyCustomUrl = async () => {
    const trimmed = customUrlInput.trim();
    try {
      const saved = await mcpRegistrySaveSettings({
        default_source: 'custom',
        custom_url: trimmed || null,
        last_sync_targets: lastSyncTargets,
      });
      onSettingsChanged?.(saved);
      setCustomUrlInput(saved.custom_url ?? '');
      setActiveCustomUrl(saved.custom_url);
      await runSearch('custom', query, null, false, saved.custom_url);
    } catch (e) {
      toast.error(String(e));
    }
  };

  const handleSearchInGithub = async () => {
    setSource('github');
    setCategory('all');
    mcpRegistrySaveSettings({
      default_source: 'github',
      custom_url: activeCustomUrl,
      last_sync_targets: lastSyncTargets,
    })
      .then((saved) => onSettingsChanged?.(saved))
      .catch(() => {});
    await runSearch('github', query, null, false, null);
  };

  const openInstallStage = (item: RegistryServerItem) => {
    const opt = pickInitialOption(item, availableRuntimes);
    setSelectedItem(item);
    setSelectedOptionId(opt?.id ?? '');
    setHubName(item.suggested_name);
    setParamValues(buildInitialParamValues(opt));
    setTargets(lastSyncTargets.length > 0 ? lastSyncTargets : ['all']);
    setInlineVarFor(null);
    setInlineVarKey('');
    setInlineVarVal('');
    setStageDir('push');
    setStage('install');
  };

  const activeOption: RegistryInstallOption | null = useMemo(() => {
    if (!selectedItem) return null;
    return (
      selectedItem.install_options.find((o) => o.id === selectedOptionId) ??
      selectedItem.install_options[0] ??
      null
    );
  }, [selectedItem, selectedOptionId]);

  const handleSwitchInstallOption = (opt: RegistryInstallOption) => {
    setSelectedOptionId(opt.id);
    setParamValues(buildInitialParamValues(opt));
    setInlineVarFor(null);
  };

  const visibleItems = useMemo(() => {
    const raw = page?.items ?? [];
    const filtered =
      category === 'all' ? raw : raw.filter((item) => item.category === category);
    if (sortBy === 'default') return filtered;
    const sorted = [...filtered];
    if (sortBy === 'stars') {
      sorted.sort((a, b) => (b.stars ?? -1) - (a.stars ?? -1) || a.title.localeCompare(b.title));
    } else if (sortBy === 'recent') {
      sorted.sort(
        (a, b) => toEpochMs(b.updated_at) - toEpochMs(a.updated_at) || a.title.localeCompare(b.title),
      );
    } else if (sortBy === 'name') {
      sorted.sort((a, b) => a.title.localeCompare(b.title));
    }
    return sorted;
  }, [page?.items, category, sortBy]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: page?.items.length ?? 0 };
    for (const item of page?.items ?? []) {
      counts[item.category] = (counts[item.category] ?? 0) + 1;
    }
    return counts;
  }, [page?.items]);

  const previewResult = useMemo(() => {
    if (!activeOption) return null;
    return buildHubServerFromOption(activeOption, paramValues, targets);
  }, [activeOption, paramValues, targets]);

  const toggleTarget = (agent: string) => {
    setTargets((prev) => {
      if (agent === 'all') return ['all'];
      const cleaned = prev.filter((tItem) => tItem !== 'all');
      const next = cleaned.includes(agent)
        ? cleaned.filter((tItem) => tItem !== agent)
        : [...cleaned, agent];
      return next.length === 0 ? ['all'] : next;
    });
  };

  const handleBrowseDirectory = async (inputName: string) => {
    try {
      const selected = await selectDirectory();
      if (selected) {
        setParamValues((prev) => ({ ...prev, [inputName]: selected }));
      }
    } catch (e) {
      toast.error(String(e));
    }
  };

  const openInlineVarForm = (inp: RegistryInputVar) => {
    if (inlineVarFor === inp.name) {
      setInlineVarFor(null);
      return;
    }
    setInlineVarFor(inp.name);
    setInlineVarKey(inp.suggested_loom_key || inp.name);
    setInlineVarVal('');
  };

  const handleSaveInlineGlobalVar = async (inp: RegistryInputVar) => {
    const key = inlineVarKey.trim();
    if (!VALID_ENV_KEY_RE.test(key)) {
      toast.error(t('console.store.varKeyRequired'));
      return;
    }
    if (!inlineVarVal.trim()) {
      toast.error(t('console.store.varValueRequired'));
      return;
    }
    setSavingVar(true);
    try {
      const existing = globalVars.find((g) => g.key === key);
      if (existing) {
        await updateGlobalEnvVar(
          existing.id,
          key,
          inlineVarVal,
          existing.description || `MCP: ${selectedItem?.title ?? hubName}`,
        );
      } else {
        await createGlobalEnvVar(
          key,
          inlineVarVal,
          `MCP: ${selectedItem?.title ?? hubName}`,
        );
      }
      await onRefreshGlobalVars();
      setParamValues((prev) => ({
        ...prev,
        [inp.name]: formatVarRef(inp, key),
      }));
      setInlineVarFor(null);
      setInlineVarVal('');
    } catch (e) {
      toast.error(String(e));
    } finally {
      setSavingVar(false);
    }
  };

  const handleInstallSubmit = async () => {
    if (!activeOption || !previewResult || installing) return;
    const trimmedName = hubName.trim();
    if (!trimmedName || /[/\\]/.test(trimmedName)) {
      toast.error(t('console.store.nameRequired'));
      return;
    }
    if (previewResult.missingRequired.length > 0) {
      const first = previewResult.missingRequired[0];
      toast.error(t('console.store.fieldRequired', { field: first.label || first.name }));
      return;
    }

    setInstalling(true);
    try {
      await hubUpsert(trimmedName, previewResult.server);
      mcpRegistrySaveSettings({
        default_source: source,
        custom_url: activeCustomUrl,
        last_sync_targets: targets,
      })
        .then((saved) => onSettingsChanged?.(saved))
        .catch(() => {});
      setLastSyncTargets(targets);

      if (syncAfterInstall) {
        const report = await hubSync(null, false, trimmedName);
        const msg = t('console.store.installedSyncMsg', {
          name: trimmedName,
          written: String(report.written),
          skipped: String(report.skipped),
        });
        if (report.failed > 0) toast.error(msg);
        else toast.success(msg);
      } else {
        toast.success(t('console.store.installedMsg', { name: trimmedName }));
      }
      await onInstalled();
      onBack();
    } catch (e) {
      toast.error(String(e));
    } finally {
      setInstalling(false);
    }
  };

  if (stage === 'install' && selectedItem && activeOption) {
    const stageClass =
      stageDir === 'push' ? 'is-push' : stageDir === 'pop' ? 'is-pop' : '';
    const trimmedName = hubName.trim();
    const willOverwrite = Boolean(trimmedName && hubNameSet.has(trimmedName));
    const runtimeOk =
      resolvedRuntimes === null ||
      !activeOption.runtime ||
      availableRuntimes.includes(activeOption.runtime);
    const previewCommandText = previewResult
      ? previewResult.server.transport === 'stdio'
        ? formatCommandLine(
            [previewResult.server.command ?? '', ...previewResult.server.args].filter(
              Boolean,
            ),
          )
        : previewResult.server.url ?? ''
      : '';

    return (
      <div className={`ext-pane-stage ${stageClass}`} key="store-install">
        <div data-tauri-drag-region className="ext-topbar ext-store-topbar">
          <button
            type="button"
            className="ext-store-back-btn"
            onClick={() => {
              setStageDir('pop');
              setStage('browse');
            }}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
              <path
                d="M7.5 2L3.5 6L7.5 10"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              />
            </svg>
            <span>{t('console.store.backCatalog')}</span>
          </button>
          <span className="ext-store-header-title" title={selectedItem.title}>
            {selectedItem.title}
          </span>
          {selectedItem.stars !== null && selectedItem.stars > 0 && (
            <span
              className="ext-badge ext-store-star-badge"
              title={t('console.store.starsTooltip', {
                count: selectedItem.stars.toLocaleString(),
              })}
            >
              <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M8 1.6l1.95 3.95 4.36.63-3.15 3.07.74 4.34L8 11.54l-3.9 2.05.74-4.34L1.69 6.18l4.36-.63L8 1.6z"
                  fill="currentColor"
                />
              </svg>
              <span>{formatStarCount(selectedItem.stars)}</span>
            </span>
          )}
          <div data-tauri-drag-region className="ext-topbar-spacer" />
          {selectedItem.repository_url && (
            <a
              className="ext-act-btn ext-store-ext-link"
              href={selectedItem.repository_url}
              target="_blank"
              rel="noreferrer"
            >
              {t('console.store.repoLink')}
            </a>
          )}
          {selectedItem.website_url && (
            <a
              className="ext-act-btn ext-store-ext-link"
              href={selectedItem.website_url}
              target="_blank"
              rel="noreferrer"
            >
              {t('console.store.homeLink')}
            </a>
          )}
        </div>

        <div className="ext-pane-scroll">
          <div className="ext-store-install-card">
            <div className="ext-desc-text">
              {language === 'zh' && selectedItem.description_zh
                ? selectedItem.description_zh
                : selectedItem.description}
            </div>

            {selectedItem.install_options.length > 1 && (
              <div className="form-group">
                <label className="form-label">{t('console.store.installMethod')}</label>
                <div className="ext-chip-wrap">
                  {selectedItem.install_options.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`ext-target-chip ${activeOption.id === opt.id ? 'active' : ''}`}
                      onClick={() => handleSwitchInstallOption(opt)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="ext-store-runtime-row">
              {activeOption.runtime ? (
                <span className={`ext-badge ${runtimeOk ? 'ok' : 'warn'}`}>
                  {runtimeOk
                    ? t('console.store.runtimeReady', { runtime: activeOption.runtime })
                    : t('console.store.runtimeMissing', { runtime: activeOption.runtime })}
                </span>
              ) : (
                <span className="ext-badge sky">{t('console.store.remoteReady')}</span>
              )}
              <span className={`ext-badge ${activeOption.kind === 'stdio' ? 'purple' : 'sky'}`}>
                {activeOption.kind}
              </span>
            </div>

            <div className="form-group">
              <label className="form-label" htmlFor="store-hub-name-input">
                {t('console.store.hubName')}
              </label>
              <input
                id="store-hub-name-input"
                className="input ext-mono-input"
                value={hubName}
                onChange={(e) => setHubName(e.target.value)}
                placeholder={selectedItem.suggested_name}
              />
            </div>

            {willOverwrite && (
              <div className="ext-modal-warn">
                {t('console.store.overwriteWarn', { name: trimmedName })}
              </div>
            )}
          </div>

          <div className="ext-store-install-card">
            <div className="ext-store-section-title">{t('console.store.paramsTitle')}</div>
            {activeOption.inputs.length === 0 ? (
              <div className="ext-modal-hint">{t('console.store.noParams')}</div>
            ) : (
              <div className="ext-store-params-list">
                {activeOption.inputs.map((inp) => {
                  const val = paramValues[inp.name] ?? '';
                  const isEnvOrHeader = inp.kind === 'env' || inp.kind === 'header';
                  const showDirBtn =
                    (inp.kind === 'arg' || inp.kind === 'url_var') &&
                    PATH_HINT_RE.test(inp.name);
                  const isVarOpen = inlineVarFor === inp.name;
                  const matchingVars = isEnvOrHeader ? globalVars : [];
                  const isMasked = inp.secret && !val.includes('$LOOM:');

                  return (
                    <div key={`${inp.kind}:${inp.name}`} className="ext-store-param-row">
                      <div className="ext-store-param-head">
                        <span className="ext-store-param-label">
                          {inp.label || inp.name}
                        </span>
                        {inp.required && (
                          <span className="ext-badge warn">{t('console.store.required')}</span>
                        )}
                        <span className="ext-badge">{inp.kind}</span>
                      </div>
                      {inp.description && (
                        <div className="ext-modal-hint">{inp.description}</div>
                      )}

                      <div className="ext-store-input-row">
                        <input
                          type={isMasked ? 'password' : 'text'}
                          className="input ext-mono-input"
                          value={val}
                          onChange={(e) =>
                            setParamValues((prev) => ({
                              ...prev,
                              [inp.name]: e.target.value,
                            }))
                          }
                          placeholder={
                            inp.placeholder ??
                            (isEnvOrHeader && inp.suggested_loom_key
                              ? `$LOOM:${inp.suggested_loom_key}`
                              : inp.default_value ?? '')
                          }
                        />
                        {showDirBtn && (
                          <button
                            type="button"
                            className="ext-btn-tool"
                            onClick={() => void handleBrowseDirectory(inp.name)}
                          >
                            {t('console.store.browseDir')}
                          </button>
                        )}
                      </div>

                      {isEnvOrHeader && (
                        <div className="ext-store-var-helpers">
                          {matchingVars.length > 0 && (
                            <div className="ext-store-var-chips">
                              <span className="ext-modal-hint">
                                {t('console.store.linkGlobalVar')}:
                              </span>
                              {matchingVars.slice(0, 6).map((gv) => (
                                <button
                                  key={gv.id}
                                  type="button"
                                  className="ext-act-btn"
                                  onClick={() =>
                                    setParamValues((prev) => ({
                                      ...prev,
                                      [inp.name]: formatVarRef(inp, gv.key),
                                    }))
                                  }
                                >
                                  $LOOM:{gv.key}
                                </button>
                              ))}
                            </div>
                          )}
                          <button
                            type="button"
                            className="ext-act-btn"
                            onClick={() => openInlineVarForm(inp)}
                          >
                            {t('console.store.createGlobalVar')}
                          </button>
                        </div>
                      )}

                      {isVarOpen && (
                        <div className="ext-store-inline-var-box">
                          <div className="ext-store-inline-var-fields">
                            <input
                              type="text"
                              className="input ext-mono-input"
                              aria-label={t('console.store.newKeyLabel')}
                              value={inlineVarKey}
                              onChange={(e) => setInlineVarKey(e.target.value)}
                              placeholder={t('console.store.newKeyLabel')}
                            />
                            <input
                              type="password"
                              className="input ext-mono-input"
                              aria-label={t('console.store.newValLabel')}
                              value={inlineVarVal}
                              onChange={(e) => setInlineVarVal(e.target.value)}
                              placeholder={t('console.store.newValLabel')}
                            />
                          </div>
                          <div className="ext-store-inline-var-actions">
                            <button
                              type="button"
                              className="ext-act-btn"
                              onClick={() => setInlineVarFor(null)}
                            >
                              {t('console.store.cancelVar')}
                            </button>
                            <button
                              type="button"
                              className="ext-btn-primary"
                              disabled={savingVar}
                              onClick={() => void handleSaveInlineGlobalVar(inp)}
                            >
                              {t('console.store.saveVar')}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {previewResult && (
            <div className="ext-store-install-card">
              <div className="ext-store-section-title">{t('console.store.previewTitle')}</div>
              <div className="ext-code-well">{previewCommandText || '—'}</div>
              {Object.keys(previewResult.server.env).length > 0 && (
                <div className="ext-chip-wrap">
                  {Object.entries(previewResult.server.env).map(([k, v]) => (
                    <span key={k} className="ext-badge">
                      env: {k}={v.startsWith('$LOOM:') ? v : '***'}
                    </span>
                  ))}
                </div>
              )}
              {Object.keys(previewResult.server.headers).length > 0 && (
                <div className="ext-chip-wrap">
                  {Object.entries(previewResult.server.headers).map(([k, v]) => (
                    <span key={k} className="ext-badge">
                      header: {k}={v.includes('$LOOM:') ? v : '***'}
                    </span>
                  ))}
                </div>
              )}

              <div className="form-group">
                <label className="form-label">{t('console.hub.targets')}</label>
                <div className="ext-chip-wrap">
                  {['all', ...targetAgentList.filter((a) => a !== 'all')].map((agent) => (
                    <button
                      key={agent}
                      type="button"
                      className={`ext-target-chip ${targets.includes(agent) ? 'active' : ''}`}
                      onClick={() => toggleTarget(agent)}
                    >
                      {agent === 'all' ? t('console.hub.targets.all') : agent}
                    </button>
                  ))}
                </div>
              </div>

              <label className="ext-toggle-row">
                <span>{t('console.store.syncAfterInstall')}</span>
                <input
                  type="checkbox"
                  checked={syncAfterInstall}
                  onChange={(e) => setSyncAfterInstall(e.target.checked)}
                />
              </label>

              <div className="ext-store-footer-actions">
                <button
                  type="button"
                  className="ext-btn-tool"
                  onClick={() => {
                    setStageDir('pop');
                    setStage('browse');
                  }}
                >
                  {t('console.store.backCatalog')}
                </button>
                <button
                  type="button"
                  className="ext-btn-primary"
                  disabled={installing}
                  onClick={() => void handleInstallSubmit()}
                >
                  {installing
                    ? t('console.store.installing')
                    : syncAfterInstall
                      ? t('console.store.installSubmit')
                      : t('console.store.installOnlySubmit')}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // Stage 1: 商店目录页
  const stageClass =
    stageDir === 'push' ? 'is-push' : stageDir === 'pop' ? 'is-pop' : '';

  return (
    <div className={`ext-pane-stage ${stageClass}`} key="store-browse">
      <div data-tauri-drag-region className="ext-topbar ext-store-topbar">
        <button type="button" className="ext-store-back-btn" onClick={onBack}>
          <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
            <path
              d="M7.5 2L3.5 6L7.5 10"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
          </svg>
          <span>{t('console.store.backConsole')}</span>
        </button>
        <span className="ext-store-header-title">{t('console.store.title')}</span>
        <div data-tauri-drag-region className="ext-topbar-spacer" />
        {resolvedRuntimes !== null && (
          <div className="ext-store-runtimes" title={t('console.store.runtimesBar')}>
            {resolvedRuntimes.length > 0 ? (
              resolvedRuntimes.slice(0, 4).map((rt) => (
                <span key={rt} className="ext-badge ok">
                  {rt}
                </span>
              ))
            ) : (
              <span className="ext-badge">{t('console.store.runtimesNone')}</span>
            )}
            <button
              type="button"
              className={`ext-store-rt-refresh ${refreshingRuntimes ? 'is-spinning' : ''}`}
              disabled={refreshingRuntimes}
              onClick={() => void handleRefreshRuntimes()}
              aria-label={t('console.store.refreshRuntimes')}
              title={t('console.store.refreshRuntimes')}
            >
              <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d="M13.5 8a5.5 5.5 0 1 1-1.45-3.72M13.5 2.5v2.75h-2.75"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                />
              </svg>
            </button>
          </div>
        )}
      </div>

      {/* 数据源切换与搜索条 */}
      <div className="ext-store-controls">
        <div className="ext-scope-rail">
          {SOURCES.map((src) => (
            <button
              key={src}
              type="button"
              className={`ext-scope-chip ${source === src ? 'active' : ''}`}
              onClick={() => void handleSelectSource(src)}
            >
              {t(`console.store.source.${src}`)}
            </button>
          ))}
        </div>

        {source === 'custom' && (
          <div className="ext-store-custom-bar">
            <input
              type="text"
              className="input ext-mono-input"
              value={customUrlInput}
              onChange={(e) => setCustomUrlInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleApplyCustomUrl();
              }}
              placeholder={t('console.store.customUrlPlaceholder')}
            />
            <button
              type="button"
              className="ext-btn-tool"
              onClick={() => void handleApplyCustomUrl()}
            >
              {t('console.store.customUrlApply')}
            </button>
          </div>
        )}
        {source === 'custom' && (
          <div className="ext-modal-hint">{t('console.store.customUrlHint')}</div>
        )}

        <div className="ext-store-search-row">
          <input
            type="text"
            className="input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                void runSearch(source, query, null, false, activeCustomUrl);
              }
            }}
            placeholder={t('console.store.searchPlaceholder')}
          />
          {query && (
            <button
              type="button"
              className="ext-btn-tool"
              onClick={() => setQuery('')}
            >
              {t('db.btn.clear')}
            </button>
          )}
          <select
            className="input ext-store-sort-select"
            aria-label={t('console.store.sortLabel')}
            title={t('console.store.sortLabel')}
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as RegistrySortBy)}
          >
            {SORT_OPTIONS.map((opt) => (
              <option key={opt} value={opt}>
                {t(`console.store.sort.${opt}`)}
              </option>
            ))}
          </select>
        </div>

        <div className="ext-store-cat-rail">
          {CATEGORIES.filter((cat) => cat === 'all' || (categoryCounts[cat] ?? 0) > 0).map(
            (cat) => (
              <button
                key={cat}
                type="button"
                className={`ext-store-cat-chip ${category === cat ? 'active' : ''}`}
                onClick={() => setCategory(cat)}
              >
                {t(`console.store.cat.${cat}`)}
                {(categoryCounts[cat] ?? 0) > 0 && (
                  <span className="ext-scope-count">{categoryCounts[cat]}</span>
                )}
              </button>
            ),
          )}
        </div>
      </div>

      <div className="ext-pane-scroll">
        {loading ? (
          <div className="ext-empty-card">{t('console.store.loading')}</div>
        ) : loadError ? (
          <div className="ext-store-error-card">
            <div className="ext-desc-text">{loadError}</div>
            <button
              type="button"
              className="ext-btn-tool"
              onClick={() => void runSearch(source, query, null, false, activeCustomUrl)}
            >
              {t('console.store.retry')}
            </button>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="ext-store-empty-wrap">
            <div className="ext-empty-card">{t('console.store.empty')}</div>
            {source === 'curated' && query.trim() && (
              <button
                type="button"
                className="ext-btn-tool"
                onClick={() => void handleSearchInGithub()}
              >
                {t('console.store.tryGithub', { query: query.trim() })}
              </button>
            )}
          </div>
        ) : (
          <div className="ext-card-list">
            {visibleItems.map((item) => {
              const inHub = hubNameSet.has(item.suggested_name);
              const descText =
                language === 'zh' && item.description_zh
                  ? item.description_zh
                  : item.description;
              return (
                <div key={item.id} className="ext-item-card">
                  <div className="ext-card-head">
                    <div className="ext-card-title-block">
                      <div className="ext-card-title-row">
                        <span className="ext-card-name">{item.title}</span>
                        {item.version && (
                          <span className="ext-badge">v{item.version}</span>
                        )}
                        {item.official_verified && (
                          <span className="ext-badge purple">
                            {t('console.store.verified')}
                          </span>
                        )}
                        <span className="ext-badge">
                          {t(`console.store.cat.${item.category}`)}
                        </span>
                        {item.stars !== null && item.stars > 0 ? (
                          <span
                            className="ext-badge ext-store-star-badge"
                            title={t('console.store.starsTooltip', {
                              count: item.stars.toLocaleString(),
                            })}
                          >
                            <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
                              <path
                                d="M8 1.6l1.95 3.95 4.36.63-3.15 3.07.74 4.34L8 11.54l-3.9 2.05.74-4.34L1.69 6.18l4.36-.63L8 1.6z"
                                fill="currentColor"
                              />
                            </svg>
                            <span>{formatStarCount(item.stars)}</span>
                          </span>
                        ) : (
                          item.updated_at && (
                            <span
                              className="ext-badge"
                              title={t('console.store.updatedTooltip', {
                                date: item.updated_at.slice(0, 10),
                              })}
                            >
                              {item.updated_at.slice(0, 10)}
                            </span>
                          )
                        )}
                        {inHub && (
                          <span className="ext-badge ok">{t('console.store.inHub')}</span>
                        )}
                      </div>
                    </div>
                    <div className="ext-card-actions">
                      <button
                        type="button"
                        className="ext-btn-primary ext-store-install-btn"
                        onClick={() => openInstallStage(item)}
                      >
                        {inHub
                          ? t('console.store.reconfigure')
                          : t('console.store.configure')}
                      </button>
                    </div>
                  </div>

                  {descText && <div className="ext-desc-text">{descText}</div>}

                  <div className="ext-chip-wrap">
                    {item.install_options.map((opt) => {
                      const ready =
                        resolvedRuntimes === null ||
                        !opt.runtime ||
                        availableRuntimes.includes(opt.runtime);
                      return (
                        <span
                          key={opt.id}
                          className={`ext-state-pill ${ready ? 'ok' : 'warn'}`}
                        >
                          <span className="ext-state-dot" />
                          <span>{opt.label}</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {source === 'curated' && query.trim() && (
              <div className="ext-store-load-more">
                <button
                  type="button"
                  className="ext-btn-tool"
                  onClick={() => void handleSearchInGithub()}
                >
                  {t('console.store.tryGithub', { query: query.trim() })}
                </button>
              </div>
            )}

            {page?.next_cursor && (
              <div className="ext-store-load-more">
                <button
                  type="button"
                  className="ext-btn-tool"
                  disabled={loadingMore}
                  onClick={() =>
                    void runSearch(
                      source,
                      query,
                      page.next_cursor,
                      true,
                      activeCustomUrl,
                    )
                  }
                >
                  {loadingMore
                    ? t('console.store.loadingMore')
                    : t('console.store.loadMore')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
