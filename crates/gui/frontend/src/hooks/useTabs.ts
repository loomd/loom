import { useState, useCallback, useRef, useEffect } from 'react';
import type { FileEntry } from '../api';
import type { AgentType } from '../utils';
import { useDialog } from '../DialogContext';
import { useOptionalI18n } from '../I18nContext';
import {
  canSplitLeaf,
  clearTabFromNode,
  collectLeaves,
  countGroupLeaves,
  countHorizontalPanes,
  countVerticalPanes,
  createGroup,
  createLeaf,
  findGroupByLeafId,
  findGroupByTabId,
  findLeafById,
  findLeafByTabId,
  moveGroupInList,
  popOutLeafFromGroups,
  removeLeafFromNode,
  reorderLeafTabsInGroup,
  replaceLeafTab,
  splitLeaf,
  updateSplitRatios,
} from '../splitTree';
import type { SplitDirection, SplitGroup } from '../splitTree';

export interface ConsoleTab {
  id: string;
  title: string;
  type: 'overview' | 'terminal' | 'editor' | 'agents-skills' | 'model-config' | 'plugin';
  cwd: string;
  command?: string;
  agentType?: AgentType;
  isOpencode?: boolean;
  opencodeSessionId?: string;
  args?: string[];
  env?: Record<string, string>;
  filePath?: string;
  pluginId?: string;
  pluginScope?: 'global' | 'project';
  pluginProjectId?: string | null;
  isDirty?: boolean;
  initialCommand?: string;
  /** Incremented to force FileEditor to re-read the file from disk */
  refreshKey?: number;
}

export type GridLayout = '2x1' | '1x2' | '3x1' | '1x3' | '2x2' | '2x3' | '3x2' | '3x3' | '2+1' | '1+2';

export const GRID_LAYOUTS: readonly GridLayout[] = ['2x1', '1x2', '3x1', '1x3', '1+2', '2+1', '2x2', '2x3', '3x2', '3x3'];

export function isCompositeLayout(layout: GridLayout): boolean {
  return layout === '2+1' || layout === '1+2';
}

export function gridDims(layout: GridLayout): { cols: number; rows: number } {
  if (isCompositeLayout(layout)) return { cols: 2, rows: 2 };
  const [cols, rows] = layout.split('x').map(Number);
  return { cols, rows };
}

export function gridCellCount(layout: GridLayout): number {
  if (isCompositeLayout(layout)) return 3;
  const { cols, rows } = gridDims(layout);
  return cols * rows;
}

export function gridCellAreas(layout: GridLayout): string | null {
  if (layout === '2+1') return '"a c" "b c"';
  if (layout === '1+2') return '"a b" "a c"';
  return null;
}

export function layoutPreview(layout: GridLayout | null): { cols: number; rows: number; areas: string } {
  switch (layout) {
    case null: return { cols: 2, rows: 2, areas: '"a a" "a a"' };
    case '2x1': return { cols: 2, rows: 2, areas: '"a b" "a b"' };
    case '1x2': return { cols: 2, rows: 2, areas: '"a a" "b b"' };
    case '3x1': return { cols: 3, rows: 2, areas: '"a b c" "a b c"' };
    case '1x3': return { cols: 2, rows: 3, areas: '"a a" "b b" "c c"' };
    case '2+1': return { cols: 2, rows: 2, areas: '"a c" "b c"' };
    case '1+2': return { cols: 2, rows: 2, areas: '"a b" "a c"' };
    case '2x2': return { cols: 2, rows: 2, areas: '"a b" "c d"' };
    case '2x3': return { cols: 2, rows: 3, areas: '"a b" "c d" "e f"' };
    case '3x2': return { cols: 3, rows: 2, areas: '"a b c" "d e f"' };
    case '3x3': return { cols: 3, rows: 3, areas: '"a b c" "d e f" "g h i"' };
  }
}

export interface GridSplitLine {
  axis: 'col' | 'row';
  index: number;
  start: number;
  span: number;
}

export interface SplitWeights {
  col: number[];
  row: number[];
}

export function isDefaultSplitWeights(w: SplitWeights | undefined): boolean {
  if (!w) return true;
  return w.col.every(v => Math.abs(v - 1) < 1e-6) && w.row.every(v => Math.abs(v - 1) < 1e-6);
}

