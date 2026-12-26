import { useState, useCallback } from 'react';
import type { FileEntry } from '../api';
import type { AgentType } from '../utils';
import { useDialog } from '../DialogContext';
import { useOptionalI18n } from '../I18nContext';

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

  const terminals = tabs.filter(t => t.type === 'terminal');
  const splittableTabs = tabs.filter(isSplittableTab);
  const showGrid = layoutMode !== null;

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

  const handleAddRawTerminal = useCallback((keepGrid = false, initialCmd?: string, targetSlotIndex?: number) => {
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
      setTabs(prev => [...prev, newTab]);
    } else if (layoutMode) {
      const count = gridCellCount(layoutMode);
      setTerminalSlots(prevSlots => {
        const nextSlots = calculateNextSlots(prevSlots, count, sessionId, targetSlotIndex);
        setTabs(prevTabs => orderTabsWithSlots([...prevTabs, newTab], nextSlots));
        return nextSlots;
      });
    } else {
      setTabs(prev => [...prev, newTab]);
    }
    setActiveTabId(sessionId);
  }, [projectRoot, terminals.length, layoutMode, setLayoutMode, t]);

  const handleCloseTerminal = useCallback(async (id: string, e?: React.MouseEvent): Promise<string | null> => {
    e?.stopPropagation?.();
    const tabToClose = tabs.find(t => t.id === id);
    if (tabToClose?.type === 'editor' && tabToClose.isDirty) {
      const confirmed = await dialog.confirm({ message: t('editor.confirm.close'), danger: true });
      if (!confirmed) return null;
    }
    const filtered = tabs.filter(t => t.id !== id);
    let nextActive: string | null = null;
    if (id === activeTabId) {
      const idx = tabs.findIndex(t => t.id === id);
      if (idx > 0) {
        nextActive = tabs[idx - 1].id;
      } else if (idx < tabs.length - 1) {
        nextActive = tabs[idx + 1].id;
      } else {
        nextActive = filtered[0]?.id ?? 'overview';
      }
    }
    setTerminalSlots(prev => prev.map(s => s === id ? null : s));
    setTabs(filtered);
    if (nextActive) setActiveTabId(nextActive);
    return nextActive;
  }, [activeTabId, dialog, tabs, t]);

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
    setActiveTabId(fileId);
  }, [projectRoot, layoutMode, setLayoutMode]);

  const addTab = useCallback((tab: ConsoleTab, targetSlotIndex?: number) => {
    if (isSplittableTab(tab) && layoutMode) {
      const count = gridCellCount(layoutMode);
      setTerminalSlots(prevSlots => {
        const nextSlots = calculateNextSlots(prevSlots, count, tab.id, targetSlotIndex);
        setTabs(prevTabs => orderTabsWithSlots([...prevTabs, tab], nextSlots));
        return nextSlots;
      });
    } else {
      setTabs(prev => [...prev, tab]);
    }
  }, [layoutMode]);

	const removeTabById = useCallback((id: string): string | null => {
		const filtered = tabs.filter(t => t.id !== id);
		let nextActive: string | null = null;
		if (id === activeTabId) {
			const idx = tabs.findIndex(t => t.id === id);
			if (idx > 0) {
				nextActive = tabs[idx - 1].id;
			} else if (idx < tabs.length - 1) {
				nextActive = tabs[idx + 1].id;
			} else {
				nextActive = filtered[0]?.id ?? 'overview';
			}
		}
		setTerminalSlots(prev => prev.map(s => s === id ? null : s));
		setTabs(filtered);
		if (nextActive) setActiveTabId(nextActive);
		return nextActive;
	}, [tabs, activeTabId]);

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
