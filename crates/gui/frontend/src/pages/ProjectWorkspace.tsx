import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import WindowControlButtons from '../components/WindowControlButtons';
import { useTabs } from '../hooks/useTabs';
import { useTabDragReorder } from '../hooks/useTabDragReorder';
import { useWorkspaceData } from '../hooks/useWorkspaceData';
import { TerminalPanel } from '../components/TerminalPanel';
import { SplitButtons } from '../components/LayoutSelector';
import { FileExplorerPanel } from '../components/FileExplorerPanel';
import { GitStatusBar } from '../components/GitStatusBar';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';
import { TemplateModal } from './TemplatesPage';
import { AgentManagementPage } from './AgentManagementPage';
import { AgentIcon } from '../components/AgentIcon';
import { ProjectContextPanel } from '../components/ProjectContextPanel';
import { UiPluginHost } from '../components/UiPluginHost';
import { UiPluginIcon } from '../components/UiPluginIcon';

const TEMPLATE_PRESET_COLORS = [
  '#3b82f6', // 蓝
  '#8b5cf6', // 紫
  '#ec4899', // 粉
  '#ef4444', // 红
  '#f97316', // 橙
  '#eab308', // 黄
  '#22c55e', // 绿
  '#14b8a6', // 青
  '#06b6d4', // 湖蓝
  '#6366f1', // 靛蓝
  '#d946ef', // 桃红
  '#84cc16', // 草绿
];
import { EditorPlaceholder } from '../components/EditorPlaceholder';
import { clearProjectTerminals, deleteProjectAgentHistory, getProjectAgentHistory, getProjectLayout, getProjectSplitWeights, getProjectTerminalSlots, getProjectTerminals, getRestoreTerminals, listUiPlugins, pollAgentState, saveProjectAgentHistory, saveProjectLayout, saveProjectSplitWeights, saveProjectTerminalSlots, saveProjectTerminals } from '../api';
import type { FileEntry } from '../api';
import { listen } from '@tauri-apps/api/event';
import { buildAgyResumeArgs, buildMcodeResumeArgs, buildOpencodeResumeArgs, buildTraecliResumeArgs, buildZcodeResumeArgs, detectAgentTypeFromText, isTraecliText, isUuidFormat, resolveTraecliCommand, type AgentType } from '../utils';
import { syncProjectShells, useProjectCompositeStates } from '../hooks/useProjectCompositeStates';
import type { CompositeState } from '../hooks/useProjectCompositeStates';
import type { Project, AgentStateInfo, PersistedTerminal, AgentHistoryEntry, UiPluginView } from '../types';
import type { BuiltinPaneKind, ConsoleTab, SplitWeights } from '../hooks/useTabs';
import { BUILTIN_PANE_IDS, isBuiltinPaneKind, isSplittableTab } from '../hooks/useTabs';
import {
  collectLeaves,
  createGroup,
  findGroupByTabId,
  parseSplitState,
  serializeSplitState,
} from '../splitTree';
const FileEditor = React.lazy(() => import('../components/FileEditor').then(m => ({ default: m.FileEditor })));

function ToolTabIcon({ type, style }: { type: ConsoleTab['type']; style?: React.CSSProperties }) {
  const common = { width: 12, height: 12, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, style: { flexShrink: 0, opacity: 0.85, ...style } };
  if (type === 'model-config') {
    return (
      <svg {...common}>
        <rect x="4" y="4" width="16" height="16" rx="3" />
        <circle cx="9" cy="10" r="1" />
        <circle cx="15" cy="10" r="1" />
        <path d="M9 15h6" />
      </svg>
    );
  }
  if (type === 'agents-skills') {
    return (
      <svg {...common}>
        <polygon points="12 2 2 7 12 12 22 7 12 2" />
        <polyline points="2 17 12 22 22 17" />
        <polyline points="2 12 12 17 22 12" />
      </svg>
    );
  }
  if (type === 'files') {
    return (
      <svg {...common}>
        <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      </svg>
    );
  }
  if (type === 'editor') {
    return (
      <svg {...common}>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
      </svg>
    );
  }
  return null;
}

interface Props {
  project: Project;
  isVisible: boolean;
  onUnregisterProject: (proj: Project) => void;
  isSubWindow?: boolean;
  compositeState?: CompositeState;
  theme?: 'day' | 'gray';
  fontSize?: string;
  fontFamily?: string;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  bottomPanelEmbedded?: boolean;
  bottomPanelHeight?: number;
  shellBorderEnabled?: boolean;
  shellBorderColor?: string;
  shellBorderWidth?: string;
}