export function splitLines(areas: string): GridSplitLine[] {
  const grid = (areas.match(/"([^"]*)"/g) ?? []).map(s => s.replaceAll('"', '').trim().split(/\s+/));
  const cols = grid[0].length;
  const rows = grid.length;
  const lines: GridSplitLine[] = [];
  for (let c = 0; c < cols - 1; c++) {
    let start = -1;
    for (let r = 0; r < rows; r++) {
      if (grid[r][c] !== grid[r][c + 1]) {
        if (start === -1) start = r;
      } else if (start !== -1) {
        lines.push({ axis: 'col', index: c, start, span: r - start });
        start = -1;
      }
    }
    if (start !== -1) lines.push({ axis: 'col', index: c, start, span: rows - start });
  }
  for (let r = 0; r < rows - 1; r++) {
    let start = -1;
    for (let c = 0; c < cols; c++) {
      if (grid[r][c] !== grid[r + 1][c]) {
        if (start === -1) start = c;
      } else if (start !== -1) {
        lines.push({ axis: 'row', index: r, start, span: c - start });
        start = -1;
      }
    }
    if (start !== -1) lines.push({ axis: 'row', index: r, start, span: cols - start });
  }
  return lines;
}

function calculateNextSlots(
  prevSlots: (string | null)[],
  count: number,
  newSessionId: string,
  targetSlotIndex?: number
): (string | null)[] {
  const currentSlots: (string | null)[] = Array.from({ length: count }, (_, i) => prevSlots[i] ?? null);
  if (targetSlotIndex !== undefined && targetSlotIndex >= 0 && targetSlotIndex < count) {
    currentSlots[targetSlotIndex] = newSessionId;
    return currentSlots;
  }
  const emptyIdx = currentSlots.findIndex(s => s === null);
  if (emptyIdx !== -1) {
    currentSlots[emptyIdx] = newSessionId;
    return currentSlots;
  }
  return currentSlots;
}

export function isSplittableTab(tab: ConsoleTab): boolean {
  return tab.type === 'terminal' || tab.type === 'plugin';
}

function orderTabsWithSlots(allTabs: ConsoleTab[], slots: (string | null)[]): ConsoleTab[] {
  const overviewTab = allTabs.find(t => t.id === 'overview');
  const splitMap = new Map<string, ConsoleTab>();
  for (const t of allTabs) {
    if (isSplittableTab(t)) {
      splitMap.set(t.id, t);
    }
  }

  const slotted: ConsoleTab[] = [];
  for (const id of slots) {
    if (id && splitMap.has(id)) {
      slotted.push(splitMap.get(id)!);
      splitMap.delete(id);
    }
  }

  const unslotted: ConsoleTab[] = [];
  for (const t of allTabs) {
    if (isSplittableTab(t) && splitMap.has(t.id)) {
      unslotted.push(t);
      splitMap.delete(t.id);
    }
  }

  const otherTabs = allTabs.filter(t => t.id !== 'overview' && !isSplittableTab(t));

  const result: ConsoleTab[] = [];
  if (overviewTab) result.push(overviewTab);
  result.push(...slotted);
  result.push(...unslotted);
  result.push(...otherTabs);
  return result;
}

