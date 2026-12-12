import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import WindowControlButtons from '../components/WindowControlButtons';
import { useTabs } from '../hooks/useTabs';
import { useWorkspaceData } from '../hooks/useWorkspaceData';
import { TerminalPanel } from '../components/TerminalPanel';
import { LayoutSelector } from '../components/LayoutSelector';
import { FileExplorerPanel } from '../components/FileExplorerPanel';
import { GitStatusBar } from '../components/GitStatusBar';
import { useToast } from '../ToastContext';
import { useI18n } from '../I18nContext';
import { TemplateModal } from './TemplatesPage';
import { AgentManagementPage } from './AgentManagementPage';
import { AgentIcon } from '../components/AgentIcon';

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
import { clearProjectTerminals, deleteProjectAgentHistory, getProjectAgentHistory, getProjectLayout, getProjectTerminals, getRestoreTerminals, pollAgentState, saveProjectAgentHistory, saveProjectLayout, saveProjectTerminals } from '../api';
import { buildAgyResumeArgs, buildMcodeResumeArgs, buildOpencodeResumeArgs, buildZcodeResumeArgs, detectAgentTypeFromText, isUuidFormat, type AgentType } from '../utils';
import { syncProjectShells, useProjectCompositeStates } from '../hooks/useProjectCompositeStates';
import type { CompositeState } from '../hooks/useProjectCompositeStates';
import type { Project, AgentStateInfo, PersistedTerminal, AgentHistoryEntry } from '../types';
import type { ConsoleTab, GridLayout } from '../hooks/useTabs';
import { gridCellCount } from '../hooks/useTabs';
const FileEditor = React.lazy(() => import('../components/FileEditor').then(m => ({ default: m.FileEditor })));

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
		terminals, showGrid, terminalSlots, handleAddRawTerminal, handleCloseTerminal,
		handleOpenFile, updateTabDirty, removeTabById, moveTab, addTab,
	} = tabsState;
	const isAgentTerminal = useCallback((t: { isOpencode?: boolean; title?: string; command?: string; initialCommand?: string; args?: string[]; opencodeSessionId?: string }) => {
		if (t.isOpencode) return true;
		if (t.opencodeSessionId) return true;
		const str = `${t.title || ''} ${t.command || ''} ${t.initialCommand || ''} ${(t.args || []).join(' ')}`.toLowerCase();
		return str.includes('opencode') || str.includes('mcode') || str.includes('minimax') || str.includes('agy') || str.includes('antigravity') || str.includes('zcode');
	}, []);

	const [agentStateMap, setAgentStateMap] = useState<Record<string, AgentStateInfo>>({});
	const agentStateMapRef = useRef(agentStateMap);
	useEffect(() => {
		agentStateMapRef.current = agentStateMap;
	}, [agentStateMap]);

	const getTerminalAgentType = useCallback((t: ConsoleTab): AgentType | undefined => {
		const sessionId = t.opencodeSessionId || agentStateMapRef.current[t.id]?.session_id;
		if (sessionId && sessionId.startsWith('mvs_')) return 'mcode';
		if (sessionId && (sessionId.startsWith('ses_') || sessionId.startsWith('session_'))) return 'opencode';
		// zcode 会话 ID 为 sess_<uuid> 前缀
		if (sessionId && sessionId.startsWith('sess_')) return 'zcode';
		// agy 会话 ID 为 36 位的标准 UUID 格式
		if (sessionId && isUuidFormat(sessionId)) return 'agy';

		const str = `${t.title || ''} ${t.command || ''} ${t.initialCommand || ''} ${(t.args || []).join(' ')}`;
		return detectAgentTypeFromText(str);
	}, []);

	const opencodeTerms = useMemo(() => terminals.filter(t => isAgentTerminal(t)), [terminals, isAgentTerminal]);
const [pendingGridMode, setPendingGridMode] = useState<GridLayout | null>(null);
const [dragTabId, setDragTabId] = useState<string | null>(null);
const [pendingRestoreTerminals, setPendingRestoreTerminals] = useState<PersistedTerminal[] | null>(null);
const [pendingRestoreLayout, setPendingRestoreLayout] = useState<GridLayout | null>(null);
const [restoreReady, setRestoreReady] = useState(false);
const gridCount = layoutMode ? gridCellCount(layoutMode) : 0;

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