export default function ProjectWorkspace({ project, isVisible, onUnregisterProject, isSubWindow, compositeState, theme, fontSize, fontFamily, isSidebarCollapsed, onToggleSidebar, bottomPanelEmbedded, bottomPanelHeight, shellBorderEnabled, shellBorderColor, shellBorderWidth }: Props) {
  const { t } = useI18n();
  const toast = useToast();

  const isSubWindowMode = isSubWindow ?? (
    typeof window !== 'undefined' &&
    (window.__LOOM_PROJECT_WINDOW__?.windowType === 'project' ||
      new URLSearchParams(window.location.search).get('windowType') === 'project')
  );

  const fallbackCompositeStates = useProjectCompositeStates([project]);
  const currentCompositeState = compositeState ?? fallbackCompositeStates[project.id];

	const tabsState = useTabs(project.root_path);
	const {
		tabs, setTabs, activeTabId, setActiveTabId, layoutMode, setLayoutMode,
		splitGroups, activeGroupId, setActiveGroupId, activeGroup,
		horizontalCount, verticalCount, canSplitHorizontal, canSplitVertical,
		splitPane, focusGroup, focusTab, restoreSplitState, updateGroupRatios, moveSplitGroup, moveLeafInGroup, popOutLeaf, closeSplitPane, handleCloseSplitPane,
		terminals, splittableTabs, showGrid, terminalSlots, handleAddRawTerminal, handleCloseTerminal,
		handleOpenFile, openFileInSplit, returnToFiles, updateTabDirty, addTab, placeTabInGroups, moveTab,
	} = tabsState;
	const tabScrollRef = useRef<HTMLDivElement>(null);
	const tabDrag = useTabDragReorder({
		containerRef: tabScrollRef,
		onMoveGroup: moveSplitGroup,
		onMoveLeafInGroup: moveLeafInGroup,
		onMoveOtherTab: moveTab,
	});
	const isAgentTerminal = useCallback((t: { isOpencode?: boolean; agentType?: AgentType; title?: string; command?: string; initialCommand?: string; args?: string[]; opencodeSessionId?: string }) => {
		if (t.isOpencode) return true;
		if (t.agentType === 'traecli') return true;
		if (t.opencodeSessionId) return true;
		const str = `${t.title || ''} ${t.command || ''} ${t.initialCommand || ''} ${(t.args || []).join(' ')}`.toLowerCase();
		return isTraecliText(str) || str.includes('opencode') || str.includes('mcode') || str.includes('minimax') || str.includes('agy') || str.includes('antigravity') || str.includes('zcode');
	}, []);

	const [agentStateMap, setAgentStateMap] = useState<Record<string, AgentStateInfo>>({});
	const agentStateMapRef = useRef(agentStateMap);
	useEffect(() => {
		agentStateMapRef.current = agentStateMap;
	}, [agentStateMap]);
	const cliToolsRef = useRef<Array<{ name?: string; path?: string }>>([]);

	const getTerminalAgentType = useCallback((t: ConsoleTab): AgentType | undefined => {
		if (t.agentType) return t.agentType;
		const stateInfo = agentStateMapRef.current[t.id];
		if (stateInfo?.agent_type) return stateInfo.agent_type;
		const sessionId = t.opencodeSessionId || stateInfo?.session_id;
		if (sessionId && sessionId.startsWith('mvs_')) return 'mcode';
		if (sessionId && (sessionId.startsWith('ses_') || sessionId.startsWith('session_'))) return 'opencode';
		// zcode 会话 ID 为 sess_<uuid> 前缀
		if (sessionId && sessionId.startsWith('sess_')) return 'zcode';

		const str = `${t.title || ''} ${t.command || ''} ${t.initialCommand || ''} ${(t.args || []).join(' ')}`;
		const detected = detectAgentTypeFromText(str);
		if (detected) return detected;
		// agy 会话 ID 为 36 位的标准 UUID 格式（traecli 同样使用 UUID，故须先按文本识别 traecli）
		if (sessionId && isUuidFormat(sessionId)) return 'agy';
		return undefined;
	}, []);

	const opencodeTerms = useMemo(() => terminals.filter(t => isAgentTerminal(t)), [terminals, isAgentTerminal]);
const [pendingRestoreTerminals, setPendingRestoreTerminals] = useState<PersistedTerminal[] | null>(null);
const [pendingRestoreLayout, setPendingRestoreLayout] = useState<string | null>(null);
const [pendingRestoreSlots, setPendingRestoreSlots] = useState<(string | null)[] | null>(null);
const [splitWeightsMap, setSplitWeightsMap] = useState<Record<string, SplitWeights>>({});
const tabsRef = useRef(tabs);
useEffect(() => {
  tabsRef.current = tabs;
}, [tabs]);
const handleSplitWeightsChange = useCallback((nextWeights: Record<string, SplitWeights>) => {
  setSplitWeightsMap(nextWeights);
  saveProjectSplitWeights(project.id, nextWeights).catch((e) => {
    console.error('Failed to save project split weights:', e);
  });
}, [project.id]);
const [restoreReady, setRestoreReady] = useState(false);

// ─── Agent 历史会话 ────────────────────────────────────────
const HISTORY_PAGE_SIZE = 20;
const [agentHistory, setAgentHistory] = useState<AgentHistoryEntry[]>([]);
const [historyTotal, setHistoryTotal] = useState(0);
const [historyHasMore, setHistoryHasMore] = useState(false);
const [loadingMoreHistory, setLoadingMoreHistory] = useState(false);
const loadedHistoryLimitRef = useRef<number>(HISTORY_PAGE_SIZE);
const lastSavedHistoryRef = useRef<Map<string, { title: string; sessionTitle?: string; savedAt: number }>>(new Map());

const refreshAgentHistory = useCallback(() => {
  const limit = Math.max(HISTORY_PAGE_SIZE, loadedHistoryLimitRef.current);
  return getProjectAgentHistory(project.id, 0, limit)
    .then((page) => {
      setAgentHistory(page.items);
      setHistoryTotal(page.total);
      setHistoryHasMore(page.has_more);
    })
    .catch(() => {});
}, [project.id]);

useEffect(() => {
  loadedHistoryLimitRef.current = HISTORY_PAGE_SIZE;
  lastSavedHistoryRef.current.clear();
  refreshAgentHistory();
}, [project.id, refreshAgentHistory]);

const handleLoadMoreHistory = useCallback(() => {
  if (loadingMoreHistory || !historyHasMore) return;
  setLoadingMoreHistory(true);
  getProjectAgentHistory(project.id, agentHistory.length, HISTORY_PAGE_SIZE)
    .then((page) => {
      setAgentHistory((prev) => {
        const seen = new Set(prev.map((item) => item.session_id));
        const merged = [...prev];
        for (const item of page.items) {
          if (!seen.has(item.session_id)) {
            seen.add(item.session_id);
            merged.push(item);
          }
        }
        loadedHistoryLimitRef.current = Math.max(HISTORY_PAGE_SIZE, merged.length);
        return merged;
      });
      setHistoryTotal(page.total);
      setHistoryHasMore(page.has_more);
    })
    .catch(() => {})
    .finally(() => setLoadingMoreHistory(false));
}, [project.id, agentHistory.length, historyHasMore, loadingMoreHistory]);

// 历史会话右键菜单
const [historyCtxMenu, setHistoryCtxMenu] = useState<{ x: number; y: number; sessionId: string } | null>(null);
const historyCtxMenuRef = useRef<HTMLDivElement | null>(null);
useEffect(() => {
  if (!historyCtxMenu) return;
  const handler = (e: MouseEvent) => {
    if (historyCtxMenuRef.current && !historyCtxMenuRef.current.contains(e.target as Node)) {
      setHistoryCtxMenu(null);
    }
  };
  document.addEventListener('mousedown', handler);
  return () => document.removeEventListener('mousedown', handler);
}, [historyCtxMenu]);

const performRestore = useCallback((
  list: PersistedTerminal[],
  layout: string | null = null,
  notify = true,
  savedSlots: (string | null)[] | null = null,
) => {
  if (!list || list.length === 0) return;
  if (tabsRef.current.some(isSplittableTab)) {
    setPendingRestoreTerminals(null);
    setPendingRestoreLayout(null);
    setPendingRestoreSlots(null);
    return;
  }
  const newTabs: ConsoleTab[] = [];
  const idMap = new Map<string, string>();
  const restoredPluginIds = new Set<string>();
  const restoredBuiltinKinds = new Set<BuiltinPaneKind>();
  for (const p of list) {
    if (p.tab_type === 'plugin' || p.plugin_id) {
      if (!p.plugin_id) continue;
      const isProjectScope = p.plugin_scope === 'project' && Boolean(p.plugin_project_id);
      const pluginTabId = isProjectScope
        ? `plugin:project:${p.plugin_project_id}:${p.plugin_id}`
        : `plugin:${p.plugin_id}`;
      idMap.set(p.id, pluginTabId);
      if (restoredPluginIds.has(pluginTabId)) continue;
      restoredPluginIds.add(pluginTabId);
      newTabs.push({
        id: pluginTabId,
        title: p.title && p.title.trim() ? p.title : p.plugin_id,
        type: 'plugin',
        pluginId: p.plugin_id,
        pluginScope: isProjectScope ? 'project' : 'global',
        pluginProjectId: isProjectScope ? (p.plugin_project_id ?? null) : null,
        cwd: p.cwd || project.root_path,
      });
      continue;
    }
    if (isBuiltinPaneKind(p.tab_type)) {
      const kind = p.tab_type;
      const builtinTabId = BUILTIN_PANE_IDS[kind];
      idMap.set(p.id, builtinTabId);
      if (restoredBuiltinKinds.has(kind)) continue;
      restoredBuiltinKinds.add(kind);
      const fallbackTitle = kind === 'model-config'
        ? t('proj.tab.modelConfig')
        : kind === 'agents-skills'
          ? t('proj.tab.skills')
          : t('proj.explorer.title');
      newTabs.push({
        id: builtinTabId,
        title: p.title && p.title.trim() ? p.title : fallbackTitle,
        type: kind,
        cwd: p.cwd || project.root_path,
      });
      continue;
    }
    const newId = crypto.randomUUID();
    idMap.set(p.id, newId);
    let args = p.args ? [...p.args] : undefined;
    let initialCommand = p.initial_command;
    const command = p.command;
    const sessionId = p.opencode_session_id;
    const restoreText = `${p.title || ''} ${command || ''} ${initialCommand || ''} ${(args || []).join(' ')}`;
    const isTraecli = isTraecliText(restoreText);
    const isAgent = Boolean(
      p.is_opencode ||
      isTraecli ||
      (sessionId != null && sessionId.length > 0) ||
      (p.title && (p.title.toLowerCase().includes('mcode') || p.title.toLowerCase().includes('opencode') || p.title.toLowerCase().includes('minimax') || p.title.toLowerCase().includes('agy') || p.title.toLowerCase().includes('antigravity') || p.title.toLowerCase().includes('zcode'))) ||
      (initialCommand && (initialCommand.toLowerCase().includes('mcode') || initialCommand.toLowerCase().includes('opencode') || initialCommand.toLowerCase().includes('minimax') || initialCommand.toLowerCase().includes('agy') || initialCommand.toLowerCase().includes('antigravity') || initialCommand.toLowerCase().includes('zcode')))
    );

    if (isAgent) {
      const isAgy = !isTraecli && ((sessionId && isUuidFormat(sessionId)) ||
        (p.title && (p.title.toLowerCase().includes('agy') || p.title.toLowerCase().includes('antigravity'))) ||
        (command && (command.toLowerCase().includes('agy') || command.toLowerCase().includes('antigravity'))) ||
        (initialCommand && (initialCommand.toLowerCase().includes('agy') || initialCommand.toLowerCase().includes('antigravity'))));

      const isZcode = !isTraecli && !isAgy && ((sessionId && sessionId.startsWith('sess_')) ||
        (p.title && p.title.toLowerCase().includes('zcode')) ||
        (command && command.toLowerCase().includes('zcode')) ||
        (initialCommand && initialCommand.toLowerCase().includes('zcode')));

      const isMcode = !isTraecli && !isAgy && !isZcode && ((sessionId && sessionId.startsWith('mvs_')) ||
        (p.title && (p.title.toLowerCase().includes('mcode') || p.title.toLowerCase().includes('minimax'))) ||
        (command && (command.toLowerCase().includes('mcode') || command.toLowerCase().includes('minimax'))) ||
        (initialCommand && (initialCommand.toLowerCase().includes('mcode') || initialCommand.toLowerCase().includes('minimax'))));

      if (isTraecli) {
        const traeCmd = resolveTraecliCommand(cliToolsRef.current, `${command || ''} ${initialCommand || ''}`);
        if (sessionId) {
          if (command && isTraecliText(command)) {
            args = buildTraecliResumeArgs(args, sessionId);
          } else {
            initialCommand = `${traeCmd} --resume=${sessionId}`;
          }
        } else if (!command && !initialCommand) {
          initialCommand = traeCmd;
        }
      } else if (isAgy) {
        if (sessionId) {
          if (command && (command.toLowerCase().includes('agy') || command.toLowerCase().includes('antigravity'))) {
            args = buildAgyResumeArgs(args, sessionId);
          } else {
            initialCommand = `agy --conversation ${sessionId}`;
          }
        } else if (!command && !initialCommand) {
          initialCommand = 'agy';
        }
      } else if (isZcode) {
        if (sessionId) {
          if (command && command.toLowerCase().includes('zcode')) {
            args = buildZcodeResumeArgs(args, sessionId);
          } else {
            initialCommand = `zcode --resume ${sessionId}`;
          }
        } else if (!command && !initialCommand) {
          initialCommand = 'zcode';
        }
      } else if (isMcode) {
        if (sessionId) {
          if (command && (command.toLowerCase().includes('mcode') || command.toLowerCase().includes('minimax'))) {
            args = buildMcodeResumeArgs(args, sessionId);
          } else {
            initialCommand = `mcode --session ${sessionId}`;
          }
        } else if (!command && !initialCommand) {
          initialCommand = 'mcode';
        }
      } else {
        if (sessionId) {
          if (command && command.toLowerCase().includes('opencode')) {
            args = buildOpencodeResumeArgs(args, sessionId);
          } else {
            initialCommand = `opencode -s ${sessionId}`;
          }
        } else if (!command && !initialCommand) {
          initialCommand = 'opencode';
        }
      }
    }

    newTabs.push({
      id: newId,
      // 持久化数据里可能存着空标题（历史上某次保存时标题为空，之后会被反复写回）。
      // 这里兜底生成一个非空标题，避免标签页空白并导致系统通知缺少会话标识。
      title: p.title && p.title.trim() ? p.title : t('term.tab.defaultTitle', { n: newTabs.length + 1 }),
      type: 'terminal',
      cwd: p.cwd,
      command,
      args,
      env: p.env,
      isOpencode: isAgent,
      agentType: isTraecli ? 'traecli' : undefined,
      opencodeSessionId: sessionId,
      initialCommand,
    });
  }
  const newTabIds = newTabs.map(t => t.id);
  const parsedSplit = parseSplitState(layout, idMap, savedSlots ?? undefined, newTabIds);

  setTabs(prev => {
    const hasExistingSplittable = prev.some(isSplittableTab);
    if (hasExistingSplittable) {
      return prev;
    }
    return [...prev, ...newTabs];
  });

  if (parsedSplit && parsedSplit.groups.length > 0) {
    restoreSplitState(parsedSplit.groups, parsedSplit.activeGroupId);
  } else {
    const fallbackGroups = newTabs.map(t => createGroup(t.id));
    restoreSplitState(fallbackGroups, fallbackGroups[0]?.id ?? null);
  }

  if (notify) {
    toast.success(t('proj.restore.toast.success', { count: newTabs.length }));
  }
  setPendingRestoreTerminals(null);
  setPendingRestoreLayout(null);
  setPendingRestoreSlots(null);
}, [setTabs, restoreSplitState, toast, t, project.root_path]);

const performRestoreRef = React.useRef(performRestore);
useEffect(() => {
  performRestoreRef.current = performRestore;
}, [performRestore]);

useEffect(() => {
  let isCancelled = false;

  Promise.all([
    getProjectTerminals(project.id),
    getProjectLayout(project.id).catch(() => null),
    getProjectTerminalSlots(project.id).catch(() => []),
    getProjectSplitWeights(project.id).catch(() => ({})),
    getRestoreTerminals().catch(() => true),
  ]).then(([saved, savedLayout, savedSlots, savedWeights, autoRestore]) => {
    if (isCancelled) return;
    if (savedWeights && typeof savedWeights === 'object') {
      setSplitWeightsMap(prev => ({ ...savedWeights, ...prev }));
    }
    if (!saved || saved.length === 0) {
      setRestoreReady(true);
      return;
    }
    const layout = typeof savedLayout === 'string' && savedLayout.trim() ? savedLayout : null;
    const slots = Array.isArray(savedSlots) && savedSlots.length > 0 ? savedSlots : null;
    if (autoRestore) {
      performRestoreRef.current(saved, layout, false, slots);
      setRestoreReady(true);
    } else {
      setPendingRestoreTerminals(saved);
      setPendingRestoreLayout(layout);
      setPendingRestoreSlots(slots);
      setRestoreReady(true);
    }
  }).catch((err) => {
    console.error('Failed to get saved project terminals:', err);
    if (!isCancelled) {
      setRestoreReady(true);
    }
  });

  return () => {
    isCancelled = true;
  };
}, [project.id]);

const handleRestoreSavedTerminals = useCallback(() => {
  if (pendingRestoreTerminals) {
    performRestore(pendingRestoreTerminals, pendingRestoreLayout, true, pendingRestoreSlots);
  }
}, [pendingRestoreTerminals, pendingRestoreLayout, pendingRestoreSlots, performRestore]);

const handleDismissRestore = useCallback(() => {
  clearProjectTerminals(project.id).catch((e) => console.error('Failed to clear terminals:', e));
  setPendingRestoreTerminals(null);
  setPendingRestoreLayout(null);
  setPendingRestoreSlots(null);
}, [project.id]);

const lastSavedJsonRef = useRef<string>('');

// Auto-save terminals to current.json when tabs, agent sessions or layout change
useEffect(() => {
  if (!restoreReady || pendingRestoreTerminals !== null) return;

  const timer = setTimeout(() => {
    const activeLeafTabIds = new Set<string>();
    for (const g of splitGroups) {
      for (const l of collectLeaves(g.root)) {
        if (l.tabId) activeLeafTabIds.add(l.tabId);
      }
    }
    const list: PersistedTerminal[] = splittableTabs.flatMap<PersistedTerminal>(t => {
      if (t.type === 'plugin') {
        if (!t.pluginId) return [];
        const isProjectScope = t.pluginScope === 'project' && Boolean(t.pluginProjectId);
        return [{
          id: t.id,
          title: t.title,
          cwd: t.cwd,
          is_opencode: false,
          tab_type: 'plugin' as const,
          plugin_id: t.pluginId,
          ...(isProjectScope
            ? { plugin_scope: 'project' as const, plugin_project_id: t.pluginProjectId }
            : {}),
        }];
      }

      if (isBuiltinPaneKind(t.type)) {
        if (!activeLeafTabIds.has(t.id)) return [];
        return [{
          id: t.id,
          title: t.title,
          cwd: t.cwd,
          is_opencode: false,
          tab_type: t.type,
        }];
      }

      const isAgent = isAgentTerminal(t);
      const agentSessionId = isAgent
        ? (agentStateMap[t.id]?.session_id || t.opencodeSessionId || undefined)
        : undefined;

      let initCmd = t.initialCommand;
      const detectedAgentType = agentStateMap[t.id]?.agent_type || t.agentType;
      if (isAgent && !t.command) {
        const isTraecli = detectedAgentType === 'traecli' || isTraecliText(`${t.title || ''} ${initCmd || ''} ${(t.args || []).join(' ')}`);
        const isAgy = !isTraecli && (detectedAgentType === 'agy' || (agentSessionId && isUuidFormat(agentSessionId)) ||
          (t.title && (t.title.toLowerCase().includes('agy') || t.title.toLowerCase().includes('antigravity'))) ||
          (initCmd && (initCmd.toLowerCase().includes('agy') || initCmd.toLowerCase().includes('antigravity'))));

        const isZcode = !isTraecli && !isAgy && (detectedAgentType === 'zcode' || (agentSessionId && agentSessionId.startsWith('sess_')) ||
          (t.title && t.title.toLowerCase().includes('zcode')) ||
          (initCmd && initCmd.toLowerCase().includes('zcode')));

        const isMcode = !isTraecli && !isAgy && !isZcode && (detectedAgentType === 'mcode' || (agentSessionId && agentSessionId.startsWith('mvs_')) ||
          (t.title && (t.title.toLowerCase().includes('mcode') || t.title.toLowerCase().includes('minimax'))) ||
          (initCmd && (initCmd.toLowerCase().includes('mcode') || initCmd.toLowerCase().includes('minimax'))));

        if (agentSessionId) {
          if (isTraecli) {
            initCmd = `${resolveTraecliCommand(cliToolsRef.current, initCmd)} --resume=${agentSessionId}`;
          } else if (isAgy) {
            initCmd = `agy --conversation ${agentSessionId}`;
          } else if (isZcode) {
            initCmd = `zcode --resume ${agentSessionId}`;
          } else if (isMcode) {
            initCmd = `mcode --session ${agentSessionId}`;
          } else {
            initCmd = `opencode -s ${agentSessionId}`;
          }
        } else if (!initCmd) {
          if (isTraecli) {
            initCmd = resolveTraecliCommand(cliToolsRef.current);
          } else if (isAgy) {
            initCmd = 'agy';
          } else if (isZcode) {
            initCmd = 'zcode';
          } else if (isMcode) {
            initCmd = 'mcode';
          } else if (t.title && t.title.toLowerCase().includes('opencode')) {
            initCmd = 'opencode';
          }
        }
      }

      return [{
        id: t.id,
        title: t.title,
        cwd: t.cwd,
        command: t.command,
        args: t.args,
        env: t.env,
        is_opencode: isAgent,
        opencode_session_id: agentSessionId,
        initial_command: initCmd,
      }];
    });

    const hasGroupsToSave = splitGroups.length > 0;
    const layoutToSave = hasGroupsToSave
      ? serializeSplitState(splitGroups, activeGroupId)
      : null;
    const slotsToSave: (string | null)[] = [];

    const currentSnapshot = JSON.stringify({ list, layoutToSave, slotsToSave });
    if (lastSavedJsonRef.current === currentSnapshot) {
      return;
    }
    lastSavedJsonRef.current = currentSnapshot;

    saveProjectTerminals(project.id, list).catch((e) => {
      console.error('Failed to save project terminals:', e);
    });
    saveProjectLayout(project.id, layoutToSave).catch((e) => {
      console.error('Failed to save project layout:', e);
    });
    saveProjectTerminalSlots(project.id, slotsToSave).catch((e) => {
      console.error('Failed to save project terminal slots:', e);
    });
  }, 1000);
  return () => clearTimeout(timer);
}, [restoreReady, splittableTabs, agentStateMap, project.id, pendingRestoreTerminals, splitGroups, activeGroupId, isAgentTerminal]);

const handleAddTerminal = useCallback((targetSlotIndex?: number, targetLeafId?: string) => {
  handleAddRawTerminal(false, undefined, targetSlotIndex, targetLeafId);
}, [handleAddRawTerminal]);

const handleOpenBuiltinPane = useCallback((kind: BuiltinPaneKind, targetLeafId?: string, targetSlotIndex?: number) => {
  const existingTab = tabs.find(t => t.type === kind);
  if (existingTab) {
    if (findGroupByTabId(splitGroups, existingTab.id)) {
      focusTab(existingTab.id);
    } else if (existingTab.type === 'files') {
      void returnToFiles(undefined, targetLeafId);
    } else {
      placeTabInGroups(existingTab, targetLeafId);
      setActiveTabId(existingTab.id);
    }
    return;
  }
  const title = kind === 'model-config'
    ? t('proj.tab.modelConfig')
    : kind === 'agents-skills'
      ? t('proj.tab.skills')
      : t('proj.explorer.title');
  const newTab: ConsoleTab = {
    id: BUILTIN_PANE_IDS[kind],
    title,
    type: kind,
    cwd: project.root_path,
  };
  addTab(newTab, targetSlotIndex, targetLeafId);
  setActiveTabId(newTab.id);
}, [tabs, splitGroups, focusTab, returnToFiles, placeTabInGroups, addTab, setActiveTabId, project.root_path, t]);

const handleAddModelConfig = useCallback((targetLeafId?: string) => {
  handleOpenBuiltinPane('model-config', targetLeafId);
}, [handleOpenBuiltinPane]);

const handleAddAgentsSkills = useCallback(() => {
  handleOpenBuiltinPane('agents-skills');
}, [handleOpenBuiltinPane]);

const groupTabIds = useMemo(() => {
  const ids = new Set<string>();
  for (const group of splitGroups) {
    for (const leaf of collectLeaves(group.root)) {
      if (leaf.tabId) ids.add(leaf.tabId);
    }
  }
  return ids;
}, [splitGroups]);

// 传给 TerminalPanel 的所有窗格（含分屏组内 editor）；未进组的 editor 仍在下方普通 Tab 区渲染。
const paneTabs = useMemo(
  () => tabs.filter(t => isSplittableTab(t) || groupTabIds.has(t.id)),
  [tabs, groupTabIds],
);
const standaloneTabs = useMemo(
  () => tabs.filter(t => t.id !== 'overview' && !isSplittableTab(t) && !groupTabIds.has(t.id)),
  [tabs, groupTabIds],
);

const handleAddPlugin = useCallback((plugin: UiPluginView, targetSlotIndex?: number, targetLeafId?: string) => {
  const isProjectScope = plugin.scope === 'project' && Boolean(plugin.projectId);
  const tabId = isProjectScope
    ? `plugin:project:${plugin.projectId}:${plugin.id}`
    : `plugin:${plugin.id}`;
  const existingTab = tabs.find(t => t.type === 'plugin' && t.id === tabId);
  if (existingTab) {
    focusTab(existingTab.id);
    return;
  }
  const newTab: ConsoleTab = {
    id: tabId,
    title: plugin.name,
    type: 'plugin',
    pluginId: plugin.id,
    pluginScope: isProjectScope ? 'project' : 'global',
    pluginProjectId: isProjectScope ? (plugin.projectId ?? null) : null,
    cwd: project.root_path,
  };
  addTab(newTab, targetSlotIndex, targetLeafId);
  setActiveTabId(tabId);
}, [tabs, focusTab, addTab, setActiveTabId, project.root_path]);

const [uiPlugins, setUiPlugins] = useState<UiPluginView[]>([]);

useEffect(() => {
  let cancelled = false;
  const load = () => {
    listUiPlugins()
      .then((list) => {
        if (!cancelled) setUiPlugins(Array.isArray(list) ? list : []);
      })
      .catch(() => {});
  };
  load();
  let unlisten: (() => void) | undefined;
  listen('ui-plugins-changed', () => {
    if (!cancelled) load();
  })
    .then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    })
    .catch(() => {});
  return () => {
    cancelled = true;
    unlisten?.();
  };
}, []);