export function useTabs(projectRoot: string) {
  const dialog = useDialog();
  const { t } = useOptionalI18n();
  const [tabs, setTabs] = useState<ConsoleTab[]>([
    { id: 'overview', title: t('workspace.tab.overview'), type: 'overview', cwd: projectRoot }
  ]);
  const [activeTabId, setActiveTabId] = useState<string>('overview');
  const [layoutMode, setLayoutModeInternal] = useState<GridLayout | null>(null);
  const [terminalSlots, setTerminalSlots] = useState<(string | null)[]>([]);
  const [splitGroups, setSplitGroups] = useState<SplitGroup[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null);
  const splitSeqRef = useRef(0);
  const splitGroupsRef = useRef<SplitGroup[]>(splitGroups);
  const activeGroupIdRef = useRef<string | null>(activeGroupId);
  const tabsRef = useRef<ConsoleTab[]>(tabs);

  useEffect(() => {
    splitGroupsRef.current = splitGroups;
  }, [splitGroups]);

  useEffect(() => {
    activeGroupIdRef.current = activeGroupId;
  }, [activeGroupId]);

  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  const terminals = tabs.filter(t => t.type === 'terminal');
  const splittableTabs = tabs.filter(isSplittableTab);
  const showGrid = layoutMode !== null;
  const activeGroup = activeGroupId ? (splitGroups.find(g => g.id === activeGroupId) ?? null) : null;
  const activeLeaf = activeGroup ? (findLeafById(activeGroup.root, activeGroup.activeLeafId) ?? null) : null;
  const horizontalCount = activeGroup ? countHorizontalPanes(activeGroup.root) : 1;
  const verticalCount = activeGroup ? countVerticalPanes(activeGroup.root) : 1;
  const canSplitHorizontal = activeGroup && activeLeaf
    ? canSplitLeaf(activeGroup.root, activeLeaf.id, 'horizontal')
    : true;
  const canSplitVertical = activeGroup && activeLeaf
    ? canSplitLeaf(activeGroup.root, activeLeaf.id, 'vertical')
    : true;

  const setTabsSync = useCallback((updater: (prev: ConsoleTab[]) => ConsoleTab[]) => {
    setTabs(prev => {
      const next = updater(prev);
      tabsRef.current = next;
      return next;
    });
  }, []);

  const setSplitGroupsSync = useCallback((updater: (prev: SplitGroup[]) => SplitGroup[]) => {
    setSplitGroups(prev => {
      const next = updater(prev);
      splitGroupsRef.current = next;
      return next;
    });
  }, []);

  const setActiveGroupIdSync = useCallback((id: string | null) => {
    activeGroupIdRef.current = id;
    setActiveGroupId(id);
  }, []);

  const restoreSplitState = useCallback((groups: SplitGroup[], nextActiveGroupId: string | null) => {
    splitGroupsRef.current = groups;
    setSplitGroups(groups);
    activeGroupIdRef.current = nextActiveGroupId;
    setActiveGroupId(nextActiveGroupId);
    if (nextActiveGroupId) {
      const grp = groups.find(g => g.id === nextActiveGroupId);
      if (grp) {
        const leaf = findLeafById(grp.root, grp.activeLeafId) ?? collectLeaves(grp.root)[0];
        setActiveTabId(leaf?.tabId ?? '');
      }
    }
  }, []);

  const focusGroup = useCallback((groupId: string, leafId?: string) => {
    const groups = splitGroupsRef.current;
    const target = groups.find(g => g.id === groupId);
    if (!target) return;
    const leaves = collectLeaves(target.root);
    const resolvedLeaf =
      (leafId ? findLeafById(target.root, leafId) : null) ??
      findLeafById(target.root, target.activeLeafId) ??
      leaves[0];
    if (!resolvedLeaf) return;
    if (target.activeLeafId !== resolvedLeaf.id) {
      setSplitGroupsSync(prev =>
        prev.map(g => (g.id === groupId ? { ...g, activeLeafId: resolvedLeaf.id } : g))
      );
    }
    setActiveGroupIdSync(groupId);
    setActiveTabId(resolvedLeaf.tabId ?? '');
  }, [setSplitGroupsSync, setActiveGroupIdSync]);

  const focusTab = useCallback((tabId: string) => {
    const grp = findGroupByTabId(splitGroupsRef.current, tabId);
    if (grp) {
      const leaf = findLeafByTabId(grp.root, tabId);
      focusGroup(grp.id, leaf?.id);
      return;
    }
    setActiveGroupIdSync(null);
    setActiveTabId(tabId);
  }, [focusGroup, setActiveGroupIdSync]);

  const splitPane = useCallback((direction: SplitDirection, placeBefore = false): boolean => {
    const currentGroups = splitGroupsRef.current;
    const currentGroupId = activeGroupIdRef.current;
    const currentGroup = currentGroupId ? currentGroups.find(g => g.id === currentGroupId) ?? null : null;

    if (!currentGroup) {
      // Create a fresh empty two-pane split group when splitting outside a terminal group
      const firstLeaf = createLeaf(null);
      const result = splitLeaf(firstLeaf, firstLeaf.id, direction, undefined, undefined, placeBefore);
      if (!result) return false;
      splitSeqRef.current += 1;
      const newGroup: SplitGroup = {
        id: createGroup(null).id,
        root: result.root,
        activeLeafId: result.newLeafId,
        lastSplit: { leafId: result.newLeafId, direction, seq: splitSeqRef.current, placeBefore },
      };
      setSplitGroupsSync(prev => [...prev, newGroup]);
      setActiveGroupIdSync(newGroup.id);
      setActiveTabId('');
      return true;
    }

    const leaves = collectLeaves(currentGroup.root);
    const targetLeaf = findLeafById(currentGroup.root, currentGroup.activeLeafId) ?? leaves[0];
    if (!targetLeaf) return false;
    if (!canSplitLeaf(currentGroup.root, targetLeaf.id, direction)) {
      return false;
    }
    const result = splitLeaf(currentGroup.root, targetLeaf.id, direction, undefined, undefined, placeBefore);
    if (!result) return false;
    splitSeqRef.current += 1;
    const seq = splitSeqRef.current;
    setSplitGroupsSync(prev =>
      prev.map(g =>
        g.id === currentGroup.id
          ? {
              ...g,
              root: result.root,
              activeLeafId: result.newLeafId,
              lastSplit: { leafId: result.newLeafId, direction, seq, placeBefore },
            }
          : g
      )
    );
    setActiveTabId('');
    return true;
  }, [setSplitGroupsSync, setActiveGroupIdSync]);

  const updateGroupRatios = useCallback((groupId: string, splitId: string, ratios: [number, number]) => {
    setSplitGroupsSync(prev =>
      prev.map(g =>
        g.id === groupId ? { ...g, root: updateSplitRatios(g.root, splitId, ratios) } : g
      )
    );
  }, [setSplitGroupsSync]);

  const moveSplitGroup = useCallback((fromGroupId: string, toGroupId: string, after: boolean) => {
    setSplitGroupsSync(prev => moveGroupInList(prev, fromGroupId, toGroupId, after));
  }, [setSplitGroupsSync]);

  const moveLeafInGroup = useCallback((groupId: string, fromLeafId: string, toLeafId: string, after: boolean) => {
    setSplitGroupsSync(prev => {
      let changed = false;
      const next = prev.map(g => {
        if (g.id !== groupId) return g;
        const updated = reorderLeafTabsInGroup(g, fromLeafId, toLeafId, after);
        if (!updated) return g;
        changed = true;
        return updated;
      });
      return changed ? next : prev;
    });
  }, [setSplitGroupsSync]);

  const popOutLeaf = useCallback((groupId: string, leafId: string): boolean => {
    const res = popOutLeafFromGroups(splitGroupsRef.current, groupId, leafId);
    if (!res) return false;
    splitGroupsRef.current = res.groups;
    setSplitGroups(res.groups);
    const poppedLeaf = collectLeaves(res.poppedGroup.root)[0];
    setActiveGroupIdSync(res.poppedGroup.id);
    setActiveTabId(poppedLeaf?.tabId ?? '');
    return true;
  }, [setActiveGroupIdSync]);

  const closeSplitPane = useCallback((groupId: string, leafId: string): string | null => {
    const groups = splitGroupsRef.current;
    const groupIdx = groups.findIndex(g => g.id === groupId);
    if (groupIdx < 0) return null;
    const group = groups[groupIdx];
    const leaves = collectLeaves(group.root);
    const leafIdx = leaves.findIndex(l => l.id === leafId);
    if (leafIdx < 0) return null;
    const removedTabId = leaves[leafIdx].tabId;

    if (removedTabId) {
      setTabsSync(prev => prev.filter(t => t.id !== removedTabId));
      setTerminalSlots(prev => prev.map(s => (s === removedTabId ? null : s)));
    }

    const nextRoot = removeLeafFromNode(group.root, leafId);
    if (!nextRoot) {
      // Closing the last pane removes the group entirely
      const nextGroups = groups.filter(g => g.id !== groupId);
      splitGroupsRef.current = nextGroups;
      setSplitGroups(nextGroups);

      if (activeGroupIdRef.current === groupId) {
        if (nextGroups.length > 0) {
          const neighbor = nextGroups[Math.max(0, groupIdx - 1)];
          const neighborLeaf = findLeafById(neighbor.root, neighbor.activeLeafId) ?? collectLeaves(neighbor.root)[0];
          setActiveGroupIdSync(neighbor.id);
          setActiveTabId(neighborLeaf?.tabId ?? '');
        } else {
          setActiveGroupIdSync(null);
          const fallback = tabsRef.current.find(t => t.id !== removedTabId)?.id ?? 'overview';
          setActiveTabId(fallback);
        }
      }
      return removedTabId;
    }

    const remainingLeaves = collectLeaves(nextRoot);
    const fallbackLeaf = remainingLeaves[Math.min(leafIdx, remainingLeaves.length - 1)] ?? remainingLeaves[0];
    const nextActiveLeafId =
      group.activeLeafId !== leafId && findLeafById(nextRoot, group.activeLeafId)
        ? group.activeLeafId
        : fallbackLeaf.id;

    const nextGroups = groups.map(g =>
      g.id === groupId
        ? { ...g, root: nextRoot, activeLeafId: nextActiveLeafId, lastSplit: null }
        : g
    );
    splitGroupsRef.current = nextGroups;
    setSplitGroups(nextGroups);

    if (activeGroupIdRef.current === groupId) {
      const focused = findLeafById(nextRoot, nextActiveLeafId);
      setActiveTabId(focused?.tabId ?? '');
    }
    return removedTabId;
  }, [setActiveGroupIdSync, setTabsSync]);

  const placeTabInGroups = useCallback((tab: ConsoleTab, targetLeafId?: string): { groupId: string; leafId: string } => {
    const groups = splitGroupsRef.current;

    // 1. Explicit target leaf (e.g. clicking "+ New Terminal" inside an empty split pane)
    if (targetLeafId) {
      const targetGroup = findGroupByLeafId(groups, targetLeafId);
      if (targetGroup) {
        const nextGroups = groups.map(g =>
          g.id === targetGroup.id
            ? {
                ...g,
                root: replaceLeafTab(g.root, targetLeafId, tab.id),
                activeLeafId: targetLeafId,
              }
            : g
        );
        splitGroupsRef.current = nextGroups;
        setSplitGroups(nextGroups);
        setActiveGroupIdSync(targetGroup.id);
        return { groupId: targetGroup.id, leafId: targetLeafId };
      }
    }

    // 2. Otherwise always create a new single-pane group so existing split groups stay untouched
    const newGroup = createGroup(tab.id);
    const nextGroups = [...groups, newGroup];
    splitGroupsRef.current = nextGroups;
    setSplitGroups(nextGroups);
    setActiveGroupIdSync(newGroup.id);
    return { groupId: newGroup.id, leafId: newGroup.activeLeafId };
  }, [setActiveGroupIdSync]);

  const setLayoutMode = useCallback((
    mode: GridLayout | null | ((prev: GridLayout | null) => GridLayout | null),
    initialSlots?: (string | null)[]
  ) => {
    setLayoutModeInternal(prevMode => {
      const nextMode = typeof mode === 'function' ? mode(prevMode) : mode;
      if (!nextMode) {
        setTerminalSlots([]);
      } else {
        const count = gridCellCount(nextMode);
        setTerminalSlots(prevSlots => {
          if (initialSlots && initialSlots.length === count) {
            return initialSlots;
          }
          const slotsSource = initialSlots && initialSlots.length > 0 ? initialSlots : prevSlots;
          const activeSplittableIds = new Set(tabs.filter(isSplittableTab).map(t => t.id));
          const nextSlots: (string | null)[] = Array.from({ length: count }, (_, i) => {
            const existing = slotsSource[i];
            return existing && activeSplittableIds.has(existing) ? existing : null;
          });
          const slottedSet = new Set(nextSlots.filter((id): id is string => id !== null));
          const unslotted = tabs.filter(t => isSplittableTab(t) && !slottedSet.has(t.id));
          let unslottedIdx = 0;
          for (let i = 0; i < count; i++) {
            if (!nextSlots[i] && unslottedIdx < unslotted.length) {
              nextSlots[i] = unslotted[unslottedIdx].id;
              unslottedIdx++;
            }
          }
          return nextSlots;
        });
      }
      return nextMode;
    });
  }, [tabs]);

  const handleAddRawTerminal = useCallback((
    keepGrid = false,
    initialCmd?: string,
    targetSlotIndex?: number,
    targetLeafId?: string,
  ) => {
    const sessionId = crypto.randomUUID();
    const newTab: ConsoleTab = {
      id: sessionId,
      title: initialCmd
        ? t('term.tab.commandTitle', { cmd: initialCmd.split(' ')[0] })
        : t('term.tab.defaultTitle', { n: terminals.length + 1 }),
      type: 'terminal',
      cwd: projectRoot,
      initialCommand: initialCmd
    };
    if (!keepGrid) {
      setLayoutMode(null);
      setTabsSync(prev => [...prev, newTab]);
      placeTabInGroups(newTab, targetLeafId);
    } else if (layoutMode) {
      const count = gridCellCount(layoutMode);
      setTerminalSlots(prevSlots => {
        const nextSlots = calculateNextSlots(prevSlots, count, sessionId, targetSlotIndex);
        setTabsSync(prevTabs => orderTabsWithSlots([...prevTabs, newTab], nextSlots));
        return nextSlots;
      });
      placeTabInGroups(newTab, targetLeafId);
    } else {
      setTabsSync(prev => [...prev, newTab]);
      placeTabInGroups(newTab, targetLeafId);
    }
    setActiveTabId(sessionId);
  }, [projectRoot, terminals.length, layoutMode, setLayoutMode, setTabsSync, placeTabInGroups, t]);

  const removeTabAndUpdateGroups = useCallback((id: string): string | null => {
    const allTabs = tabsRef.current;
    const filtered = allTabs.filter(t => t.id !== id);
    const groups = splitGroupsRef.current;
    const ownerGroup = findGroupByTabId(groups, id);

    let nextActive: string | null = null;
    if (ownerGroup) {
      const leafCount = countGroupLeaves(ownerGroup);
      if (leafCount >= 2) {
        // Multi-pane group: closing the window leaves the split pane empty.
        const targetLeaf = findLeafByTabId(ownerGroup.root, id);
        const nextGroups = groups.map(g =>
          g.id === ownerGroup.id
            ? {
                ...g,
                root: clearTabFromNode(g.root, id),
                activeLeafId: id === activeTabId && targetLeaf ? targetLeaf.id : g.activeLeafId,
              }
            : g
        );
        splitGroupsRef.current = nextGroups;
        setSplitGroups(nextGroups);
        setTerminalSlots(prev => prev.map(s => (s === id ? null : s)));
        setTabsSync(() => filtered);
        if (id === activeTabId) {
          setActiveGroupIdSync(ownerGroup.id);
          setActiveTabId('');
          nextActive = '';
        }
        return nextActive;
      }

      // Single-pane group: remove the whole group and move focus to a neighbor
      const groupIdx = groups.findIndex(g => g.id === ownerGroup.id);
      const nextGroups = groups.filter(g => g.id !== ownerGroup.id);
      splitGroupsRef.current = nextGroups;
      setSplitGroups(nextGroups);
      setTerminalSlots(prev => prev.map(s => (s === id ? null : s)));
      setTabsSync(() => filtered);

      if (id === activeTabId) {
        if (nextGroups.length > 0) {
          const neighbor = nextGroups[Math.max(0, groupIdx - 1)];
          const neighborLeaf = findLeafById(neighbor.root, neighbor.activeLeafId) ?? collectLeaves(neighbor.root)[0];
          setActiveGroupIdSync(neighbor.id);
          const targetId = neighborLeaf?.tabId ?? '';
          setActiveTabId(targetId);
          nextActive = targetId;
        } else {
          setActiveGroupIdSync(null);
          const fallback = filtered[0]?.id ?? 'overview';
          setActiveTabId(fallback);
          nextActive = fallback;
        }
      }
      return nextActive;
    }

    if (id === activeTabId) {
      const idx = allTabs.findIndex(t => t.id === id);
      if (idx > 0) {
        nextActive = allTabs[idx - 1].id;
      } else if (idx < allTabs.length - 1) {
        nextActive = allTabs[idx + 1].id;
      } else {
        nextActive = filtered[0]?.id ?? 'overview';
      }
    }
    setTerminalSlots(prev => prev.map(s => (s === id ? null : s)));
    setTabsSync(() => filtered);
    if (nextActive !== null) {
      const targetGroup = findGroupByTabId(splitGroupsRef.current, nextActive);
      if (targetGroup) {
        focusGroup(targetGroup.id, findLeafByTabId(targetGroup.root, nextActive)?.id);
      } else {
        setActiveGroupIdSync(null);
        setActiveTabId(nextActive);
      }
    }
    return nextActive;
  }, [activeTabId, focusGroup, setActiveGroupIdSync, setTabsSync]);

  const handleCloseTerminal = useCallback(async (id: string, e?: React.MouseEvent): Promise<string | null> => {
    e?.stopPropagation?.();
    const tabToClose = tabsRef.current.find(t => t.id === id);
    if (tabToClose?.type === 'editor' && tabToClose.isDirty) {
      const confirmed = await dialog.confirm({ message: t('editor.confirm.close'), danger: true });
      if (!confirmed) return null;
    }
    return removeTabAndUpdateGroups(id);
  }, [dialog, removeTabAndUpdateGroups, t]);

  const handleOpenFile = useCallback((file: FileEntry, cwd: string) => {
    const isAbs = /^[a-zA-Z]:[/\\]/.test(file.path) || file.path.startsWith('\\\\') || file.path.startsWith('/');
    const baseCwd = cwd || projectRoot || '';
    const fullPath = isAbs
      ? file.path
      : `${baseCwd.replace(/[/\\]+$/, '')}/${file.path.replace(/^[/\\]+/, '')}`;
    const fileId = fullPath;

    setTabs(prev => {
      const alreadyOpen = prev.find(t => t.id === fileId || t.filePath === fullPath);
      if (alreadyOpen) {
        // Tab has unsaved edits – don't overwrite, just switch to it
        if (alreadyOpen.isDirty) return prev;
        // Tab already exists – bump refreshKey so FileEditor re-reads from disk
        return prev.map(t =>
          (t.id === fileId || t.filePath === fullPath)
            ? { ...t, refreshKey: (t.refreshKey ?? 0) + 1 }
            : t
        );
      }
      const newEditorTab: ConsoleTab = {
        id: fileId,
        title: file.name,
        type: 'editor',
        cwd: baseCwd,
        filePath: fullPath,
        isDirty: false,
        refreshKey: 0
      };
      return [...prev, newEditorTab];
    });
    if (layoutMode) {
      setLayoutMode(null);
    }
    setActiveGroupIdSync(null);
    setActiveTabId(fileId);
  }, [projectRoot, layoutMode, setLayoutMode, setActiveGroupIdSync]);

  const addTab = useCallback((tab: ConsoleTab, targetSlotIndex?: number, targetLeafId?: string) => {
    if (isSplittableTab(tab) && layoutMode) {
      const count = gridCellCount(layoutMode);
      setTerminalSlots(prevSlots => {
        const nextSlots = calculateNextSlots(prevSlots, count, tab.id, targetSlotIndex);
        setTabsSync(prevTabs => orderTabsWithSlots([...prevTabs, tab], nextSlots));
        return nextSlots;
      });
      placeTabInGroups(tab, targetLeafId);
    } else if (isSplittableTab(tab)) {
      setTabsSync(prev => [...prev, tab]);
      placeTabInGroups(tab, targetLeafId);
    } else {
      setTabsSync(prev => [...prev, tab]);
      setActiveGroupIdSync(null);
    }
  }, [layoutMode, placeTabInGroups, setActiveGroupIdSync, setTabsSync]);

	const removeTabById = useCallback((id: string): string | null => {
		return removeTabAndUpdateGroups(id);
	}, [removeTabAndUpdateGroups]);

  const updateTabDirty = useCallback((tabId: string, dirty: boolean) => {
    setTabs(prev => prev.map(t => t.id === tabId ? { ...t, isDirty: dirty } : t));
  }, []);

  const moveTab = useCallback((fromId: string, toId: string, after: boolean) => {
    setTabs(prev => {
      const fromIdx = prev.findIndex(t => t.id === fromId);
      let toIdx = prev.findIndex(t => t.id === toId);
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      if (toIdx > fromIdx) toIdx -= 1;
      if (after) toIdx += 1;
      next.splice(toIdx, 0, moved);

      if (layoutMode) {
        const count = gridCellCount(layoutMode);
        const nextSplittable = next.filter(isSplittableTab);
        setTerminalSlots(Array.from({ length: count }, (_, i) => nextSplittable[i]?.id ?? null));
      }

      return next;
    });
  }, [layoutMode]);

  return {
    tabs,
    setTabs,
    activeTabId,
    setActiveTabId,
    layoutMode,
    setLayoutMode,
    terminalSlots,
    setTerminalSlots,
    splitGroups,
    setSplitGroups,
    activeGroupId,
    setActiveGroupId: setActiveGroupIdSync,
    activeGroup,
    activeLeaf,
    horizontalCount,
    verticalCount,
    canSplitHorizontal,
    canSplitVertical,
    splitPane,
    focusGroup,
    focusTab,
    restoreSplitState,
    updateGroupRatios,
    moveSplitGroup,
    moveLeafInGroup,
    popOutLeaf,
    closeSplitPane,
    placeTabInGroups,
    terminals,
    splittableTabs,
    showGrid,
    handleAddRawTerminal,
    handleCloseTerminal,
    handleOpenFile,
    addTab,
    removeTabById,
    updateTabDirty,
    moveTab,
  };
}
