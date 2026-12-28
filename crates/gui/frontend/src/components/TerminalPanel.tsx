import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TerminalPlaceholder } from './TerminalPlaceholder';
import { SplitGrid } from './SplitGrid';
import { useOptionalI18n } from '../I18nContext';
import type { ConsoleTab, GridLayout, SplitWeights } from '../hooks/useTabs';
import { gridCellAreas, gridCellCount, gridDims, layoutPreview } from '../hooks/useTabs';
import { collectLeaves, computeShellBorderSegments, computeTreeLayout, MIN_SPLIT_RATIO, SPLIT_GUTTER_PX, updateSplitRatios } from '../splitTree';
import type { LeafRect, SplitGroup, SplitHandleRect } from '../splitTree';
import { computeCollapsedBorders, normalizeBorderColorToCss } from '../utils';

function parseBorderWidthPx(width?: string): number {
  const parsed = parseFloat(width ?? '');
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

const TerminalTab = React.lazy(() => import('./TerminalTab').then(m => ({ default: m.TerminalTab })));

interface TerminalPanelProps {
  terminals: ConsoleTab[];
  terminalSlots?: (string | null)[];
  activeTabId: string;
  layoutMode: GridLayout | null;
  showGrid: boolean;
  isVisible: boolean;
  theme?: 'day' | 'gray';
  fontSize?: string | number;
  fontFamily?: string;
  onAddTerminal?: (targetSlotIndex?: number, direct?: boolean) => void;
  onAddTerminalToLeaf?: (leafId: string, direct?: boolean) => void;
  onCloseSplitLeaf?: (groupId: string, leafId: string) => void;
  onPaneFocus?: (tabId: string) => void;
  onPaneFocusLeaf?: (groupId: string, leafId: string, tabId: string | null) => void;
  onSplitRatioChange?: (groupId: string, splitId: string, ratios: [number, number]) => void;
  splitGroup?: SplitGroup | null;
  projectId?: string;
  initialSplitWeightsMap?: Record<string, SplitWeights>;
  onSplitWeightsChange?: (weightsMap: Record<string, SplitWeights>) => void;
  shellBorderEnabled?: boolean;
  shellBorderColor?: string;
  shellBorderWidth?: string;
  /** 渲染非终端分屏槽位内容（如 UI 插件 Tab），保持同一列表 key 稳定以防切换布局时重载。 */
  renderCustomPane?: (tab: ConsoleTab, visible: boolean, isFocused: boolean) => React.ReactNode;
}

export function TerminalPanel({ terminals, terminalSlots, activeTabId, layoutMode, showGrid, isVisible, theme, fontSize, fontFamily, onAddTerminal, onAddTerminalToLeaf, onCloseSplitLeaf, onPaneFocus, onPaneFocusLeaf, onSplitRatioChange, splitGroup, projectId, initialSplitWeightsMap, onSplitWeightsChange, shellBorderEnabled, shellBorderColor, shellBorderWidth, renderCustomPane }: TerminalPanelProps) {
  const { t } = useOptionalI18n();
  const useTreeMode = splitGroup !== undefined;
  const treeContainerRef = useRef<HTMLDivElement>(null);
  const [draggingSplit, setDraggingSplit] = useState<{ splitId: string; direction: 'horizontal' | 'vertical'; ratios: [number, number] } | null>(null);
  const [hoveredSplitId, setHoveredSplitId] = useState<string | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const latestRatioRef = useRef<[number, number] | null>(null);
  const currentSplitAnimKey = splitGroup?.lastSplit
    ? `${splitGroup.id}:${splitGroup.lastSplit.seq}:${splitGroup.lastSplit.leafId}`
    : null;
  const [consumedSplitAnimKeys, setConsumedSplitAnimKeys] = useState<string[]>([]);

  const consumeSplitAnimKey = useCallback((key: string) => {
    setConsumedSplitAnimKeys(prev => (prev.includes(key) ? prev : [...prev, key]));
  }, []);

  const isCurrentSplitConsumed = Boolean(
    currentSplitAnimKey && consumedSplitAnimKeys.includes(currentSplitAnimKey),
  );
  if (!isVisible && currentSplitAnimKey && !isCurrentSplitConsumed) {
    setConsumedSplitAnimKeys(prev =>
      prev.includes(currentSplitAnimKey) ? prev : [...prev, currentSplitAnimKey],
    );
  }

  const isSplitAnimActive = Boolean(
    isVisible && currentSplitAnimKey && !isCurrentSplitConsumed,
  );

  const handleSplitPaneAnimationEnd = useCallback(
    (e: React.AnimationEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget || !currentSplitAnimKey) return;
      if (
        e.animationName !== 'split-push-horizontal' &&
        e.animationName !== 'split-push-vertical'
      ) {
        return;
      }
      consumeSplitAnimKey(currentSplitAnimKey);
    },
    [currentSplitAnimKey, consumeSplitAnimKey],
  );

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  const effectiveTreeRoot = useMemo(() => {
    if (!splitGroup) return null;
    if (draggingSplit) {
      return updateSplitRatios(splitGroup.root, draggingSplit.splitId, draggingSplit.ratios);
    }
    return splitGroup.root;
  }, [splitGroup, draggingSplit]);

  const treeLeafCount = useMemo(() => {
    if (!effectiveTreeRoot) return 0;
    return collectLeaves(effectiveTreeRoot).length;
  }, [effectiveTreeRoot]);

  const shellBorderWidthPx = useMemo(() => parseBorderWidthPx(shellBorderWidth), [shellBorderWidth]);
  const isTreeShellBorderActive = Boolean(useTreeMode && splitGroup && shellBorderEnabled && treeLeafCount >= 1);
  const resolvedShellBorderColor = useMemo(
    () => normalizeBorderColorToCss(shellBorderColor || '#8b5cf6'),
    [shellBorderColor],
  );

  const treeLayout = useMemo(() => {
    if (!effectiveTreeRoot) return null;
    const gutterPx = isTreeShellBorderActive ? shellBorderWidthPx : SPLIT_GUTTER_PX;
    return computeTreeLayout(effectiveTreeRoot, gutterPx);
  }, [effectiveTreeRoot, isTreeShellBorderActive, shellBorderWidthPx]);

  const startTreeDrag = useCallback((handle: SplitHandleRect) => (e: React.MouseEvent) => {
    if (e.button !== 0 || !splitGroup) return;
    e.preventDefault();
    e.stopPropagation();
    dragCleanupRef.current?.();
    latestRatioRef.current = null;

    const container = treeContainerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const isHorizontal = handle.direction === 'horizontal';
    const branchPx = isHorizontal
      ? (rect.width * handle.containerW) / 100
      : (rect.height * handle.containerH) / 100;
    if (branchPx <= 0) return;

    const startPos = isHorizontal ? e.clientX : e.clientY;
    const startRatios: [number, number] = [handle.ratios[0], handle.ratios[1]];
    const total = startRatios[0] + startRatios[1];
    const min = total * MIN_SPLIT_RATIO;
    const groupId = splitGroup.id;
    const splitId = handle.splitId;
    let finished = false;

    const move = (ev: MouseEvent) => {
      const delta = (((isHorizontal ? ev.clientX : ev.clientY) - startPos) / branchPx) * total;
      const next0 = Math.min(Math.max(startRatios[0] + delta, min), total - min);
      const next1 = total - next0;
      const nextRatios: [number, number] = [next0, next1];
      latestRatioRef.current = nextRatios;
      setDraggingSplit({ splitId, direction: handle.direction, ratios: nextRatios });
    };

    const cleanup = (commit: boolean) => {
      if (finished) return;
      finished = true;
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', up, true);
      window.removeEventListener('blur', up);
      document.body.classList.remove('loom-resizing');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      if (dragCleanupRef.current === unmountCleanup) {
        dragCleanupRef.current = null;
      }
      if (!commit) return;
      setDraggingSplit(null);
      if (latestRatioRef.current) {
        onSplitRatioChange?.(groupId, splitId, latestRatioRef.current);
      }
    };

    const up = () => cleanup(true);
    const unmountCleanup = () => cleanup(false);
    dragCleanupRef.current = unmountCleanup;

    document.body.classList.add('loom-resizing');
    document.body.style.cursor = isHorizontal ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    setDraggingSplit({ splitId, direction: handle.direction, ratios: startRatios });
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
    window.addEventListener('blur', up);
  }, [splitGroup, onSplitRatioChange]);

  const dims = !useTreeMode && showGrid && layoutMode ? gridDims(layoutMode) : null;
  const areas = !useTreeMode && showGrid && layoutMode ? (gridCellAreas(layoutMode) ?? layoutPreview(layoutMode).areas) : null;
  const cellCount = dims ? gridCellCount(layoutMode!) : 0;

  const activeSlots: (ConsoleTab | null)[] = React.useMemo(() => {
    if (!dims) return [];
    if (terminalSlots && terminalSlots.length === cellCount) {
      const slottedTabs = terminalSlots.map(id => (id ? terminals.find(t => t.id === id) ?? null : null));
      const slottedIds = new Set(slottedTabs.filter((t): t is ConsoleTab => t !== null).map(t => t.id));
      const unslotted = terminals.filter(t => !slottedIds.has(t.id));
      let unslottedIdx = 0;
      return slottedTabs.map(tab => {
        if (tab) return tab;
        if (unslottedIdx < unslotted.length) {
          return unslotted[unslottedIdx++];
        }
        return null;
      });
    }
    return Array.from({ length: cellCount }, (_, i) => terminals[i] ?? null);
  }, [dims, terminalSlots, cellCount, terminals]);

  const visibleTerminals = dims
    ? activeSlots.filter((t): t is ConsoleTab => t !== null)
    : terminals.filter(t => t.id === activeTabId);

  const effectiveFocusTabId = visibleTerminals.some(t => t.id === activeTabId)
    ? activeTabId
    : (visibleTerminals[0]?.id ?? null);

  const isMultiSplit = !!(showGrid && dims);

  const renderTerminal = (tab: ConsoleTab, visible: boolean, isTabFocused: boolean, borderStyle?: React.CSSProperties) => (
    <Suspense fallback={<TerminalPlaceholder />}>
      <TerminalTab
        sessionId={tab.id}
        cwd={tab.cwd}
        command={tab.command}
        args={tab.args}
        env={tab.env}
        initialCommand={tab.initialCommand}
        isVisible={isVisible && visible}
        isFocused={isVisible && visible && isTabFocused}
        onFocus={() => onPaneFocus?.(tab.id)}
        theme={theme}
        fontSize={fontSize}
        fontFamily={fontFamily}
        borderWidth={shellBorderWidth}
        borderStyle={borderStyle}
      />
    </Suspense>
  );

  const renderPaneContent = (tab: ConsoleTab, visible: boolean, isTabFocused: boolean, borderStyle?: React.CSSProperties) => {
    if (tab.type !== 'terminal' && renderCustomPane) {
      return (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            width: '100%',
            height: '100%',
            boxSizing: 'border-box',
            overflow: 'hidden',
            ...borderStyle,
          }}
        >
          {renderCustomPane(tab, isVisible && visible, isVisible && visible && isTabFocused)}
        </div>
      );
    }
    return renderTerminal(tab, visible, isTabFocused, borderStyle);
  };

  // 保持所有存在的可分屏面板（终端 / UI 插件）在同一个单一列表中渲染（key={tab.id} 始终稳定在同一层级），
  // 避免在分屏网格、单屏模式或不同槽位布局切换时发生 React Keyed 卸载与销毁重建。
  if (useTreeMode) {
    const activeLeaves = treeLayout?.leaves ?? [];
    const activeHandles = treeLayout?.handles ?? [];
    const isMultiPane = activeLeaves.length >= 2;
    const leafByTabId = new Map<string, LeafRect>();
    const borderLeafIds = new Set<string>();
    const terminalIdSet = new Set(terminals.map(t => t.id));
    for (const l of activeLeaves) {
      borderLeafIds.add(l.leafId);
      if (l.tabId && terminalIdSet.has(l.tabId)) {
        leafByTabId.set(l.tabId, l);
      }
    }
    const shellBorderSegments = isTreeShellBorderActive
      ? computeShellBorderSegments(activeLeaves, borderLeafIds, shellBorderWidthPx)
      : [];
    const EPS = 1e-4;
    const getLeafPadding = (leaf?: LeafRect) => {
      if (!leaf) return { top: 0, bottom: 0, left: 0, right: 0 };
      const outerPad = isTreeShellBorderActive ? shellBorderWidthPx : 0;
      return {
        top: isTreeShellBorderActive && leaf.y <= EPS ? outerPad : (isMultiPane ? leaf.insetTop : 0),
        bottom: isTreeShellBorderActive && leaf.y + leaf.h >= 100 - EPS ? outerPad : (isMultiPane ? leaf.insetBottom : 0),
        left: isTreeShellBorderActive && leaf.x <= EPS ? outerPad : (isMultiPane ? leaf.insetLeft : 0),
        right: isTreeShellBorderActive && leaf.x + leaf.w >= 100 - EPS ? outerPad : (isMultiPane ? leaf.insetRight : 0),
      };
    };

    const treePanes = terminals.map((tab) => {
      const leaf = splitGroup ? leafByTabId.get(tab.id) : undefined;
      const isSlotted = Boolean(splitGroup && leaf);
      const isTabFocused = Boolean(isSlotted && splitGroup && leaf && leaf.leafId === splitGroup.activeLeafId);
      const appliedBorderStyle: React.CSSProperties | undefined = isSlotted
        ? {
            borderRadius: 0,
            border: 'none',
            padding: 0,
            margin: 0,
            overflow: 'hidden',
          }
        : undefined;
      const animClass =
        isSplitAnimActive && isSlotted && leaf && splitGroup?.lastSplit?.leafId === leaf.leafId
          ? (splitGroup.lastSplit.direction === 'horizontal'
              ? (splitGroup.lastSplit.placeBefore ? 'split-pane-push-horizontal-reverse' : 'split-pane-push-horizontal')
              : (splitGroup.lastSplit.placeBefore ? 'split-pane-push-vertical-reverse' : 'split-pane-push-vertical'))
          : '';
      const paneStateClass = isMultiPane && isSlotted
        ? `split-tree-pane multi ${isTabFocused ? 'focused' : 'unfocused'}`
        : 'split-tree-pane';

      // When shell border is enabled, also reserve outer edge width so borders never cover scrollbars or text.
      const pad = getLeafPadding(leaf);

      return (
        <div
          key={tab.id}
          data-testid={`pane-${tab.id}`}
          data-leaf-id={leaf?.leafId}
          className={animClass ? `${paneStateClass} ${animClass}` : paneStateClass}
          onAnimationEnd={animClass ? handleSplitPaneAnimationEnd : undefined}
          onMouseDown={() => {
            if (isSlotted && splitGroup && leaf) {
              if (onPaneFocusLeaf) {
                onPaneFocusLeaf(splitGroup.id, leaf.leafId, tab.id);
              } else {
                onPaneFocus?.(tab.id);
              }
            }
          }}
          style={{
            display: isSlotted ? 'flex' : 'none',
            flexDirection: 'column',
            position: 'absolute',
            left: isSlotted && leaf ? `${leaf.x}%` : 0,
            top: isSlotted && leaf ? `${leaf.y}%` : 0,
            width: isSlotted && leaf ? `${leaf.w}%` : '100%',
            height: isSlotted && leaf ? `${leaf.h}%` : '100%',
            minWidth: 0,
            minHeight: 0,
            paddingTop: pad.top,
            paddingBottom: pad.bottom,
            paddingLeft: pad.left,
            paddingRight: pad.right,
            boxSizing: 'border-box',
            overflow: 'hidden',
            backgroundColor: 'transparent',
          }}
        >
          {renderPaneContent(tab, isSlotted, isTabFocused, appliedBorderStyle)}
        </div>
      );
    });

    const emptyTreePanes = splitGroup
      ? activeLeaves
          .filter(leaf => !leaf.tabId || !terminals.some(t => t.id === leaf.tabId))
          .map(leaf => {
            const isLeafFocused = leaf.leafId === splitGroup.activeLeafId;
            const isNew = isSplitAnimActive && splitGroup.lastSplit?.leafId === leaf.leafId;
            const animClass = isNew
              ? (splitGroup.lastSplit!.direction === 'horizontal'
                  ? (splitGroup.lastSplit!.placeBefore ? 'split-pane-push-horizontal-reverse' : 'split-pane-push-horizontal')
                  : (splitGroup.lastSplit!.placeBefore ? 'split-pane-push-vertical-reverse' : 'split-pane-push-vertical'))
              : '';
            const pad = getLeafPadding(leaf);
            return (
              <div
                key={`empty-${leaf.leafId}`}
                data-testid={`empty-leaf-${leaf.leafId}`}
                className={`split-empty-pane${isMultiPane ? ' multi' : ''}${isLeafFocused ? ' focused' : ' unfocused'}${animClass ? ` ${animClass}` : ''}`}
                onAnimationEnd={animClass ? handleSplitPaneAnimationEnd : undefined}
                onMouseDown={() => onPaneFocusLeaf?.(splitGroup.id, leaf.leafId, null)}
                style={{
                  position: 'absolute',
                  left: `${leaf.x}%`,
                  top: `${leaf.y}%`,
                  width: `${leaf.w}%`,
                  height: `${leaf.h}%`,
                  minWidth: 0,
                  minHeight: 0,
                  paddingTop: pad.top,
                  paddingBottom: pad.bottom,
                  paddingLeft: pad.left,
                  paddingRight: pad.right,
                  overflow: 'hidden',
                }}
              >
                <div className="split-empty-card">
                  <div className="split-empty-actions">
                    <button
                      type="button"
                      className="split-empty-new-btn"
                      title={t('term.newTerminalTip')}
                      onClick={(e) => {
                        e.stopPropagation();
                        onPaneFocusLeaf?.(splitGroup.id, leaf.leafId, null);
                        if (e.ctrlKey || e.metaKey) {
                          onAddTerminalToLeaf?.(leaf.leafId, true);
                        } else {
                          onAddTerminalToLeaf?.(leaf.leafId);
                        }
                      }}
                    >
                      {t('term.newTerminal')}
                    </button>
                    {onCloseSplitLeaf && (
                      <button
                        type="button"
                        className="split-empty-close-btn"
                        data-testid={`close-split-leaf-${leaf.leafId}`}
                        title={t('proj.layout.closeSplitTip')}
                        onClick={(e) => {
                          e.stopPropagation();
                          onCloseSplitLeaf(splitGroup.id, leaf.leafId);
                        }}
                      >
                        {t('proj.layout.closeSplit')}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
      : [];

    const treeHandles = splitGroup
      ? activeHandles.map(handle => {
          const isHorizontal = handle.direction === 'horizontal';
          const isHighlighted = draggingSplit?.splitId === handle.splitId || hoveredSplitId === handle.splitId;
          const showLine = !isTreeShellBorderActive || isHighlighted;
          const lineBg = isHighlighted
            ? 'var(--accent-purple, #8b5cf6)'
            : (theme === 'day' ? 'rgba(15, 23, 42, 0.12)' : 'rgba(255, 255, 255, 0.08)');
          const lineThickness = isHighlighted ? Math.max(SPLIT_GUTTER_PX, 2) : SPLIT_GUTTER_PX;

          return isHorizontal ? (
            <div
              key={`split-h-${handle.splitId}`}
              data-testid={`tree-split-col-${handle.splitId}`}
              onMouseDown={startTreeDrag(handle)}
              onMouseEnter={() => setHoveredSplitId(handle.splitId)}
              onMouseLeave={() => setHoveredSplitId(prev => (prev === handle.splitId ? null : prev))}
              style={{
                position: 'absolute',
                left: `calc(${handle.x}% - 3px)`,
                top: `calc(${handle.y}% + ${handle.trimStart}px)`,
                height: `calc(${handle.h}% - ${handle.trimStart + handle.trimEnd}px)`,
                width: 6,
                cursor: 'col-resize',
                zIndex: 20,
                display: 'flex',
                justifyContent: 'center',
                backgroundColor: 'transparent',
              }}
            >
              {showLine && (
                <div
                  aria-hidden="true"
                  style={{
                    width: lineThickness,
                    height: '100%',
                    pointerEvents: 'none',
                    backgroundColor: lineBg,
                    transition: 'background-color 120ms ease',
                  }}
                />
              )}
            </div>
          ) : (
            <div
              key={`split-v-${handle.splitId}`}
              data-testid={`tree-split-row-${handle.splitId}`}
              onMouseDown={startTreeDrag(handle)}
              onMouseEnter={() => setHoveredSplitId(handle.splitId)}
              onMouseLeave={() => setHoveredSplitId(prev => (prev === handle.splitId ? null : prev))}
              style={{
                position: 'absolute',
                top: `calc(${handle.y}% - 3px)`,
                left: `calc(${handle.x}% + ${handle.trimStart}px)`,
                width: `calc(${handle.w}% - ${handle.trimStart + handle.trimEnd}px)`,
                height: 6,
                cursor: 'row-resize',
                zIndex: 20,
                display: 'flex',
                alignItems: 'center',
                backgroundColor: 'transparent',
              }}
            >
              {showLine && (
                <div
                  aria-hidden="true"
                  style={{
                    width: '100%',
                    height: lineThickness,
                    pointerEvents: 'none',
                    backgroundColor: lineBg,
                    transition: 'background-color 120ms ease',
                  }}
                />
              )}
            </div>
          );
        })
      : [];

    const shellBorderOverlay = shellBorderSegments.length > 0 ? (
      <div
        data-testid="shell-border-overlay"
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          zIndex: 15,
        }}
      >
        {shellBorderSegments.map((seg) => {
          const half = shellBorderWidthPx / 2;
          if (seg.orientation === 'vertical') {
            const leftStyle = seg.align === 'start'
              ? 0
              : seg.align === 'end'
                ? undefined
                : `calc(${seg.pos}% - ${half}px)`;
            const rightStyle = seg.align === 'end' ? 0 : undefined;
            return (
              <div
                key={seg.id}
                data-testid={`shell-border-seg-${seg.id}`}
                style={{
                  position: 'absolute',
                  left: leftStyle,
                  right: rightStyle,
                  top: `${seg.start}%`,
                  height: `${seg.end - seg.start}%`,
                  width: shellBorderWidthPx,
                  backgroundColor: resolvedShellBorderColor,
                  pointerEvents: 'none',
                }}
              />
            );
          }
          const topStyle = seg.align === 'start'
            ? 0
            : seg.align === 'end'
              ? undefined
              : `calc(${seg.pos}% - ${half}px)`;
          const bottomStyle = seg.align === 'end' ? 0 : undefined;
          return (
            <div
              key={seg.id}
              data-testid={`shell-border-seg-${seg.id}`}
              style={{
                position: 'absolute',
                top: topStyle,
                bottom: bottomStyle,
                left: `calc(${seg.start}% + ${seg.trimStart}px)`,
                width: `calc(${seg.end - seg.start}% - ${seg.trimStart + seg.trimEnd}px)`,
                height: shellBorderWidthPx,
                backgroundColor: resolvedShellBorderColor,
                pointerEvents: 'none',
              }}
            />
          );
        })}
      </div>
    ) : null;

    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: splitGroup ? 'flex' : 'none',
          flexDirection: 'column',
          backgroundColor: 'transparent',
          boxSizing: 'border-box',
          overflow: 'hidden',
          padding: 0,
          margin: 0,
        }}
      >
        <div
          ref={treeContainerRef}
          className={`split-tree-container${isMultiPane ? ' multi' : ''}`}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            position: 'relative',
            overflow: 'hidden',
            backgroundColor: 'transparent',
          }}
        >
          {treePanes}
          {emptyTreePanes}
          {shellBorderOverlay}
          {treeHandles}
          {draggingSplit && (
            <div
              data-testid="split-drag-overlay"
              style={{
                position: 'fixed',
                inset: 0,
                zIndex: 9999,
                cursor: draggingSplit.direction === 'horizontal' ? 'col-resize' : 'row-resize',
                userSelect: 'none',
                backgroundColor: 'transparent',
              }}
            />
          )}
        </div>
      </div>
    );
  }

  const terminalPanes = terminals.map((tab) => {
    if (dims) {
      const slotIdx = activeSlots.findIndex(s => s?.id === tab.id);
      const isSlotted = slotIdx !== -1;
      const areaName = isSlotted && areas ? String.fromCharCode(97 + slotIdx) : undefined;
      const isTabFocused = isSlotted && tab.id === effectiveFocusTabId;
      const appliedBorderStyle = isMultiSplit && isSlotted && shellBorderEnabled && areaName
        ? (computeCollapsedBorders(areaName, areas ?? '"a"', activeSlots, shellBorderColor || '#8b5cf6', shellBorderWidth || '1px') as React.CSSProperties)
        : undefined;

      return (
        <div
          key={tab.id}
          data-testid={`pane-${tab.id}`}
          onClick={() => { if (isSlotted) onPaneFocus?.(tab.id); }}
          style={{
            display: isSlotted ? 'flex' : 'none',
            flexDirection: 'column',
            minWidth: 0,
            minHeight: 0,
            overflow: isMultiSplit ? 'visible' : 'hidden',
            backgroundColor: 'var(--terminal-bg, #1E1F22)',
            gridArea: areaName,
          }}
        >
          {renderPaneContent(tab, isSlotted, isTabFocused, appliedBorderStyle)}
        </div>
      );
    }

    const isTabVisible = tab.id === activeTabId;
    const isTabFocused = isTabVisible && tab.id === effectiveFocusTabId;

    return (
      <div
        key={tab.id}
        data-testid={`pane-${tab.id}`}
        onClick={() => { onPaneFocus?.(tab.id); }}
        style={{
          display: isTabVisible ? 'flex' : 'none',
          flexDirection: 'column',
          minWidth: 0,
          minHeight: 0,
          overflow: 'hidden',
          backgroundColor: 'var(--terminal-bg, #1E1F22)',
          flex: 1,
        }}
      >
        {renderPaneContent(tab, isTabVisible, isTabFocused)}
      </div>
    );
  });

  // 在分屏模式下，如果有空槽位，渲染对应的占位 "+ 新派生" 按钮
  const emptyPanes = dims
    ? activeSlots.map((tab, slotIdx) => {
        if (tab !== null) return null;
        const areaName = areas ? String.fromCharCode(97 + slotIdx) : undefined;
        return (
          <div
            key={`empty-${slotIdx}`}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              minWidth: 0,
              minHeight: 0,
              overflow: 'hidden',
              backgroundColor: 'var(--terminal-bg, #1E1F22)',
              gridArea: areaName,
            }}
          >
            <button
              title={t('term.newTerminalTip')}
              onClick={(e) => {
                if (e.ctrlKey || e.metaKey) {
                  onAddTerminal?.(slotIdx, true);
                } else {
                  onAddTerminal?.(slotIdx);
                }
              }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                fontSize: '0.82rem',
                borderRadius: 'var(--radius-sm, 6px)',
                cursor: 'pointer',
                backgroundColor: 'var(--bg-elevated, #18181b)',
                border: '1px dashed var(--border-subtle, #3e3e42)',
                color: 'var(--text-tertiary, #71717a)',
                userSelect: 'none',
              }}
            >
              {t('term.addSlot')}
            </button>
          </div>
        );
      }).filter(Boolean)
    : [];

  return (
    <div style={{
      flex: 1,
      minHeight: 0,
      display: (showGrid || terminals.some(t => t.id === activeTabId)) ? 'flex' : 'none',
      flexDirection: 'column',
      backgroundColor: 'var(--terminal-bg, #1E1F22)',
      boxSizing: 'border-box',
      overflow: 'hidden',
      padding: (showGrid && dims) ? '0 1px 1.5px 0' : 0,
    }}>
      <SplitGrid
        cols={dims?.cols ?? 1}
        rows={dims?.rows ?? 1}
        areas={areas ?? '"a"'}
        grid={!!dims}
        layoutKey={layoutMode}
        projectId={projectId}
        initialWeightsMap={initialSplitWeightsMap}
        onWeightsChange={onSplitWeightsChange}
      >
        {terminalPanes}
        {emptyPanes}
      </SplitGrid>
    </div>
  );
}