const visibleUiPlugins = useMemo(
  () =>
    uiPlugins.filter((plugin) =>
      plugin.scope === 'project'
        ? plugin.projectId === project.id
        : (plugin.projectIds ?? []).includes(project.id),
    ),
  [uiPlugins, project.id],
);
const openSpawnPanel = (targetLeafId?: string) =>
  window.dispatchEvent(new CustomEvent("loom-open-spawn", { detail: { targetLeafId } }));

const closeTerminalTab = useCallback(async (id: string, e: React.MouseEvent) => {
  await handleCloseTerminal(id, e);
}, [handleCloseTerminal]);
const closeActiveByShortcut = useCallback(() => {
  if (!activeTabId) return;
  void handleCloseTerminal(activeTabId);
}, [handleCloseTerminal, activeTabId]);

  // 1. 轮询存活的 opencode/mcode 终端状态，并保证仅保留当前有效终端的记录
  const opencodeTermIds = useMemo(() => opencodeTerms.map(t => t.id).join(','), [opencodeTerms]);
  const opencodeTermsRef = useRef(opencodeTerms);
  useEffect(() => {
    opencodeTermsRef.current = opencodeTerms;
  }, [opencodeTerms]);

  useEffect(() => {
    if (!opencodeTermIds) return;

    const interval = setInterval(async () => {
      const currentTerms = opencodeTermsRef.current;
      const activeIds = new Set(currentTerms.map((t: ConsoleTab) => t.id));
      for (const term of currentTerms) {
        try {
          const agentType = getTerminalAgentType(term);
          const info = await pollAgentState(project.root_path, term.id, agentType, project.name, term.title);
          if (info) {
            setAgentStateMap(prev => {
              const existing = prev[term.id];
              if (existing && existing.state === info.state && existing.session_id === info.session_id && existing.agent_type === info.agent_type) {
                return prev;
              }
              const next: Record<string, AgentStateInfo> = {};
              for (const [id, state] of Object.entries(prev)) {
                if (activeIds.has(id)) next[id] = state;
              }
              next[term.id] = info;
              return next;
            });
            // 有 session_id 时按需写入历史记录（相同会话未变更标题时 60 秒节流，避免每 2 秒全量写盘）
            if (info.session_id) {
              const nowSec = Math.floor(Date.now() / 1000);
              const title = term.title || info.session_id;
              const lastSaved = lastSavedHistoryRef.current.get(info.session_id);
              const shouldSave =
                !lastSaved ||
                lastSaved.title !== title ||
                (info.session_title && lastSaved.sessionTitle !== info.session_title) ||
                nowSec - lastSaved.savedAt >= 60;

              if (shouldSave) {
                lastSavedHistoryRef.current.set(info.session_id, {
                  title,
                  sessionTitle: info.session_title ?? lastSaved?.sessionTitle,
                  savedAt: nowSec,
                });
                const resolvedAgentType = info.agent_type || getTerminalAgentType(term) || 'mcode';
                const entry: AgentHistoryEntry = {
                  session_id: info.session_id,
                  title,
                  session_title: info.session_title,
                  agent_type: resolvedAgentType,
                  cwd: term.cwd,
                  command: term.command,
                  args: term.args,
                  env: term.env,
                  last_seen: nowSec,
                };
                saveProjectAgentHistory(project.id, entry)
                  .then(() => refreshAgentHistory())
                  .catch(() => {
                    lastSavedHistoryRef.current.delete(info.session_id!);
                  });
              }
            }
          }
        } catch { /* DB not available */ }
      }
    }, 2000);

    return () => clearInterval(interval);
  }, [project.id, project.name, project.root_path, opencodeTermIds, getTerminalAgentType, refreshAgentHistory]);

  // 2. 基于当前存活终端全量快照投影，同步项目综合状态
  useEffect(() => {
    const activeShells: Record<string, CompositeState> = {};
    for (const term of terminals) {
      if (isAgentTerminal(term)) {
        activeShells[term.id] = (agentStateMap[term.id]?.state as CompositeState) || 'waiting';
      } else {
        activeShells[term.id] = 'active';
      }
    }
    syncProjectShells(project.id, activeShells);
  }, [terminals, agentStateMap, project.id, isAgentTerminal]);

  // 3. 组件卸载时清空该项目状态
  useEffect(() => {
    return () => {
      syncProjectShells(project.id, {});
    };
  }, [project.id]);

	const data = useWorkspaceData(project, toast, t, {
		addTab: tabsState.addTab,
		setActiveTabId,
		openEditorTab: handleOpenFile,
		openEditorTabInSplit: openFileInSplit,
		removeTabById: tabsState.removeTabById,
	});

	const renderFileExplorer = (onFileDoubleClick: (file: FileEntry) => void, bare = false) => (
		<FileExplorerPanel
			files={data.files}
			loadingFiles={data.loadingFiles}
			fileError={data.fileError}
			fileFilter={data.fileFilter}
			currentPath={data.currentPath}
			isAtRoot={data.isAtRoot}
			contextMenu={data.contextMenu}
			onRefresh={() => data.loadFiles(data.currentPath)}
			onGoUp={data.handleGoUp}
			onFilterChange={data.setFileFilter}
			onFileDoubleClick={onFileDoubleClick}
			onContextMenu={data.handleContextMenu}
			onCloseContextMenu={data.handleCloseContextMenu}
			onOpenInManager={data.handleOpenInManager}
			onDeleteFile={data.handleDeleteFile}
			bare={bare}
		/>
	);

	const cliToolById = useMemo(
		() => new Map((data.cliTools || []).map((item) => [item.id, item])),
		[data.cliTools]
	);
	useEffect(() => {
		cliToolsRef.current = data.cliTools || [];
	}, [data.cliTools]);

	useEffect(() => {
		if (!isVisible) return;
		const handler = (e: Event) => {
			const detail = (e as CustomEvent).detail;
			if (e.type === "loom-new-blank-terminal") {
				handleAddTerminal(detail?.targetSlotIndex, detail?.targetLeafId);
				return;
			}
			if (e.type === "loom-open-model-config") {
				const targetLeafId = typeof detail?.targetLeafId === 'string' ? detail.targetLeafId : undefined;
				handleAddModelConfig(targetLeafId);
				return;
			}
			if (e.type === "loom-open-builtin-pane") {
				if (detail && typeof detail === 'object' && isBuiltinPaneKind(detail.kind)) {
					const targetLeafId = typeof detail.targetLeafId === 'string' ? detail.targetLeafId : undefined;
					const targetSlotIndex = typeof detail.targetSlotIndex === 'number' ? detail.targetSlotIndex : undefined;
					handleOpenBuiltinPane(detail.kind, targetLeafId, targetSlotIndex);
				}
				return;
			}
			if (e.type === "loom-open-plugin") {
				if (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.id) {
					handleAddPlugin(detail as UiPluginView, detail.targetSlotIndex, detail.targetLeafId);
				}
				return;
			}
			if (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.cmd) {
				handleAddRawTerminal(false, detail.cmd, detail.targetSlotIndex, detail.targetLeafId);
				return;
			}
			if (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.id) {
				data.handleRunTemplate(detail);
				return;
			}
			if (detail === "ctrl-tab") {
				const items: Array<{ kind: 'tab'; id: string } | { kind: 'group'; id: string }> = [
					{ kind: 'tab', id: 'overview' },
					...splitGroups.map(g => ({ kind: 'group' as const, id: g.id })),
					...standaloneTabs.map(t => ({ kind: 'tab' as const, id: t.id })),
				];
				if (items.length === 0) return;
				const currentIdx = activeGroupId
					? items.findIndex(it => it.kind === 'group' && it.id === activeGroupId)
					: items.findIndex(it => it.kind === 'tab' && it.id === activeTabId);
				const nextItem = items[(currentIdx + 1) % items.length];
				if (nextItem.kind === 'group') {
					focusGroup(nextItem.id);
				} else {
					setActiveGroupId(null);
					setActiveTabId(nextItem.id);
				}
			} else if (detail === "ctrl-shift-w") {
				if (activeGroup) {
					void handleCloseSplitPane(activeGroup.id, activeGroup.activeLeafId).then((removedTabId) => {
						if (removedTabId) {
							setAgentStateMap(prev => {
								if (!(removedTabId in prev)) return prev;
								const n = { ...prev };
								delete n[removedTabId];
								return n;
							});
						}
					});
				}
			} else if (detail === "ctrl-w") {
				// Active pane is an empty split slot -> second Ctrl+W closes the split pane itself
				if (activeGroup && !activeTabId) {
					closeSplitPane(activeGroup.id, activeGroup.activeLeafId);
					return;
				}
				const activeTab = tabs.find(t => t.id === activeTabId);
				if (activeTab && activeTab.type !== "overview") {
					if (activeTab.type === 'terminal') {
						setAgentStateMap(prev => {
							if (!(activeTabId in prev)) return prev;
							const n = { ...prev };
							delete n[activeTabId];
							return n;
						});
					}
					closeActiveByShortcut();
				}
			}
		};
		window.addEventListener("loom-shortcut", handler);
		window.addEventListener("loom-run-template", handler);
		window.addEventListener("loom-open-terminal-cmd", handler);
		window.addEventListener("loom-new-blank-terminal", handler);
		window.addEventListener("loom-open-model-config", handler);
		window.addEventListener("loom-open-builtin-pane", handler);
		window.addEventListener("loom-open-plugin", handler);
		return () => {
			window.removeEventListener("loom-shortcut", handler);
			window.removeEventListener("loom-run-template", handler);
			window.removeEventListener("loom-open-terminal-cmd", handler);
			window.removeEventListener("loom-new-blank-terminal", handler);
			window.removeEventListener("loom-open-model-config", handler);
			window.removeEventListener("loom-open-builtin-pane", handler);
			window.removeEventListener("loom-open-plugin", handler);
		};
	}, [tabs, standaloneTabs, activeTabId, setActiveTabId, setActiveGroupId, splitGroups, activeGroupId, activeGroup, focusGroup, closeSplitPane, handleCloseSplitPane, data, isVisible, project.id, closeActiveByShortcut, handleAddRawTerminal, handleAddTerminal, handleAddModelConfig, handleOpenBuiltinPane, handleAddPlugin]);

	return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <div data-tauri-drag-region className="workspace-topbar" style={{
        display: 'flex', alignItems: 'stretch', justifyContent: 'space-between',
        padding: '0px', gap: '0px', height: '30px', minHeight: '30px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px', alignSelf: 'stretch', marginRight: '4px' }}>
          {onToggleSidebar && (
            <button onClick={onToggleSidebar} className="sidebar-toggle-mini-btn"
              title={isSidebarCollapsed ? t("proj.sidebar.expand") : t("proj.sidebar.collapse")}
              style={{ marginLeft: '0px', marginRight: '0px' }}>
              {isSidebarCollapsed ? "▶" : "◀"}
            </button>
          )}
          {isSubWindowMode && (
            <div
              data-tauri-drag-region
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '3px 8px',
                marginLeft: '4px',
                borderRadius: '5px',
                backgroundColor: 'var(--bg-elevated, rgba(255, 255, 255, 0.05))',
                border: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.08))',
                fontSize: '0.82rem',
                maxWidth: '200px',
                userSelect: 'none',
                lineHeight: 1.2,
                cursor: 'default',
              }}
              title={project.name}
            >
              <span
                className={`project-status-text${currentCompositeState ? ` ${currentCompositeState}` : ''}`}
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  fontWeight: 500,
                  color: currentCompositeState ? undefined : 'var(--text-primary)',
                }}
              >
                {project.name}
              </span>
            </div>
          )}
          {tabs.filter(tab => tab.id === 'overview').map(tab => (
            <div key={tab.id}
              onClick={() => { setLayoutMode(null); setActiveGroupId(null); setActiveTabId(tab.id); }}
              className={`workspace-tab-item ${tab.id === activeTabId && !activeGroup && !showGrid ? 'active' : ''}`}
              style={{
                gap: '6px', padding: '4px 4px', cursor: 'pointer',
              }}>
              <span style={{ display: 'inline-grid', gridTemplateAreas: '"content"', placeItems: 'center' }}>
                <span
                  style={{
                    gridArea: 'content',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    textAlign: 'center',
                    maxWidth: '80px',
                  }}
                >
                  {tab.id === 'overview' ? t('workspace.tab.overview') : tab.title}
                </span>
              </span>
            </div>
          ))}
          <SplitButtons
            onSplit={splitPane}
            canSplitHorizontal={canSplitHorizontal}
            canSplitVertical={canSplitVertical}
            horizontalCount={horizontalCount}
            verticalCount={verticalCount}
          />
        </div>
        <div ref={tabScrollRef} data-tauri-drag-region onWheel={(e) => { e.currentTarget.scrollLeft += e.deltaY; }}
          style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: '4px', overflowX: 'auto', flex: 1, scrollbarWidth: 'none', msOverflowStyle: 'none' }}
          className={`titlebar-tabs-scroll${tabDrag.isDragging ? ' is-tab-dragging' : ''}`}
        >
          <button
            onClick={(e) => {
              if (e.ctrlKey || e.metaKey) {
                handleAddTerminal();
              } else {
                openSpawnPanel();
              }
            }}
            title={t('proj.btn.spawn')}
            style={{
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '24px',
              height: '24px',
              borderRadius: '5px',
              border: 'none',
              cursor: 'pointer',
              backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.08))',
              color: 'var(--text-primary)',
              padding: 0,
              marginRight: '0px',
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <line x1="12" y1="4" x2="12" y2="20"/>
              <line x1="4" y1="12" x2="20" y2="12"/>
            </svg>
          </button>
          {splitGroups.map(group => {
            const leaves = collectLeaves(group.root);
            const isGroupActive = group.id === activeGroupId;
            if (leaves.length === 1) {
              const leaf = leaves[0];
              const tab = leaf.tabId ? tabs.find(tb => tb.id === leaf.tabId) : undefined;
              if (!tab) {
                return (
                  <div
                    key={group.id}
                    data-tab-group-id={group.id}
                    onMouseDown={(e) => { if (e.button === 0) e.stopPropagation(); }}
                    onPointerDown={(e) => tabDrag.startGroupDrag(e, group.id, leaf.id, false)}
                    onClick={(e) => { if (tabDrag.consumeSuppressedClick() || e.ctrlKey || e.metaKey) return; focusGroup(group.id, leaf.id); }}
                    className={`workspace-tab-item ${isGroupActive ? 'active' : ''}${tabDrag.isGroupDragging(group.id) ? ' tab-dragging' : ''}`}
                    style={{ gap: '2px', padding: '4px 6px', cursor: 'pointer' }}
                  >
                    <span>{t('proj.layout.emptyPane')}</span>
                    <span
                      data-testid={`close-tab-empty-${leaf.id}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        closeSplitPane(group.id, leaf.id);
                      }}
                      title={t('proj.layout.closeSplitTip')}
                      style={{ marginLeft: '1px', cursor: 'pointer', display: 'inline-block', width: '12px', height: '12px', textAlign: 'center', lineHeight: '12px', fontSize: '0.7rem' }}
                      className="tab-close-icon"
                    />
                  </div>
                );
              }
              return (
                <div
                  key={group.id}
                  data-tab-group-id={group.id}
                  onMouseDown={(e) => { if (e.button === 0) e.stopPropagation(); }}
                  onPointerDown={(e) => tabDrag.startGroupDrag(e, group.id, leaf.id, false)}
                  onClick={(e) => { if (tabDrag.consumeSuppressedClick() || e.ctrlKey || e.metaKey) return; focusGroup(group.id, leaf.id); }}
                  className={`workspace-tab-item ${isGroupActive ? 'active' : ''}${tabDrag.isGroupDragging(group.id) ? ' tab-dragging' : ''}`}
                  style={{ gap: '0px', padding: '4px 4px', cursor: 'pointer' }}
                >
                  {tab.type === 'plugin' && (
                    <UiPluginIcon size={12} style={{ marginRight: '4px', opacity: 0.85, flexShrink: 0 }} />
                  )}
                  <ToolTabIcon type={tab.type} style={{ marginRight: '4px' }} />
                  {tab.type === 'terminal' && isAgentTerminal(tab) && (
                    <span
                      className={`agent-status-dot ${agentStateMap[tab.id]?.state || 'waiting'}`}
                      title={t(`agent.status.${agentStateMap[tab.id]?.state || 'waiting'}`)}
                      style={{ marginRight: '4px' }}
                    />
                  )}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block', lineHeight: 1.3, transform: 'translateY(-0.06em)', minWidth: tab.type === 'terminal' ? '24px' : 0, maxWidth: tab.type === 'terminal' ? undefined : 'none' }}>
                    {tab.title}
                  </span>
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      if (tab.type === 'terminal') {
                        setAgentStateMap(prev => { const n = { ...prev }; delete n[tab.id]; return n; });
                      }
                      closeTerminalTab(tab.id, e);
                    }}
                    title={tab.isDirty ? t('proj.tab.dirtyTip') : undefined}
                    style={{ marginLeft: '2px', cursor: 'pointer', display: 'inline-block', width: '12px', height: '12px', textAlign: 'center', lineHeight: '12px', fontSize: tab.isDirty ? '0.6rem' : '0.7rem' }}
                    className={`tab-close-icon${tab.isDirty ? ' dirty' : ''}`}
                  />
                </div>
              );
            }

            return (
              <div
                key={group.id}
                data-testid={`tab-group-${group.id}`}
                data-tab-group-id={group.id}
                className={`workspace-tab-group${isGroupActive ? ' active' : ''}${tabDrag.isGroupDragging(group.id) ? ' tab-dragging' : ''}`}
              >
                {leaves.map(leaf => {
                  const tab = leaf.tabId ? tabs.find(tb => tb.id === leaf.tabId) : undefined;
                  const isLeafActive = isGroupActive && group.activeLeafId === leaf.id;
                  if (!tab) {
                    return (
                      <div
                        key={leaf.id}
                        data-testid={`tab-group-empty-${leaf.id}`}
                        data-tab-leaf-id={leaf.id}
                        onMouseDown={(e) => { if (e.button === 0) e.stopPropagation(); }}
                        onPointerDown={(e) => tabDrag.startGroupDrag(e, group.id, leaf.id, true)}
                        onClick={(e) => {
                          if (tabDrag.consumeSuppressedClick()) return;
                          if (e.ctrlKey || e.metaKey) {
                            popOutLeaf(group.id, leaf.id);
                            return;
                          }
                          focusGroup(group.id, leaf.id);
                        }}
                        className={`workspace-tab-group-item empty${isLeafActive ? ' active' : ''}${tabDrag.isLeafDragging(group.id, leaf.id) ? ' tab-dragging' : ''}`}
                        title={t('term.newTerminal')}
                      >
                        <span style={{ lineHeight: 1.3, display: 'inline-block', transform: 'translateY(-0.06em)' }}>{t('proj.layout.emptyPane')}</span>
                        <span
                          data-testid={`close-tab-empty-${leaf.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            closeSplitPane(group.id, leaf.id);
                          }}
                          title={t('proj.layout.closeSplitTip')}
                          style={{ cursor: 'pointer' }}
                          className="tab-close-icon"
                        />
                      </div>
                    );
                  }
                  return (
                    <div
                      key={leaf.id}
                      data-tab-leaf-id={leaf.id}
                      onMouseDown={(e) => { if (e.button === 0) e.stopPropagation(); }}
                      onPointerDown={(e) => tabDrag.startGroupDrag(e, group.id, leaf.id, true)}
                      onClick={(e) => {
                        if (tabDrag.consumeSuppressedClick()) return;
                        if (e.ctrlKey || e.metaKey) {
                          popOutLeaf(group.id, leaf.id);
                          return;
                        }
                        focusGroup(group.id, leaf.id);
                      }}
                      className={`workspace-tab-group-item${isLeafActive ? ' active' : ''}${tabDrag.isLeafDragging(group.id, leaf.id) ? ' tab-dragging' : ''}`}
                    >
                      {tab.type === 'plugin' && (
                        <UiPluginIcon size={12} style={{ opacity: 0.85, flexShrink: 0 }} />
                      )}
                      <ToolTabIcon type={tab.type} />
                      {tab.type === 'terminal' && isAgentTerminal(tab) && (
                        <span
                          className={`agent-status-dot ${agentStateMap[tab.id]?.state || 'waiting'}`}
                          title={t(`agent.status.${agentStateMap[tab.id]?.state || 'waiting'}`)}
                        />
                      )}
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block', lineHeight: 1.3, transform: 'translateY(-0.06em)', minWidth: tab.type === 'terminal' ? '24px' : 0 }}>
                        {tab.title}
                      </span>
                      <span
                        onClick={(e) => {
                          e.stopPropagation();
                          if (tab.type === 'terminal') {
                            setAgentStateMap(prev => { const n = { ...prev }; delete n[tab.id]; return n; });
                          }
                          closeTerminalTab(tab.id, e);
                        }}
                        title={tab.isDirty ? t('proj.tab.dirtyTip') : t('proj.layout.closeWindowTip')}
                        style={{ cursor: 'pointer', fontSize: tab.isDirty ? '0.6rem' : undefined }}
                        className={`tab-close-icon${tab.isDirty ? ' dirty' : ''}`}
                      />
                    </div>
                  );
                })}
              </div>
            );
          })}
          {standaloneTabs.map(tab => {
            const isActive = !activeGroup && !showGrid && tab.id === activeTabId;
            return (
              <div key={tab.id}
                data-tab-other-id={tab.id}
                onMouseDown={(e) => { if (e.button === 0) e.stopPropagation(); }}
                onPointerDown={(e) => tabDrag.startOtherDrag(e, tab.id)}
                onClick={(e) => { if (tabDrag.consumeSuppressedClick() || e.ctrlKey || e.metaKey) return; focusTab(tab.id); }}
                className={`workspace-tab-item ${isActive ? 'active' : ''}${tabDrag.isOtherDragging(tab.id) ? ' tab-dragging' : ''}`}
                style={{ gap: '0px', padding: '4px 4px', cursor: 'pointer' }}>
                {tab.type === 'editor' && <span style={{ fontSize: '0.8rem', opacity: 0.8 }}>📄</span>}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block', lineHeight: 1.3, transform: 'translateY(-0.06em)', maxWidth: tab.type === 'editor' ? '60px' : 'none' }}>
                  {tab.title}
                </span>
                <span onClick={(e) => { e.stopPropagation(); setAgentStateMap(prev => { const n = { ...prev }; delete n[tab.id]; return n; }); closeTerminalTab(tab.id, e); }}
                  style={{ marginLeft: '2px', cursor: 'pointer', display: 'inline-block', width: '12px', height: '12px', textAlign: 'center', lineHeight: '12px', fontSize: tab.isDirty ? '0.6rem' : '0.7rem' }}
                  className={`tab-close-icon ${tab.isDirty ? 'dirty' : ''}`}
                  title={tab.isDirty ? t('proj.tab.dirtyTip') : undefined}
                />
              </div>
            );
          })}
          {tabDrag.indicatorLeft !== null && (
            <div
              className="tab-drop-indicator"
              data-testid="tab-drop-indicator"
              style={{ left: `${tabDrag.indicatorLeft}px` }}
            />
          )}
        </div>
        <div data-tauri-drag-region onDoubleClick={() => { document.querySelector('.titlebar-tabs-scroll')?.scrollTo({ left: 0, behavior: 'smooth' }); }}
          style={{ width: '24px', flexShrink: 0, alignSelf: 'stretch', cursor: 'grab' }} title={t('proj.tab.dragResetTip')} />
        <div style={{ display: 'flex', gap: '0px', alignItems: 'stretch', alignSelf: 'stretch', height: '100%' }}>
          <WindowControlButtons />
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', height: '100%', paddingBottom: bottomPanelEmbedded ? `${bottomPanelHeight}px` : 0, overflow: 'hidden' }}>
        {pendingRestoreTerminals && pendingRestoreTerminals.length > 0 && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 16px',
            backgroundColor: 'var(--bg-elevated, rgba(255, 255, 255, 0.04))',
            borderBottom: '1px solid var(--border-subtle, rgba(255, 255, 255, 0.1))',
            fontSize: '0.84rem',
            gap: '12px',
            flexShrink: 0,
            zIndex: 10,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-secondary)' }}>
              <span style={{ color: 'var(--accent-primary, #3b82f6)', fontWeight: 600 }}>⚡</span>
              <span>
                {t('proj.restore.banner', { count: pendingRestoreTerminals.length })}
                {pendingRestoreTerminals.some(t => t.is_opencode) && (
                  <span style={{ color: 'var(--accent-primary, #3b82f6)', marginLeft: '4px' }}>
                    {t('proj.restore.withAgents', { agentCount: pendingRestoreTerminals.filter(t => t.is_opencode).length })}
                  </span>
                )}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleRestoreSavedTerminals}
                style={{ padding: '3px 10px', fontSize: '0.78rem', height: '26px' }}>
                {t('proj.restore.btn.restore')}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={handleDismissRestore}
                style={{ padding: '3px 10px', fontSize: '0.78rem', height: '26px', opacity: 0.8 }}>
                {t('proj.restore.btn.dismiss')}
              </button>
            </div>
          </div>
        )}
        <div style={{ flexGrow: 1, minHeight: 0, display: activeTabId === 'overview' && !activeGroup && !showGrid ? 'flex' : 'none', flexDirection: 'row', gap: '24px', padding: '12px 24px', position: 'relative', overflow: 'hidden' }}>