const performRestore = useCallback((list: PersistedTerminal[], layout: GridLayout | null = null, notify = true) => {
  if (!list || list.length === 0) return;
  const newTabs: ConsoleTab[] = [];
  for (const p of list) {
    const newId = crypto.randomUUID();
    let args = p.args ? [...p.args] : undefined;
    let initialCommand = p.initial_command;
    const command = p.command;
    const sessionId = p.opencode_session_id;
    const isAgent = Boolean(
      p.is_opencode ||
      (sessionId != null && sessionId.length > 0) ||
      (p.title && (p.title.toLowerCase().includes('mcode') || p.title.toLowerCase().includes('opencode') || p.title.toLowerCase().includes('minimax') || p.title.toLowerCase().includes('agy') || p.title.toLowerCase().includes('antigravity') || p.title.toLowerCase().includes('zcode'))) ||
      (initialCommand && (initialCommand.toLowerCase().includes('mcode') || initialCommand.toLowerCase().includes('opencode') || initialCommand.toLowerCase().includes('minimax') || initialCommand.toLowerCase().includes('agy') || initialCommand.toLowerCase().includes('antigravity') || initialCommand.toLowerCase().includes('zcode')))
    );

    if (isAgent) {
      const isAgy = (sessionId && isUuidFormat(sessionId)) ||
        (p.title && (p.title.toLowerCase().includes('agy') || p.title.toLowerCase().includes('antigravity'))) ||
        (command && (command.toLowerCase().includes('agy') || command.toLowerCase().includes('antigravity'))) ||
        (initialCommand && (initialCommand.toLowerCase().includes('agy') || initialCommand.toLowerCase().includes('antigravity')));

      const isZcode = !isAgy && ((sessionId && sessionId.startsWith('sess_')) ||
        (p.title && p.title.toLowerCase().includes('zcode')) ||
        (command && command.toLowerCase().includes('zcode')) ||
        (initialCommand && initialCommand.toLowerCase().includes('zcode')));

      const isMcode = !isAgy && !isZcode && ((sessionId && sessionId.startsWith('mvs_')) ||
        (p.title && (p.title.toLowerCase().includes('mcode') || p.title.toLowerCase().includes('minimax'))) ||
        (command && (command.toLowerCase().includes('mcode') || command.toLowerCase().includes('minimax'))) ||
        (initialCommand && (initialCommand.toLowerCase().includes('mcode') || initialCommand.toLowerCase().includes('minimax'))));

      if (isAgy) {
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
      opencodeSessionId: sessionId,
      initialCommand,
    });
  }
  setTabs(prev => {
    const hasExistingTerminals = prev.some(t => t.type === 'terminal');
    if (hasExistingTerminals) {
      return prev;
    }
    return [...prev, ...newTabs];
  });
  if (newTabs.length > 0) {
    setActiveTabId(newTabs[0].id);
  }
  if (layout) {
    const initialSlots: (string | null)[] = Array.from({ length: gridCellCount(layout) }, (_, i) => newTabs[i]?.id ?? null);
    setLayoutMode(layout, initialSlots);
  }
  if (notify) {
    toast.success(t('proj.restore.toast.success', { count: newTabs.length }));
  }
  setPendingRestoreTerminals(null);
  setPendingRestoreLayout(null);
}, [setTabs, setActiveTabId, setLayoutMode, toast, t]);

const performRestoreRef = React.useRef(performRestore);
useEffect(() => {
  performRestoreRef.current = performRestore;
}, [performRestore]);