<div data-tour-target="templates-section" style={{ flex: 1, minWidth: '180px', display: 'flex', flexDirection: 'column', gap: '16px', paddingTop: '2px', paddingBottom: '10px', overflowY: 'auto', scrollbarWidth: 'none', msOverflowStyle: 'none' }}>
				<h3 style={{ margin: 0, fontSize: '1.0rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
					<span>{t('proj.launcher.title')}</span>
					<button
						type="button"
						onClick={data.handleOpenCreateTemplate}
						title={t('temp.btn.new')}
						aria-label={t('temp.btn.new')}
						style={{
							flexShrink: 0,
							display: 'inline-flex',
							alignItems: 'center',
							justifyContent: 'center',
							width: '24px',
							height: '24px',
							borderRadius: '5px',
							border: 'none',
							cursor: 'pointer',
							backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.08))',
							color: 'var(--text-primary)',
							padding: 0,
						}}
					>
						<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
							<line x1="12" y1="4" x2="12" y2="20" />
							<line x1="4" y1="12" x2="20" y2="12" />
						</svg>
					</button>
              </h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%', paddingBottom: '10px' }}>
                 <button type="button"
                   onClick={() => handleAddTerminal()}
                   className="btn btn-ghost"
                   style={{
                     display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px',
                     borderRadius: 'var(--radius-sm, 6px)', border: '1px dashed var(--border-mid, #3f3f46)',
                     backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.04))',
                     cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600, width: '100%',
                     minWidth: 0, overflow: 'hidden', textAlign: 'left', justifyContent: 'flex-start',
                     transition: 'background-color 0.2s, border-color 0.2s',
                   }}>
                   <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, opacity: 0.78 }}>
                     <polyline points="4 17 10 11 4 5" />
                     <line x1="12" y1="19" x2="20" y2="19" />
                   </svg>
                   <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexGrow: 1 }}>
                     {t('proj.launcher.blankTerminal')}
                   </span>
                 </button>
                  <button type="button"
                    onClick={() => handleAddModelConfig()}
                    className="btn btn-ghost"
                    style={{
                      display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px',
                      borderRadius: 'var(--radius-sm, 6px)', border: '1px dashed var(--border-mid, #3f3f46)',
                      backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.04))',
                      cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600, width: '100%',
                      minWidth: 0, overflow: 'hidden', textAlign: 'left', justifyContent: 'flex-start',
                      transition: 'background-color 0.2s, border-color 0.2s',
                    }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, opacity: 0.78 }}>
                      <rect x="4" y="4" width="16" height="16" rx="3" />
                      <circle cx="9" cy="10" r="1" />
                      <circle cx="15" cy="10" r="1" />
                      <path d="M9 15h6" />
                    </svg>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexGrow: 1 }}>
                      {t('proj.launcher.modelConfig')}
                    </span>
                  </button>
                  <button type="button"
                    onClick={handleAddAgentsSkills}
                    className="btn btn-ghost"
                    style={{
                      display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px',
                      borderRadius: 'var(--radius-sm, 6px)', border: '1px dashed var(--border-mid, #3f3f46)',
                      backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.04))',
                      cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600, width: '100%',
                      minWidth: 0, overflow: 'hidden', textAlign: 'left', justifyContent: 'flex-start',
                      transition: 'background-color 0.2s, border-color 0.2s',
                    }}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, opacity: 0.78 }}>
                      <polygon points="12 2 2 7 12 12 22 7 12 2" />
                      <polyline points="2 17 12 22 22 17" />
                      <polyline points="2 12 12 17 22 12" />
                    </svg>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexGrow: 1 }}>
                      {t('proj.launcher.skills')}
                    </span>
                  </button>
                  {visibleUiPlugins.map((plugin) => (
                    <button
                      key={plugin.scope === 'project' && plugin.projectId ? `launcher-plugin:project:${plugin.projectId}:${plugin.id}` : `launcher-plugin:${plugin.id}`}
                      type="button"
                      onClick={() => handleAddPlugin(plugin)}
                      className="btn btn-ghost"
                      title={plugin.description ?? plugin.name}
                      style={{
                        display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px',
                        borderRadius: 'var(--radius-sm, 6px)', border: '1px dashed var(--border-mid, #3f3f46)',
                        backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.04))',
                        cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600, width: '100%',
                        minWidth: 0, overflow: 'hidden', textAlign: 'left', justifyContent: 'flex-start',
                        transition: 'background-color 0.2s, border-color 0.2s',
                      }}
                    >
                      <UiPluginIcon size={16} style={{ flexShrink: 0, opacity: 0.82 }} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexGrow: 1 }}>
                        {plugin.name}
                      </span>
                    </button>
                  ))}
                 {(data.templates || []).map((tpl, i) => {
                  const isDragging = data.draggedIndex === i;
                  const isDragOver = data.dragOverIndex === i;
                  const showTopLine = isDragOver && data.draggedIndex !== null && data.draggedIndex > i;
                  const showBottomLine = isDragOver && data.draggedIndex !== null && data.draggedIndex < i;
                  const customColor = tpl.color;
                  const tool = cliToolById.get(tpl.cli_id);
                  return (
                    <button key={tpl.id} draggable={true}
                      data-tour-target="run-btn"
                      onDragStart={(e) => data.handleDragStart(e, i)}
                      onDragOver={(e) => data.handleDragOver(e, i)}
                      onDragLeave={data.handleDragLeave}
                      onDrop={(e) => data.handleDrop(e, i)}
                      onDragEnd={data.handleDragEnd}
                      onClick={() => data.handleRunTemplate(tpl)}
                      onContextMenu={(e) => data.handleTemplateContextMenu(e, tpl)}
                      disabled={data.templateLaunching === tpl.id}
                      className="btn btn-ghost"
                      style={{
                        display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 14px',
                        borderRadius: 'var(--radius-sm, 6px)',
                        border: isDragging
                          ? '1px dashed var(--accent-purple, #6366f1)'
                          : customColor
                            ? `1px solid ${customColor}55`
                            : '1px solid var(--border-subtle, #27272a)',
                        backgroundColor: customColor
                          ? `${customColor}14`
                          : 'var(--bg-elevated, rgba(255,255,255,0.04))',
                        boxShadow: showTopLine
                          ? '0 -2px 0 0 var(--accent-purple, #6366f1)'
                          : showBottomLine
                            ? '0 2px 0 0 var(--accent-purple, #6366f1)'
                            : customColor
                              ? `0 0 10px ${customColor}10`
                              : 'none',
                        cursor: 'grab', fontSize: '0.85rem', fontWeight: 600, width: '100%',
                        minWidth: 0, overflow: 'hidden', textAlign: 'left', justifyContent: 'flex-start',
                        opacity: isDragging ? 0.4 : 1,
                        transform: isDragging ? 'scale(0.96)' : 'none',
                        transition: 'opacity 0.2s ease, transform 0.2s ease, border-color 0.2s ease, background-color 0.2s ease, box-shadow 0.1s ease',
                      }}>
                      {data.templateLaunching === tpl.id ? (
                        <span className="scan-spinner" style={{ width: 14, height: 14, flexShrink: 0 }} aria-hidden="true" />
                      ) : (
                        <AgentIcon command={tool?.name} cliPath={tool?.path} name={tpl.name} size={16} />
                      )}
                      <span style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        flexGrow: 1,
                        pointerEvents: data.draggedIndex !== null ? 'none' : 'auto',
                      }}>
                        {tpl.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
            <div style={{ flex: 4, display: 'flex', flexDirection: 'column', gap: '12px', paddingTop: '2px', overflow: 'hidden', minHeight: 0 }}>
              {/* 文件区域（自适应高度：最少 50%，中间按内容撑开，最高 65%） */}
              <div style={{ flex: '0 0 auto', minHeight: '50%', maxHeight: '65%', display: 'flex', flexDirection: 'column', gap: '8px', overflow: 'hidden' }}>
              <h3 style={{ margin: 0, marginBottom: '8px', fontSize: '1.0rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>{t('proj.explorer.title')}</span>
                <button onClick={() => onUnregisterProject(project)} className="btn-delete-project" style={{ fontSize: '0.75rem', padding: '3px 8px' }}>
                  🗑 {t('proj.modal.btn.delete')}
                </button>
              </h3>
              <GitStatusBar projectPath={project.root_path} active={isVisible && activeTabId === 'overview' && !activeGroup && !showGrid} />
              {renderFileExplorer(data.handleFileDoubleClick)}
              </div>

              {/* 近期 Agent 会话（自适应填充剩下的区域） */}
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '8px', overflow: 'hidden' }}>
                <h3 style={{ margin: 0, fontSize: '1.0rem', color: 'var(--text-primary)', flexShrink: 0 }}>
                  {t('proj.history.title')}
                </h3>
                {(!agentHistory || agentHistory.length === 0) ? (
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-tertiary)', fontStyle: 'italic', padding: '8px 0' }}>
                    {t('proj.history.empty')}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', overflowY: 'auto', scrollbarWidth: 'none' }}>
                    {(agentHistory || []).map((entry) => {
                      const timeAgo = (() => {
                        const diff = Math.floor(Date.now() / 1000) - entry.last_seen;
                        if (diff < 60) return t('proj.history.justNow');
                        if (diff < 3600) return t('proj.history.minutesAgo', { n: Math.floor(diff / 60) });
                        if (diff < 86400) return t('proj.history.hoursAgo', { n: Math.floor(diff / 3600) });
                        return t('proj.history.daysAgo', { n: Math.floor(diff / 86400) });
                      })();
                      const isTraecli = entry.agent_type === 'traecli' || isTraecliText(`${entry.title || ''} ${entry.command || ''} ${(entry.args || []).join(' ')}`);
                      const isAgy = !isTraecli && (entry.agent_type === 'agy' || isUuidFormat(entry.session_id));
                      const isZcode = !isTraecli && !isAgy && (entry.agent_type === 'zcode' || entry.session_id.startsWith('sess_'));
                      const isMcode = !isTraecli && !isAgy && !isZcode && (entry.agent_type === 'mcode' || entry.session_id.startsWith('mvs_'));
                      const isRealTitle = !!(entry.session_title && !entry.session_title.startsWith('New session - '));
                      const displayTitle = isRealTitle ? entry.session_title! : (entry.title || entry.session_id);
                      return (
                        <button
                          key={entry.session_id}
                          onClick={() => {
                            const newId = crypto.randomUUID();
                            const isEntryTraecli = entry.agent_type === 'traecli' || isTraecliText(`${entry.title || ''} ${entry.command || ''} ${(entry.args || []).join(' ')}`);
                            const isEntryAgy = !isEntryTraecli && (entry.agent_type === 'agy' || isUuidFormat(entry.session_id));
                            const isEntryZcode = !isEntryTraecli && !isEntryAgy && (entry.agent_type === 'zcode' || entry.session_id.startsWith('sess_'));
                            const isEntryMcode = !isEntryTraecli && !isEntryAgy && !isEntryZcode && (entry.agent_type === 'mcode' || entry.session_id.startsWith('mvs_'));
                            let command = entry.command;
                            let args = entry.args ? [...entry.args] : undefined;
                            let initialCommand: string | undefined = undefined;
                            const sessionId = entry.session_id;

                            // 优先从历史 entry 中恢复环境变量；若 entry 无 env（旧数据），则从当前模板/工具中匹配继承环境变量
                            let customEnvs: Record<string, string> | undefined = entry.env ? { ...entry.env } : undefined;
                            if (!customEnvs || Object.keys(customEnvs).length === 0) {
                              const matchingTpl = data.templates.find(t => {
                                if (isEntryTraecli) {
                                  return isTraecliText(t.name) || /\btrae\b/.test(t.name.toLowerCase());
                                }
                                if (isEntryAgy) {
                                  return t.name.toLowerCase().includes('agy') || t.name.toLowerCase().includes('antigravity');
                                }
                                if (isEntryZcode) {
                                  return t.name.toLowerCase().includes('zcode');
                                }
                                if (isEntryMcode) {
                                  return t.name.toLowerCase().includes('mcode') || t.name.toLowerCase().includes('minimax');
                                }
                                return t.name.toLowerCase().includes('opencode');
                              });
                              if (matchingTpl && matchingTpl.env && Object.keys(matchingTpl.env).length > 0) {
                                customEnvs = { ...matchingTpl.env };
                              }
                            }

                            if (isEntryTraecli) {
                              if (command && isTraecliText(command)) {
                                args = buildTraecliResumeArgs(args, sessionId);
                              } else if (!command) {
                                const matchedTool = (data.cliTools || []).find((tool) => isTraecliText(`${tool.name || ''} ${tool.path || ''}`));
                                command = matchedTool?.path || resolveTraecliCommand(data.cliTools);
                                args = buildTraecliResumeArgs(args, sessionId);
                              } else {
                                initialCommand = `${resolveTraecliCommand(data.cliTools)} --resume=${sessionId}`;
                              }
                            } else if (isEntryAgy) {
                              if (command && (command.toLowerCase().includes('agy') || command.toLowerCase().includes('antigravity'))) {
                                args = buildAgyResumeArgs(args, sessionId);
                              } else if (!command) {
                                command = 'agy';
                                args = buildAgyResumeArgs(args, sessionId);
                              } else {
                                initialCommand = `agy --conversation ${sessionId}`;
                              }
                            } else if (isEntryZcode) {
                              if (command && command.toLowerCase().includes('zcode')) {
                                args = buildZcodeResumeArgs(args, sessionId);
                              } else if (!command) {
                                command = 'zcode';
                                args = buildZcodeResumeArgs(args, sessionId);
                              } else {
                                initialCommand = `zcode --resume ${sessionId}`;
                              }
                            } else if (isEntryMcode) {
                              if (command && (command.toLowerCase().includes('mcode') || command.toLowerCase().includes('minimax'))) {
                                args = buildMcodeResumeArgs(args, sessionId);
                              } else if (!command) {
                                command = 'mcode';
                                args = buildMcodeResumeArgs(args, sessionId);
                              } else {
                                initialCommand = `mcode --session ${sessionId}`;
                              }
                            } else {
                              if (command && command.toLowerCase().includes('opencode')) {
                                args = buildOpencodeResumeArgs(args, sessionId);
                              } else if (!command) {
                                command = 'opencode';
                                args = buildOpencodeResumeArgs(args, sessionId);
                              } else {
                                initialCommand = `opencode -s ${sessionId}`;
                              }
                            }

                            addTab({
                              id: newId,
                              title: displayTitle,
                              type: 'terminal',
                              cwd: entry.cwd || project.root_path,
                              command,
                              args,
                              env: customEnvs,
                              initialCommand,
                              isOpencode: true,
                              agentType: isEntryTraecli ? 'traecli' : undefined,
                              opencodeSessionId: sessionId,
                            });
                            setActiveTabId(newId);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setHistoryCtxMenu({ x: e.clientX, y: e.clientY, sessionId: entry.session_id });
                          }}
                          title={t('proj.history.resumeTip', { title: displayTitle, id: entry.session_id })}
                          style={{
                            display: 'flex', alignItems: 'center', gap: '10px',
                            padding: '8px 12px', borderRadius: 'var(--radius-sm, 6px)',
                            border: '1px solid var(--border-subtle, #27272a)',
                            backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.04))',
                            cursor: 'pointer', fontSize: '0.83rem', width: '100%',
                            textAlign: 'left', flexShrink: 0,
                            transition: 'none',
                          }}
                        >
                          <AgentIcon command={isTraecli ? 'traecli' : isAgy ? 'agy' : isZcode ? 'zcode' : isMcode ? 'mcode' : 'opencode'} name={entry.title} size={18} />
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500, color: 'var(--text-primary)' }}>
                              {displayTitle}
                            </span>
                            <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-tertiary)', marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {isTraecli ? 'traecli' : isAgy ? 'agy' : isZcode ? 'zcode' : isMcode ? 'mcode' : 'opencode'} · {entry.title} · {timeAgo}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                    {historyHasMore && (
                      <button
                        onClick={handleLoadMoreHistory}
                        disabled={loadingMoreHistory}
                        style={{
                          padding: '7px 12px',
                          borderRadius: 'var(--radius-sm, 6px)',
                          border: '1px solid var(--border-subtle, #27272a)',
                          backgroundColor: 'transparent',
                          color: 'var(--text-secondary)',
                          cursor: loadingMoreHistory ? 'default' : 'pointer',
                          fontSize: '0.78rem',
                          textAlign: 'center',
                          width: '100%',
                          flexShrink: 0,
                          opacity: loadingMoreHistory ? 0.6 : 1,
                        }}
                      >
                        {loadingMoreHistory
                          ? t('proj.history.loadingMore')
                          : t('proj.history.showMore', { count: Math.max(0, historyTotal - agentHistory.length) })}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* 历史会话右键菜单 */}
              {historyCtxMenu && (
                <div
                  ref={historyCtxMenuRef}
                  style={{
                    position: 'fixed',
                    top: historyCtxMenu.y,
                    left: historyCtxMenu.x,
                    zIndex: 9999,
                    backgroundColor: 'var(--bg-card, #1c1c1f)',
                    border: '1px solid var(--border-subtle, #27272a)',
                    borderRadius: '6px',
                    boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
                    padding: '3px',
                    minWidth: '110px',
                  }}
                >
                  <button
                    onClick={() => {
                      const { sessionId } = historyCtxMenu;
                      setHistoryCtxMenu(null);
                      deleteProjectAgentHistory(project.id, sessionId)
                        .then(() => {
                          lastSavedHistoryRef.current.delete(sessionId);
                          return refreshAgentHistory();
                        })
                        .catch(() => {});
                    }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '6px',
                      width: '100%', padding: '4px 8px',
                      background: 'none', border: 'none', borderRadius: '4px',
                      cursor: 'pointer', fontSize: '0.78rem',
                      color: 'var(--color-danger, #ef4444)',
                      textAlign: 'left',
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.backgroundColor = 'rgba(239,68,68,0.1)'; }}
                    onMouseLeave={(e) => { e.currentTarget.style.backgroundColor = 'transparent'; }}
                  >
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="3 6 5 6 21 6" />
                      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                      <path d="M10 11v6M14 11v6" />
                      <path d="M9 6V4h6v2" />
                    </svg>
                    {t('proj.history.deleteRecord')}
                  </button>
                </div>
              )}
            </div>
          </div>

        <TerminalPanel
          terminals={paneTabs}
          terminalSlots={terminalSlots}
          activeTabId={activeTabId}
          layoutMode={layoutMode}
          showGrid={showGrid}
          splitGroup={activeGroup}
          onPaneFocusLeaf={(gid, lid) => focusGroup(gid, lid)}
          onSplitRatioChange={updateGroupRatios}
          onAddTerminalToLeaf={(leafId, direct) => {
            if (direct) {
              handleAddTerminal(undefined, leafId);
            } else {
              openSpawnPanel(leafId);
            }
          }}
          onCloseSplitLeaf={(gid, lid) => closeSplitPane(gid, lid)}
          isVisible={isVisible}
          theme={theme}
          fontSize={fontSize}
          fontFamily={fontFamily}
          onAddTerminal={(slotIdx, direct) => {
            if (direct) {
              handleAddTerminal(slotIdx);
            } else {
              openSpawnPanel();
            }
          }}
          onPaneFocus={focusTab}
          projectId={project.id}
          initialSplitWeightsMap={splitWeightsMap}
          onSplitWeightsChange={handleSplitWeightsChange}
          shellBorderEnabled={shellBorderEnabled}
          shellBorderColor={shellBorderColor}
          shellBorderWidth={shellBorderWidth}
          renderCustomPane={(tab, visible) => {
            if (tab.type === 'plugin' && tab.pluginId) {
              return (
                <UiPluginHost
                  pluginId={tab.pluginId}
                  pluginScope={tab.pluginScope}
                  pluginProjectId={tab.pluginProjectId}
                  projectRoot={project.root_path}
                  theme={theme}
                  active={visible}
                  onFocus={() => focusTab(tab.id)}
                  onTitleChange={(nextTitle) => {
                    setTabs(prev => prev.map(tItem => (
                      tItem.id === tab.id && tItem.title !== nextTitle
                        ? { ...tItem, title: nextTitle }
                        : tItem
                    )));
                  }}
                  onOpenEditorFile={(absPath) => {
                    const parts = absPath.replace(/\\/g, '/').split('/');
                    const name = parts[parts.length - 1] || absPath;
                    handleOpenFile({ name, path: absPath, is_dir: false, size: 0 }, project.root_path);
                  }}
                />
              );
            }
            if (tab.type === 'model-config') {
              return (
                <AgentManagementPage
                  embedded
                  active={visible}
                  theme={theme}
                  onOpenTerminal={(cmd) => handleAddRawTerminal(false, cmd)}
                />
              );
            }
            if (tab.type === 'agents-skills') {
              return (
                <ProjectContextPanel
                  key={project.id}
                  project={project}
                  active={visible}
                  theme={theme || 'gray'}
                />
              );
            }
            if (tab.type === 'files') {
              return (
                <div data-testid="split-files-pane" style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0, width: '100%', overflow: 'hidden', backgroundColor: 'transparent', padding: '6px 10px', boxSizing: 'border-box', gap: '8px' }}>
                  <span style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--text-primary)', flexShrink: 0 }}>
                    {t('proj.explorer.title')}
                  </span>
                  <GitStatusBar projectPath={project.root_path} active={visible} />
                  {renderFileExplorer((file) => { void data.handleFileDoubleClick(file, tab.id); }, true)}
                </div>
              );
            }
            if (tab.type === 'editor' && tab.filePath) {
              return (
                <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, minHeight: 0, width: '100%', height: '100%', overflow: 'hidden' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 10px', flexShrink: 0, backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)', fontSize: '0.78rem' }}>
                    <button
                      type="button"
                      data-testid={`back-to-files-${tab.id}`}
                      onClick={() => { void returnToFiles(tab.id); }}
                      style={{
                        border: 'none',
                        borderRadius: '4px',
                        padding: '3px 8px',
                        cursor: 'pointer',
                        flexShrink: 0,
                        backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.06))',
                        color: 'var(--text-primary)',
                        fontSize: '0.76rem',
                      }}
                    >
                      {t('proj.editor.backToFiles')}
                    </button>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }} title={tab.filePath}>
                      {tab.filePath}
                    </span>
                  </div>
                  <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <Suspense fallback={<EditorPlaceholder />}>
                      <FileEditor
                        filePath={tab.filePath}
                        active={visible}
                        onContentDirtyChange={(dirty) => updateTabDirty(tab.id, dirty)}
                        theme={theme}
                        refreshKey={tab.refreshKey}
                      />
                    </Suspense>
                  </div>
                </div>
              );
            }
            return null;
          }}
        />

        {tabs.map(tab => {
          if (tab.type !== 'editor' || !tab.filePath || groupTabIds.has(tab.id)) return null;
          const isTabVisible = !activeGroup && !showGrid && tab.id === activeTabId;
          return (
            <div key={tab.id} data-testid={`standalone-editor-${tab.id}`} style={{ display: isTabVisible ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%', height: '100%', boxSizing: 'border-box' }}>
              <Suspense fallback={<EditorPlaceholder />}>
                <FileEditor
                  filePath={tab.filePath}
                  active={isVisible && isTabVisible}
                  onContentDirtyChange={(dirty) => updateTabDirty(tab.id, dirty)}
                  theme={theme}
                  refreshKey={tab.refreshKey}
                />
              </Suspense>
            </div>
          );
        })}
      </div>

      {/* 模板右键上下文菜单 */}
      {data.templateContextMenu && (
        <div
          onClick={data.handleCloseTemplateContextMenu}
          onContextMenu={(e) => {
            e.preventDefault();
            data.handleCloseTemplateContextMenu();
          }}
          style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
        >
          <div
            data-template-context-menu
            tabIndex={-1}
            style={{
              position: 'fixed',
              top: data.templateContextMenu.y,
              left: data.templateContextMenu.x,
              backgroundColor: 'var(--bg-card, #18181b)',
              border: '1px solid var(--border-mid, #3f3f46)',
              borderRadius: 'var(--radius-sm, 6px)',
              boxShadow: '0 8px 24px rgba(0,0,0,0.5)',
              zIndex: 9999,
              minWidth: '130px',
              padding: '4px',
              display: 'flex',
              flexDirection: 'column',
              gap: '2px',
            }}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <button
              onClick={() => data.handleOpenEditTemplate(data.templateContextMenu!.tpl)}
              className="btn btn-ghost"
              style={{
                padding: '6px 10px',
                fontSize: '0.85rem',
                textAlign: 'left',
                display: 'flex',
                alignItems: 'center',
                width: '100%',
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
              }}
            >
              <span>{t('proj.tplMenu.edit')}</span>
            </button>
            <button
              onClick={() => data.handleDuplicateTemplate(data.templateContextMenu!.tpl)}
              className="btn btn-ghost"
              style={{
                padding: '6px 10px',
                fontSize: '0.85rem',
                textAlign: 'left',
                display: 'flex',
                alignItems: 'center',
                width: '100%',
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
              }}
            >
              <span>{t('proj.tplMenu.duplicate')}</span>
            </button>
            {/* 颜色标记快捷选择 */}
            <div
              style={{
                margin: '4px 0 0',
                padding: '6px 8px 4px',
              }}
            >
              <div style={{ fontSize: '0.72rem', color: 'var(--text-tertiary, #71717a)', marginBottom: '5px' }}>
                {t('proj.tplMenu.tagColor')}
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(6, 18px)',
                  gap: '5px',
                  alignItems: 'center',
                }}
              >
                {TEMPLATE_PRESET_COLORS.map((c) => {
                  const isActive = data.templateContextMenu!.tpl.color === c;
                  return (
                    <button
                      key={c}
                      type="button"
                      title={c}
                      onClick={() => data.handleSetTemplateColor(data.templateContextMenu!.tpl, c)}
                      style={{
                        width: '18px',
                        height: '18px',
                        borderRadius: '50%',
                        backgroundColor: c,
                        border: isActive ? '2px solid #ffffff' : '1.5px solid rgba(255,255,255,0.15)',
                        boxShadow: isActive ? `0 0 0 1px ${c}, 0 0 6px ${c}88` : 'none',
                        cursor: 'pointer',
                        padding: 0,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        transform: isActive ? 'scale(1.1)' : 'none',
                        transition: 'transform 0.15s ease, box-shadow 0.15s ease',
                      }}
                    >
                      {isActive && (
                        <span style={{ color: '#fff', fontSize: '9px', fontWeight: 800, lineHeight: 1 }}>
                          ✓
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              {data.templateContextMenu!.tpl.color && (
                <button
                  type="button"
                  onClick={() => data.handleSetTemplateColor(data.templateContextMenu!.tpl, null)}
                  className="btn btn-ghost"
                  style={{
                    width: '100%',
                    marginTop: '6px',
                    padding: '3px 0',
                    fontSize: '0.72rem',
                    color: 'var(--text-secondary, #a1a1aa)',
                    textAlign: 'center',
                    borderRadius: '3px',
                    border: '1px solid var(--border-subtle, #27272a)',
                    cursor: 'pointer',
                  }}
                >
                  {t('proj.tplMenu.clearColor')}
                </button>
              )}
            </div>
            <button
              onClick={() => data.handleDeleteTemplate(data.templateContextMenu!.tpl)}
              className="btn btn-ghost"
              style={{
                padding: '6px 10px',
                fontSize: '0.85rem',
                textAlign: 'left',
                display: 'flex',
                alignItems: 'center',
                width: '100%',
                borderRadius: '4px',
                border: 'none',
                cursor: 'pointer',
                color: 'var(--color-danger, #ef4444)',
              }}
            >
              <span>{t('proj.tplMenu.delete')}</span>
            </button>
          </div>
        </div>
      )}

      {/* 模板创建/编辑弹窗 */}
      {data.showEditTemplateModal && (
        <TemplateModal
          template={data.editingTemplate ?? undefined}
          tools={data.cliTools}
          onSave={data.handleSaveTemplate}
          onClose={() => {
            data.setShowEditTemplateModal(false);
            data.setEditingTemplate(null);
          }}
        />
      )}
    </div>
  );
}