useEffect(() => {
  let isCancelled = false;

  Promise.all([
    getProjectTerminals(project.id),
    getProjectLayout(project.id).catch(() => null),
    getRestoreTerminals().catch(() => true),
  ]).then(([saved, savedLayout, autoRestore]) => {
    if (isCancelled) return;
    if (!saved || saved.length === 0) {
      setRestoreReady(true);
      return;
    }
    const layout = (savedLayout as GridLayout | null) || null;
    if (autoRestore) {
      performRestoreRef.current(saved, layout, false);
      setRestoreReady(true);
    } else {
      setPendingRestoreTerminals(saved);
      setPendingRestoreLayout(layout);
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
    performRestore(pendingRestoreTerminals, pendingRestoreLayout, true);
  }
}, [pendingRestoreTerminals, pendingRestoreLayout, performRestore]);

const handleDismissRestore = useCallback(() => {
  clearProjectTerminals(project.id).catch((e) => console.error('Failed to clear terminals:', e));
  setPendingRestoreTerminals(null);
  setPendingRestoreLayout(null);
}, [project.id]);

const lastSavedJsonRef = useRef<string>('');

// Auto-save terminals to current.json when tabs, agent sessions or layout change
useEffect(() => {
  if (!restoreReady || pendingRestoreTerminals !== null) return;

  const timer = setTimeout(() => {
    const list: PersistedTerminal[] = terminals.map(t => {
      const isAgent = isAgentTerminal(t);
      const agentSessionId = isAgent
        ? (agentStateMap[t.id]?.session_id || t.opencodeSessionId || undefined)
        : undefined;

      let initCmd = t.initialCommand;
      if (isAgent && !t.command) {
        const isAgy = (agentSessionId && isUuidFormat(agentSessionId)) ||
          (t.title && (t.title.toLowerCase().includes('agy') || t.title.toLowerCase().includes('antigravity'))) ||
          (initCmd && (initCmd.toLowerCase().includes('agy') || initCmd.toLowerCase().includes('antigravity')));

        const isZcode = !isAgy && ((agentSessionId && agentSessionId.startsWith('sess_')) ||
          (t.title && t.title.toLowerCase().includes('zcode')) ||
          (initCmd && initCmd.toLowerCase().includes('zcode')));

        const isMcode = !isAgy && !isZcode && ((agentSessionId && agentSessionId.startsWith('mvs_')) ||
          (t.title && (t.title.toLowerCase().includes('mcode') || t.title.toLowerCase().includes('minimax'))) ||
          (initCmd && (initCmd.toLowerCase().includes('mcode') || initCmd.toLowerCase().includes('minimax'))));

        if (agentSessionId) {
          if (isAgy) {
            initCmd = `agy --conversation ${agentSessionId}`;
          } else if (isZcode) {
            initCmd = `zcode --resume ${agentSessionId}`;
          } else if (isMcode) {
            initCmd = `mcode --session ${agentSessionId}`;
          } else {
            initCmd = `opencode -s ${agentSessionId}`;
          }
        } else if (!initCmd) {
          if (isAgy) {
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

      return {
        id: t.id,
        title: t.title,
        cwd: t.cwd,
        command: t.command,
        args: t.args,
        env: t.env,
        is_opencode: isAgent,
        opencode_session_id: agentSessionId,
        initial_command: initCmd,
      };
    });

    const currentSnapshot = JSON.stringify({ list, layoutMode });
    if (lastSavedJsonRef.current === currentSnapshot) {
      return;
    }
    lastSavedJsonRef.current = currentSnapshot;

    saveProjectTerminals(project.id, list).catch((e) => {
      console.error('Failed to save project terminals:', e);
    });
    saveProjectLayout(project.id, layoutMode).catch((e) => {
      console.error('Failed to save project layout:', e);
    });
  }, 1000);
  return () => clearTimeout(timer);
}, [restoreReady, terminals, agentStateMap, project.id, pendingRestoreTerminals, layoutMode, isAgentTerminal]);

const handleAddTerminal = useCallback((targetSlotIndex?: number) => {
  const isFull = layoutMode ? (terminalSlots.length === gridCount && terminalSlots.every(id => id !== null && terminals.some(t => t.id === id))) : false;
  if (showGrid && layoutMode && (targetSlotIndex !== undefined || !isFull)) {
    handleAddRawTerminal(true, undefined, targetSlotIndex);
    return;
  }
  if (showGrid && layoutMode) setPendingGridMode(layoutMode);
  handleAddRawTerminal(false, undefined, targetSlotIndex);
}, [showGrid, layoutMode, gridCount, terminalSlots, terminals, handleAddRawTerminal, setPendingGridMode]);

const handleAddModelConfig = useCallback(() => {
  const existingTab = tabs.find(t => t.type === 'model-config');
  if (existingTab) {
    if (showGrid && layoutMode) setPendingGridMode(layoutMode);
    setLayoutMode(null);
    setActiveTabId(existingTab.id);
    return;
  }
  const tabId = crypto.randomUUID();
  const newTab = {
    id: tabId,
    title: t('proj.tab.modelConfig'),
    type: 'model-config' as const,
    cwd: project.root_path
  };
  if (showGrid && layoutMode) setPendingGridMode(layoutMode);
  setLayoutMode(null);
  addTab(newTab);
  setActiveTabId(tabId);
}, [tabs, showGrid, layoutMode, setPendingGridMode, setLayoutMode, addTab, setActiveTabId, project.root_path, t]);

const handleAddAgentsSkills = useCallback(() => {
  const existingTab = tabs.find(t => t.type === 'agents-skills');
  if (existingTab) {
    if (showGrid && layoutMode) setPendingGridMode(layoutMode);
    setLayoutMode(null);
    setActiveTabId(existingTab.id);
    return;
  }
  const tabId = crypto.randomUUID();
  const newTab = {
    id: tabId,
    title: t('proj.tab.skills'),
    type: 'agents-skills' as const,
    cwd: project.root_path
  };
  if (showGrid && layoutMode) setPendingGridMode(layoutMode);
  setLayoutMode(null);
  addTab(newTab);
  setActiveTabId(tabId);
}, [tabs, showGrid, layoutMode, setPendingGridMode, setLayoutMode, addTab, setActiveTabId, project.root_path, t]);
const openSpawnPanel = (targetSlotIndex?: number) => window.dispatchEvent(new CustomEvent("loom-open-spawn", { detail: { targetSlotIndex } }));

const maybeRestoreGrid = useCallback((closedId: string, nextActive: string | null) => {
  if (nextActive === null || layoutMode !== null || !pendingGridMode) return;
  const remaining = terminals.filter(t => t.id !== closedId);
  const idx = remaining.findIndex(t => t.id === nextActive);
  if (idx >= 0 && idx < gridCellCount(pendingGridMode)) {
    setLayoutMode(pendingGridMode);
    setPendingGridMode(null);
  }
}, [layoutMode, pendingGridMode, terminals, setLayoutMode, setPendingGridMode]);
const handleRestoreGrid = useCallback(() => {
  if (!pendingGridMode) return;
  const targetMode = pendingGridMode;
  setPendingGridMode(null);
  setLayoutMode(targetMode);
  if (terminals.length > 0 && !terminals.some(t => t.id === activeTabId)) {
    setActiveTabId(terminals[0].id);
  }
}, [pendingGridMode, terminals, activeTabId, setActiveTabId, setLayoutMode, setPendingGridMode]);
const closeTerminalTab = useCallback(async (id: string, e: React.MouseEvent) => {
  const next = await handleCloseTerminal(id, e);
  if (next !== null) maybeRestoreGrid(id, next);
}, [handleCloseTerminal, maybeRestoreGrid]);
const closeActiveByShortcut = useCallback(() => {
  const next = removeTabById(activeTabId);
  if (next !== null) maybeRestoreGrid(activeTabId, next);
}, [removeTabById, activeTabId, maybeRestoreGrid]);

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
              if (existing && existing.state === info.state && existing.session_id === info.session_id) {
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
                const resolvedAgentType = getTerminalAgentType(term) || 'mcode';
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
		removeTabById: tabsState.removeTabById,
	});

	const cliToolById = useMemo(
		() => new Map((data.cliTools || []).map((item) => [item.id, item])),
		[data.cliTools]
	);

	const loadSkillsAndDocs = data.loadSkillsAndDocs;
	const isActiveSkillsTab = tabs.find(t => t.id === activeTabId)?.type === 'agents-skills';

	useEffect(() => {
		if (isActiveSkillsTab) {
			loadSkillsAndDocs();
		}
	}, [isActiveSkillsTab, loadSkillsAndDocs]);

	useEffect(() => {
		if (!isVisible) return;
		const handler = (e: Event) => {
			const detail = (e as CustomEvent).detail;
			if (e.type === "loom-new-blank-terminal") {
				handleAddTerminal(detail?.targetSlotIndex);
				return;
			}
			if (e.type === "loom-open-model-config") {
				handleAddModelConfig();
				return;
			}
			if (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.cmd) {
				handleAddRawTerminal(false, detail.cmd, detail.targetSlotIndex);
				return;
			}
			if (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.id) {
				data.handleRunTemplate(detail);
				return;
			}
			if (detail === "ctrl-tab") {
				const idx = tabs.findIndex(t => t.id === activeTabId);
				const next = (idx + 1) % tabs.length;
				if (showGrid && layoutMode) setPendingGridMode(layoutMode);
				setLayoutMode(null);
				setActiveTabId(tabs[next].id);
			} else if (detail === "ctrl-w") {
				const activeTab = tabs.find(t => t.id === activeTabId);
				if (activeTab?.type !== "overview") {
					setAgentStateMap(prev => {
						if (!(activeTabId in prev)) return prev;
						const n = { ...prev };
						delete n[activeTabId];
						return n;
					});
					closeActiveByShortcut();
				}
			}
		};
		window.addEventListener("loom-shortcut", handler);
		window.addEventListener("loom-run-template", handler);
		window.addEventListener("loom-open-terminal-cmd", handler);
		window.addEventListener("loom-new-blank-terminal", handler);
		window.addEventListener("loom-open-model-config", handler);
		return () => {
			window.removeEventListener("loom-shortcut", handler);
			window.removeEventListener("loom-run-template", handler);
			window.removeEventListener("loom-open-terminal-cmd", handler);
			window.removeEventListener("loom-new-blank-terminal", handler);
			window.removeEventListener("loom-open-model-config", handler);
		};
	}, [tabs, activeTabId, setActiveTabId, setLayoutMode, removeTabById, data, isVisible, showGrid, layoutMode, project.id, closeActiveByShortcut, handleAddRawTerminal, handleAddTerminal, handleAddModelConfig]);

	return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
      <div data-tauri-drag-region style={{
        display: 'flex', alignItems: 'stretch', justifyContent: 'space-between',
        padding: '0px', gap: '0px', height: '30px', minHeight: '30px'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0px', alignSelf: 'stretch', marginRight: '2px' }}>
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
                marginRight: '2px',
                borderRadius: 'var(--radius-sm, 6px)',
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
              onClick={() => { if (showGrid && layoutMode) setPendingGridMode(layoutMode); setLayoutMode(null); setActiveTabId(tab.id); }}
              className={`workspace-tab-item ${tab.id === activeTabId && !showGrid ? 'active' : ''}`}
              style={{
                gap: '6px', padding: '4px 4px', cursor: 'pointer', marginRight: '2px',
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
          <LayoutSelector
            layoutMode={layoutMode}
            pendingLayout={pendingGridMode}
            onRestorePending={handleRestoreGrid}
            projectId={project.id}
            onSelect={(l) => { setPendingGridMode(null); setLayoutMode(l); }}
          />
        </div>
        <div data-tauri-drag-region onWheel={(e) => { e.currentTarget.scrollLeft += e.deltaY; }}
          style={{ display: 'flex', alignItems: 'center', gap: '2px', overflowX: 'auto', flex: 1, scrollbarWidth: 'none', msOverflowStyle: 'none' }} className="titlebar-tabs-scroll"
        >
          <button
            onClick={() => openSpawnPanel()}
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
          {tabs.filter(tab => tab.id !== 'overview').map(tab => {
            const isTabInGrid = showGrid && tab.type === 'terminal' && terminalSlots.includes(tab.id);
            const isActive = showGrid ? isTabInGrid : tab.id === activeTabId;
            return (
              <div key={tab.id}
                draggable={true}
                onDragStart={(e) => { setDragTabId(tab.id); e.dataTransfer.effectAllowed = 'move'; }}
                onDragEnd={() => { setDragTabId(null); }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (!dragTabId || dragTabId === tab.id) return;
                  const rect = e.currentTarget.getBoundingClientRect();
                  moveTab(dragTabId, tab.id, e.clientX > rect.left + rect.width / 2);
                }}
                onDrop={(e) => { e.preventDefault(); setDragTabId(null); }}
                onClick={() => {
                  if (showGrid && tab.type === 'terminal' && terminalSlots.includes(tab.id)) return;
                  if (showGrid && layoutMode) {
                    setPendingGridMode(layoutMode);
                    setLayoutMode(null);
                    setActiveTabId(tab.id);
                    return;
                  }
                  if (pendingGridMode && tab.type === 'terminal' && terminals.findIndex(t => t.id === tab.id) < gridCellCount(pendingGridMode)) {
                    setLayoutMode(pendingGridMode);
                    setPendingGridMode(null);
                  }
                  setActiveTabId(tab.id);
                }}
                className={`workspace-tab-item ${isActive ? 'active' : ''}`}
                style={{
                  gap: '0px', padding: '4px 4px',
                  opacity: dragTabId === tab.id ? 0.35 : 1,
                  cursor: 'grab',
                }}>
                {tab.type === 'editor' && <span style={{ fontSize: '0.8rem', opacity: 0.8 }}>📄</span>}
                {tab.type === 'terminal' && isAgentTerminal(tab) && (
                  <span
                    className={`agent-status-dot ${agentStateMap[tab.id]?.state || 'waiting'}`}
                    title={t(`agent.status.${agentStateMap[tab.id]?.state || 'waiting'}`)}
                    style={{ marginRight: '4px' }}
                  />
                )}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-block', lineHeight: 1.3, transform: 'translateY(-0.06em)', minWidth: tab.type === 'terminal' ? '24px' : 0, maxWidth: tab.type === 'editor' ? '60px' : 'none' }}>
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
        <div style={{ flexGrow: 1, minHeight: 0, display: activeTabId === 'overview' && !showGrid ? 'flex' : 'none', flexDirection: 'row', gap: '24px', padding: '12px 24px', position: 'relative', overflow: 'hidden' }}>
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
                    onClick={handleAddModelConfig}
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
              <GitStatusBar projectPath={project.root_path} active={isVisible && activeTabId === 'overview' && !showGrid} />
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
                onFileDoubleClick={data.handleFileDoubleClick}
                onContextMenu={data.handleContextMenu}
                onCloseContextMenu={data.handleCloseContextMenu}
                onOpenInManager={data.handleOpenInManager}
                onDeleteFile={data.handleDeleteFile}
              />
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
                      const isAgy = entry.agent_type === 'agy' || isUuidFormat(entry.session_id);
                      const isZcode = !isAgy && (entry.agent_type === 'zcode' || entry.session_id.startsWith('sess_'));
                      const isMcode = !isAgy && !isZcode && (entry.agent_type === 'mcode' || entry.session_id.startsWith('mvs_'));
                      const isRealTitle = !!(entry.session_title && !entry.session_title.startsWith('New session - '));
                      const displayTitle = isRealTitle ? entry.session_title! : (entry.title || entry.session_id);
                      return (
                        <button
                          key={entry.session_id}
                          onClick={() => {
                            const newId = crypto.randomUUID();
                            const isEntryAgy = entry.agent_type === 'agy' || isUuidFormat(entry.session_id);
                            const isEntryZcode = !isEntryAgy && (entry.agent_type === 'zcode' || entry.session_id.startsWith('sess_'));
                            const isEntryMcode = !isEntryAgy && !isEntryZcode && (entry.agent_type === 'mcode' || entry.session_id.startsWith('mvs_'));
                            let command = entry.command;
                            let args = entry.args ? [...entry.args] : undefined;
                            let initialCommand: string | undefined = undefined;
                            const sessionId = entry.session_id;

                            // 优先从历史 entry 中恢复环境变量；若 entry 无 env（旧数据），则从当前模板/工具中匹配继承环境变量
                            let customEnvs: Record<string, string> | undefined = entry.env ? { ...entry.env } : undefined;
                            if (!customEnvs || Object.keys(customEnvs).length === 0) {
                              const matchingTpl = data.templates.find(t => {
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

                            if (isEntryAgy) {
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

                            if (showGrid && layoutMode) setPendingGridMode(layoutMode);
                            setLayoutMode(null);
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
                          <AgentIcon command={isAgy ? 'agy' : isZcode ? 'zcode' : isMcode ? 'mcode' : 'opencode'} name={entry.title} size={18} />
                          <span style={{ flex: 1, minWidth: 0 }}>
                            <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500, color: 'var(--text-primary)' }}>
                              {displayTitle}
                            </span>
                            <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-tertiary)', marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {isAgy ? 'agy' : isZcode ? 'zcode' : isMcode ? 'mcode' : 'opencode'} · {entry.title} · {timeAgo}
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

        {(() => {
          const modelConfigTab = tabs.find(t => t.type === 'model-config');
          if (!modelConfigTab) return null;
          const isModelConfigActive = activeTabId === modelConfigTab.id && !showGrid;
          return (
            <div style={{ flexGrow: 1, minHeight: 0, display: isModelConfigActive ? 'flex' : 'none', flexDirection: 'column', overflow: 'hidden' }}>
              <AgentManagementPage
                embedded
                active={isVisible && isModelConfigActive}
                theme={theme}
                onOpenTerminal={(cmd) => handleAddRawTerminal(false, cmd)}
              />
            </div>
          );
        })()}

        {tabs.find(t => t.id === activeTabId)?.type === 'agents-skills' && !showGrid && (
          <div style={{ flexGrow: 1, minHeight: 0, display: 'flex', flexDirection: 'row', gap: '24px', padding: '12px 24px', overflow: 'hidden' }}>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '16px', paddingTop: '2px', overflow: 'hidden' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontSize: '1.0rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '8px' }}>🔌 {t('proj.skills.panelTitle')}</h3>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <button onClick={() => data.loadSkillsAndDocs()} style={{ display: 'inline-flex', alignItems: 'center', lineHeight: 1, padding: '4px 10px', fontSize: '0.82rem', borderRadius: 'var(--radius-sm, 4px)', cursor: 'pointer', backgroundColor: 'var(--bg-elevated, #18181b)', border: '1px solid var(--border-subtle, #27272a)', color: 'var(--text-primary, #fff)', fontWeight: 500 }}>
                    ↻ {t('proj.common.refresh')}
                  </button>
                  <button onClick={data.handleOpenImportSkillModal} style={{ display: 'inline-flex', alignItems: 'center', lineHeight: 1, padding: '4px 10px', fontSize: '0.82rem', borderRadius: 'var(--radius-sm, 4px)', cursor: 'pointer', backgroundColor: 'var(--bg-elevated, #18181b)', border: '1px solid var(--border-subtle, #27272a)', color: 'var(--text-primary, #fff)', fontWeight: 500 }}>
                    {t('proj.common.importGlobal')}
                  </button>
                </div>
              </div>
              <div style={{ flex: 1, overflowY: 'auto', backgroundColor: 'var(--bg-card-inner, rgba(255,255,255,0.03))', borderRadius: 'var(--radius-md, 14px)', border: '1px solid var(--border-subtle, #27272a)', boxShadow: 'var(--shadow-card-inset)', padding: '12px' }}>
                {data.loadingSkills ? (
                  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', color: 'var(--text-secondary)' }}>{t('proj.skills.loading')}</div>
                ) : data.skills.length === 0 ? (
                  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', color: 'var(--text-tertiary)', fontSize: '0.9rem', fontStyle: 'italic' }}>{t('proj.skills.empty')}</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    {data.skills.map(skill => (
                      <div key={skill.name} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px', backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.02))', border: '1px solid var(--border-subtle, #27272a)', borderRadius: 'var(--radius-sm, 8px)' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1, minWidth: 0, paddingRight: '12px' }}>
                          <span style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text-primary)' }}>{skill.name}</span>
                          <span style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }} title={skill.skill_path}>{t('proj.skills.path', { path: skill.skill_path })}</span>
                          <span style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>{t('proj.skills.source', { source: skill.source })}</span>
                        </div>
                        <label className="switch" style={{ display: 'inline-block', position: 'relative', width: '40px', height: '20px' }}>
                          <input type="checkbox" checked={skill.enabled} onChange={(e) => data.handleToggleSkill(skill.name, e.target.checked)} style={{ opacity: 0, width: 0, height: 0 }} />
                          <span style={{ position: 'absolute', cursor: 'pointer', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: skill.enabled ? 'var(--accent-emerald, #10b981)' : '#3f3f46', borderRadius: '20px', transition: '0.4s' }}>
                            <span style={{ position: 'absolute', content: '""', height: '14px', width: '14px', left: skill.enabled ? '22px' : '4px', bottom: '3px', backgroundColor: '#fff', borderRadius: '50%', transition: '0.4s' }} />
                          </span>
                        </label>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '16px', paddingTop: '2px', overflow: 'hidden' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0, fontSize: '1.0rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '8px' }}>📝 {t('proj.docs.panelTitle')}</h3>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button onClick={data.handleOpenImportDocModal} style={{ display: 'inline-flex', alignItems: 'center', lineHeight: 1, padding: '4px 10px', fontSize: '0.82rem', borderRadius: 'var(--radius-sm, 4px)', cursor: 'pointer', backgroundColor: 'var(--bg-elevated, #18181b)', border: '1px solid var(--border-subtle, #27272a)', color: 'var(--text-primary, #fff)', fontWeight: 500 }}>
                    {t('proj.common.importGlobal')}
                  </button>
                  <button onClick={data.handleOpenAddDocModal} style={{ display: 'inline-flex', alignItems: 'center', lineHeight: 1, padding: '4px 10px', fontSize: '0.82rem', borderRadius: 'var(--radius-sm, 4px)', cursor: 'pointer', backgroundColor: 'var(--bg-elevated, #18181b)', border: '1px solid var(--border-subtle, #27272a)', color: 'var(--text-primary, #fff)', fontWeight: 500 }}>
                    {t('proj.docs.newBtn')}
                  </button>
                </div>
              </div>
              <div style={{ flex: 1, overflowY: 'auto', backgroundColor: 'var(--bg-card-inner, rgba(255,255,255,0.03))', borderRadius: 'var(--radius-md, 14px)', border: '1px solid var(--border-subtle, #27272a)', boxShadow: 'var(--shadow-card-inset)' }}>
                {data.loadingDocs ? (
                  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', color: 'var(--text-secondary)' }}>{t('proj.docs.scanning')}</div>
                ) : data.agentDocs.length === 0 ? (
                  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', color: 'var(--text-tertiary)', fontSize: '0.9rem', fontStyle: 'italic' }}>{t('proj.docs.empty')}</div>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                    <thead>
                      <tr style={{ textAlign: 'left', color: 'var(--text-secondary)' }}>
                        <th style={{ padding: '10px 14px', fontWeight: 600 }}>{t('proj.docs.colName')}</th>
                        <th style={{ padding: '10px 14px', fontWeight: 600 }}>{t('proj.docs.colPath')}</th>
                        <th style={{ padding: '10px 14px', fontWeight: 600, width: '80px', textAlign: 'center' }}>{t('proj.docs.colAction')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.agentDocs.map(doc => (
                        <tr key={doc.absolute_path} onDoubleClick={() => handleOpenFile({ name: doc.file_name, path: doc.absolute_path, is_dir: false, size: 0 }, data.currentPath)}
                          style={{ cursor: 'pointer' }} className="file-row">
                          <td style={{ padding: '10px 14px', color: 'var(--text-primary)', fontWeight: 500 }}>📄 {doc.file_name}</td>
                          <td style={{ padding: '10px 14px', color: 'var(--text-tertiary)', fontFamily: 'monospace' }}>{doc.relative_path}</td>
                          <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                            <button onClick={(e) => { e.stopPropagation(); handleOpenFile({ name: doc.file_name, path: doc.absolute_path, is_dir: false, size: 0 }, data.currentPath); }}
                              style={{ padding: '2px 6px', fontSize: '0.75rem', borderRadius: '4px', border: '1px solid var(--border-subtle, #27272a)', backgroundColor: 'var(--bg-elevated, #18181b)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
                              {t('proj.docs.editBtn')}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        )}

        <TerminalPanel
          terminals={terminals}
          terminalSlots={terminalSlots}
          activeTabId={activeTabId}
          layoutMode={layoutMode}
          showGrid={showGrid}
          isVisible={isVisible}
          theme={theme}
          fontSize={fontSize}
          fontFamily={fontFamily}
          onAddTerminal={openSpawnPanel}
          onPaneFocus={setActiveTabId}
          projectId={project.id}
          shellBorderEnabled={shellBorderEnabled}
          shellBorderColor={shellBorderColor}
          shellBorderWidth={shellBorderWidth}
        />

        {tabs.map(tab => {
          if (tab.type !== 'editor' || !tab.filePath) return null;
          const isTabVisible = !showGrid && tab.id === activeTabId;
          return (
            <div key={tab.id} style={{ display: isTabVisible ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0, width: '100%', height: '100%', boxSizing: 'border-box' }}>
              <Suspense fallback={<EditorPlaceholder />}>
                <FileEditor
                  filePath={tab.filePath}
                  onContentDirtyChange={(dirty) => updateTabDirty(tab.id, dirty)}
                  theme={theme}
                  refreshKey={tab.refreshKey}
                />
              </Suspense>
            </div>
          );
        })}
      </div>

      {data.showAddDocModal && (
        <div className="modal-backdrop" style={{ position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', backgroundColor: 'rgba(0, 0, 0, 0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
          <div className="modal-content" style={{ backgroundColor: 'var(--bg-modal, #1c1917)', padding: '24px', borderRadius: 'var(--radius-md, 8px)', border: '1px solid var(--border-subtle, #27272a)', width: '90%', maxWidth: '400px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 600, color: 'var(--text-primary)' }}>{t('proj.docs.modalNewTitle')}</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{t('proj.docs.modalTypeLabel')}</label>
              <select value={data.newDocType} onChange={(e) => { const val = e.target.value; data.setNewDocType(val); if (val === 'claude') data.setNewDocPath('./CLAUDE.md'); else if (val === 'gemini') data.setNewDocPath('./gemini.md'); else if (val === 'agents') data.setNewDocPath('./AGENTS.md'); else if (val === 'agents_instructions') data.setNewDocPath('./agents_instructions.md'); }}
                style={{ backgroundColor: 'var(--bg-input, #09090b)', color: 'var(--text-primary, #fff)', border: '1px solid var(--border-subtle, #27272a)', borderRadius: 'var(--radius-sm, 6px)', padding: '8px 10px', fontSize: '0.85rem', outline: 'none' }}>
                <option value="claude">{t('proj.docs.presetClaude')}</option>
                <option value="gemini">{t('proj.docs.presetGemini')}</option>
                <option value="agents">{t('proj.docs.presetAgents')}</option>
                <option value="agents_instructions">{t('proj.docs.presetAgentsInst')}</option>
              </select>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{t('proj.docs.relPath')}</label>
              <input type="text" value={data.newDocPath} onChange={(e) => data.setNewDocPath(e.target.value)}
                style={{ backgroundColor: 'var(--bg-input, #09090b)', color: 'var(--text-primary, #fff)', border: '1px solid var(--border-subtle, #27272a)', borderRadius: 'var(--radius-sm, 6px)', padding: '8px 10px', fontSize: '0.85rem', outline: 'none' }} placeholder="./CLAUDE.md" />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
              <button onClick={() => data.setShowAddDocModal(false)} className="btn btn-ghost" style={{ border: '1px solid var(--border-subtle, #27272a)', padding: '6px 12px', borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer', fontSize: '0.85rem' }}>{t('cat.modal.btn.cancel')}</button>
              <button onClick={data.handleCreateDoc} style={{ backgroundColor: 'var(--accent-emerald, #10b981)', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>{t('cat.modal.btn.create')}</button>
            </div>
          </div>
        </div>
      )}

      {data.showImportSkillModal && (
        <div className="modal-backdrop" style={{ position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', backgroundColor: 'rgba(0, 0, 0, 0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }} onClick={() => data.setShowImportSkillModal(false)}>
          <div className="modal-content" style={{ backgroundColor: 'var(--bg-modal, #1c1917)', padding: '24px', borderRadius: 'var(--radius-md, 8px)', border: '1px solid var(--border-subtle, #27272a)', width: '90%', maxWidth: '460px', display: 'flex', flexDirection: 'column', gap: '16px' }} onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 600, color: 'var(--text-primary)' }}>{t('proj.modal.importSkillTitle')}</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '300px', overflowY: 'auto' }}>
              {data.globalSkills.length === 0 ? (
                <div style={{ color: 'var(--text-tertiary)', fontSize: '0.85rem', fontStyle: 'italic', textAlign: 'center', padding: '16px 0' }}>{t('proj.modal.importSkillEmpty')}</div>
              ) : data.globalSkills.map(skill => (
                <div key={skill.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', backgroundColor: 'var(--bg-elevated, rgba(255,255,255,0.02))', border: '1px solid var(--border-subtle, #27272a)', borderRadius: 'var(--radius-sm, 6px)' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', flex: 1, minWidth: 0, paddingRight: '12px' }}>
                    <span style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--text-primary)' }}>{skill.name}</span>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{skill.description || t('proj.modal.noDesc')}</span>
                  </div>
                  <button onClick={() => data.handleImportSkill(skill.id)} style={{ backgroundColor: 'var(--accent-emerald, #10b981)', color: '#fff', border: 'none', padding: '4px 10px', borderRadius: 'var(--radius-sm, 4px)', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600, flexShrink: 0 }}>{t('proj.modal.importBtn')}</button>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '8px' }}>
              <button onClick={() => data.setShowImportSkillModal(false)} className="btn btn-ghost" style={{ border: '1px solid var(--border-subtle, #27272a)', padding: '6px 12px', borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer', fontSize: '0.85rem' }}>{t('proj.modal.closeBtn')}</button>
            </div>
          </div>
        </div>
      )}

      {data.showImportDocModal && (
        <div className="modal-backdrop" style={{ position: 'fixed', top: 0, left: 0, width: '100%', height: '100%', backgroundColor: 'rgba(0, 0, 0, 0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }} onClick={() => data.setShowImportDocModal(false)}>
          <div className="modal-content" style={{ backgroundColor: 'var(--bg-modal, #1c1917)', padding: '24px', borderRadius: 'var(--radius-md, 8px)', border: '1px solid var(--border-subtle, #27272a)', width: '90%', maxWidth: '400px', display: 'flex', flexDirection: 'column', gap: '16px' }} onClick={e => e.stopPropagation()}>
            <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 600, color: 'var(--text-primary)' }}>{t('proj.modal.importDocTitle')}</h3>
            {data.globalDocs.length === 0 ? (
              <div style={{ color: 'var(--text-tertiary)', fontSize: '0.85rem', fontStyle: 'italic', textAlign: 'center', padding: '16px 0' }}>{t('proj.modal.importDocEmpty')}</div>
            ) : (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{t('proj.modal.selectDocTpl')}</label>
                  <select value={data.selectedGlobalDoc?.id || ''} onChange={(e) => { const s = data.globalDocs.find(d => d.id === e.target.value); if (s) { data.setSelectedGlobalDoc(s); data.setImportDocRelPath(s.default_filename); } }}
                    style={{ backgroundColor: 'var(--bg-input, #09090b)', color: 'var(--text-primary, #fff)', border: '1px solid var(--border-subtle, #27272a)', borderRadius: 'var(--radius-sm, 6px)', padding: '8px 10px', fontSize: '0.85rem', outline: 'none' }}>
                    {data.globalDocs.map(doc => <option key={doc.id} value={doc.id}>{doc.alias}</option>)}
                  </select>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <label style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{t('proj.modal.projRelPath')}</label>
                  <input type="text" value={data.importDocRelPath} onChange={(e) => data.setImportDocRelPath(e.target.value)}
                    style={{ backgroundColor: 'var(--bg-input, #09090b)', color: 'var(--text-primary, #fff)', border: '1px solid var(--border-subtle, #27272a)', borderRadius: 'var(--radius-sm, 6px)', padding: '8px 10px', fontSize: '0.85rem', outline: 'none' }} placeholder="./CLAUDE.md" />
                </div>
              </>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '8px' }}>
              <button onClick={() => data.setShowImportDocModal(false)} className="btn btn-ghost" style={{ border: '1px solid var(--border-subtle, #27272a)', padding: '6px 12px', borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer', fontSize: '0.85rem' }}>{t('cat.modal.btn.cancel')}</button>
              {data.globalDocs.length > 0 && (
                <button onClick={data.handleImportDoc} style={{ backgroundColor: 'var(--accent-emerald, #10b981)', color: '#fff', border: 'none', padding: '6px 12px', borderRadius: 'var(--radius-sm, 6px)', cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>{t('proj.modal.importBtn')}</button>
              )}
            </div>
          </div>
        </div>
      )}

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
