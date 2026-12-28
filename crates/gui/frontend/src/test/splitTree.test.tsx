import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, renderHook, act } from '@testing-library/react';
import {
  MAX_SPLIT_COLS,
  MAX_SPLIT_ROWS,
  SPLIT_GUTTER_HALF_PX,
  canSplitLeaf,
  collectLeaves,
  computeShellBorderSegments,
  computeTreeLayout,
  countHorizontalPanes,
  countVerticalPanes,
  createGroup,
  moveGroupInList,
  parseSplitState,
  popOutLeafFromGroups,
  removeLeafFromNode,
  reorderLeafTabsInGroup,
  replaceLeafTab,
  serializeSplitState,
  splitLeaf,
} from '../splitTree';
import { useTabs } from '../hooks/useTabs';
import { SplitButtons } from '../components/LayoutSelector';
import { I18nProvider } from '../I18nContext';
import { DialogProvider } from '../DialogContext';

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <I18nProvider>
    <DialogProvider>{children}</DialogProvider>
  </I18nProvider>
);

describe('splitTree core logic', () => {
  it('splits a selected leaf evenly into [existing, empty] with 50/50 rects', () => {
    const grp = createGroup('t1');
    const firstLeafId = grp.activeLeafId;

    const res = splitLeaf(grp.root, firstLeafId, 'horizontal', 'leaf-2', 'split-1');
    expect(res).not.toBeNull();

    const layout = computeTreeLayout(res!.root);
    expect(layout.leaves).toHaveLength(2);
    expect(layout.leaves[0]).toMatchObject({ leafId: firstLeafId, tabId: 't1', x: 0, y: 0, w: 50, h: 100 });
    expect(layout.leaves[1]).toMatchObject({ leafId: 'leaf-2', tabId: null, x: 50, y: 0, w: 50, h: 100 });
    expect(layout.handles).toHaveLength(1);
    expect(layout.handles[0]).toMatchObject({ splitId: 'split-1', direction: 'horizontal', x: 50, y: 0, h: 100 });
  });

  it('supports nested horizontal and vertical splits', () => {
    const grp = createGroup('t1');
    const l1 = grp.activeLeafId;
    const hSplit = splitLeaf(grp.root, l1, 'horizontal', 'l2', 's-h')!;
    const vSplit = splitLeaf(hSplit.root, 'l2', 'vertical', 'l3', 's-v')!;

    expect(countHorizontalPanes(vSplit.root)).toBe(2);
    expect(countVerticalPanes(vSplit.root)).toBe(2);

    const layout = computeTreeLayout(vSplit.root);
    expect(layout.leaves).toHaveLength(3);
    expect(layout.leaves[0]).toMatchObject({ leafId: l1, x: 0, y: 0, w: 50, h: 100, insetTop: 0, insetRight: SPLIT_GUTTER_HALF_PX, insetBottom: 0, insetLeft: 0 });
    expect(layout.leaves[1]).toMatchObject({ leafId: 'l2', x: 50, y: 0, w: 50, h: 50, insetTop: 0, insetRight: 0, insetBottom: SPLIT_GUTTER_HALF_PX, insetLeft: SPLIT_GUTTER_HALF_PX });
    expect(layout.leaves[2]).toMatchObject({ leafId: 'l3', x: 50, y: 50, w: 50, h: 50, insetTop: SPLIT_GUTTER_HALF_PX, insetRight: 0, insetBottom: 0, insetLeft: SPLIT_GUTTER_HALF_PX });
    // Vertical child handle trims its left end so it never overlaps the parent horizontal handle
    const hHandle = layout.handles.find(h => h.splitId === 's-h')!;
    const vHandle = layout.handles.find(h => h.splitId === 's-v')!;
    expect(hHandle).toMatchObject({ trimStart: 0, trimEnd: 0 });
    expect(vHandle).toMatchObject({ trimStart: SPLIT_GUTTER_HALF_PX, trimEnd: 0 });
  });

  it('enforces max 8 horizontal panes and max 8 vertical panes independently', () => {
    const grp = createGroup('t1');
    let root = grp.root;
    let targetLeafId = grp.activeLeafId;

    for (let i = 1; i < MAX_SPLIT_COLS; i++) {
      expect(canSplitLeaf(root, targetLeafId, 'horizontal')).toBe(true);
      const next = splitLeaf(root, targetLeafId, 'horizontal')!;
      root = next.root;
      targetLeafId = next.newLeafId;
    }

    expect(countHorizontalPanes(root)).toBe(MAX_SPLIT_COLS);
    expect(canSplitLeaf(root, targetLeafId, 'horizontal')).toBe(false);
    // Vertical splitting is still allowed independently
    expect(canSplitLeaf(root, targetLeafId, 'vertical')).toBe(true);

    // Build vertical chain up to MAX_SPLIT_ROWS
    let vRoot = createGroup('v1').root;
    let vLeaf = collectLeaves(vRoot)[0].id;
    for (let i = 1; i < MAX_SPLIT_ROWS; i++) {
      expect(canSplitLeaf(vRoot, vLeaf, 'vertical')).toBe(true);
      const next = splitLeaf(vRoot, vLeaf, 'vertical')!;
      vRoot = next.root;
      vLeaf = next.newLeafId;
    }
    expect(countVerticalPanes(vRoot)).toBe(MAX_SPLIT_ROWS);
    expect(canSplitLeaf(vRoot, vLeaf, 'vertical')).toBe(false);
    expect(canSplitLeaf(vRoot, vLeaf, 'horizontal')).toBe(true);
  });

  it('collapses parent branch when removing a leaf', () => {
    const grp = createGroup('t1');
    const l1 = grp.activeLeafId;
    const hSplit = splitLeaf(grp.root, l1, 'horizontal', 'l2', 's1')!;
    const collapsed = removeLeafFromNode(hSplit.root, 'l2');
    expect(collapsed).toEqual({ type: 'leaf', id: l1, tabId: 't1' });
  });

  it('round-trips v2 serialized split groups and migrates legacy layouts', () => {
    const g1 = createGroup('a', 'grp-1');
    const split1 = splitLeaf(g1.root, g1.activeLeafId, 'horizontal', 'leaf-b', 's-1')!;
    const grp1 = { ...g1, root: split1.root, activeLeafId: 'leaf-b' };
    const grp2 = createGroup('c', 'grp-2');

    const raw = serializeSplitState([grp1, grp2], 'grp-1');
    const idMap = new Map([['a', 'na'], ['c', 'nc']]);
    const restored = parseSplitState(raw, idMap, undefined, ['na', 'nc']);

    expect(restored).not.toBeNull();
    expect(restored!.groups).toHaveLength(2);
    expect(restored!.activeGroupId).toBe('grp-1');
    expect(collectLeaves(restored!.groups[0].root).map(l => l.tabId)).toEqual(['na', null]);
    expect(collectLeaves(restored!.groups[1].root).map(l => l.tabId)).toEqual(['nc']);

    // Legacy "2x1" migration
    const legacy = parseSplitState('2x1', new Map([['old-1', 't1'], ['old-2', 't2']]), ['old-2', 'old-1'], ['t1', 't2']);
    expect(legacy).not.toBeNull();
    expect(legacy!.groups).toHaveLength(1);
    expect(collectLeaves(legacy!.groups[0].root).map(l => l.tabId)).toEqual(['t2', 't1']);

    // Legacy "2x2" migration -> 2 rows x 2 cols
    const legacy2x2 = parseSplitState('2x2', new Map([['o1', 'n1'], ['o2', 'n2']]), ['o1', null, null, 'o2'], ['n1', 'n2']);
    expect(legacy2x2).not.toBeNull();
    expect(countHorizontalPanes(legacy2x2!.groups[0].root)).toBe(2);
    expect(countVerticalPanes(legacy2x2!.groups[0].root)).toBe(2);
    expect(collectLeaves(legacy2x2!.groups[0].root).map(l => l.tabId)).toEqual(['n1', null, null, 'n2']);
  });

  it('reorders leaf contents within a group while keeping topology and active content', () => {
    const g1 = createGroup('t1', 'grp-1');
    const l1 = g1.activeLeafId;
    const s1 = splitLeaf(g1.root, l1, 'horizontal', 'l2', 'sp-1')!;
    const s2 = splitLeaf(s1.root, 'l2', 'vertical', 'l3', 'sp-2')!;
    const withTabs = replaceLeafTab(replaceLeafTab(s2.root, 'l2', 't2'), 'l3', 't3');
    const group = {
      id: 'grp-1',
      root: withTabs,
      activeLeafId: 'l2',
      lastSplit: { leafId: 'l3', direction: 'vertical' as const, seq: 1 },
    };

    // Moving t1 after t3 -> [t2, t3, t1], activeLeafId follows t2 to l1
    const reordered = reorderLeafTabsInGroup(group, l1, 'l3', true)!;
    expect(reordered).not.toBeNull();
    expect(collectLeaves(reordered.root).map(l => [l.id, l.tabId])).toEqual([
      [l1, 't2'],
      ['l2', 't3'],
      ['l3', 't1'],
    ]);
    expect(reordered.activeLeafId).toBe(l1);
    expect(reordered.lastSplit).toBeNull();

    // No-op move returns null
    expect(reorderLeafTabsInGroup(group, l1, 'l2', false)).toBeNull();
  });

  it('moves split groups before or after without nesting', () => {
    const g1 = createGroup('t1', 'g1');
    const g2 = createGroup('t2', 'g2');
    const g3 = createGroup('t3', 'g3');
    const list = [g1, g2, g3];

    expect(moveGroupInList(list, 'g1', 'g3', true).map(g => g.id)).toEqual(['g2', 'g3', 'g1']);
    expect(moveGroupInList(list, 'g3', 'g1', false).map(g => g.id)).toEqual(['g3', 'g1', 'g2']);
    expect(moveGroupInList(list, 'g1', 'g2', false)).toBe(list);
  });

  it('places new split pane before target when placeBefore is true', () => {
    const grp = createGroup('t1');
    const firstLeafId = grp.activeLeafId;

    const hRes = splitLeaf(grp.root, firstLeafId, 'horizontal', 'leaf-left', 'split-h', true)!;
    const hLayout = computeTreeLayout(hRes.root);
    expect(hLayout.leaves[0]).toMatchObject({ leafId: 'leaf-left', tabId: null, x: 0, y: 0, w: 50, h: 100 });
    expect(hLayout.leaves[1]).toMatchObject({ leafId: firstLeafId, tabId: 't1', x: 50, y: 0, w: 50, h: 100 });

    const vRes = splitLeaf(grp.root, firstLeafId, 'vertical', 'leaf-top', 'split-v', true)!;
    const vLayout = computeTreeLayout(vRes.root);
    expect(vLayout.leaves[0]).toMatchObject({ leafId: 'leaf-top', tabId: null, x: 0, y: 0, w: 100, h: 50 });
    expect(vLayout.leaves[1]).toMatchObject({ leafId: firstLeafId, tabId: 't1', x: 0, y: 50, w: 100, h: 50 });
  });

  it('pops leaves out of a group before or after based on position', () => {
    // 2-pane group [t1, t2]
    const g2 = createGroup('t1', 'g2');
    const l1 = g2.activeLeafId;
    const s = splitLeaf(g2.root, l1, 'horizontal', 'l2', 'sp-1')!;
    const twoPane = { ...g2, root: replaceLeafTab(s.root, 'l2', 't2'), activeLeafId: l1 };

    // First half (idx 0) pops before
    const popFirst = popOutLeafFromGroups([twoPane], 'g2', l1)!;
    expect(popFirst.groups.map(g => collectLeaves(g.root).map(l => l.tabId))).toEqual([['t1'], ['t2']]);
    expect(popFirst.poppedGroup.id).toBe(popFirst.groups[0].id);

    // Second half (idx 1) pops after
    const popSecond = popOutLeafFromGroups([twoPane], 'g2', 'l2')!;
    expect(popSecond.groups.map(g => collectLeaves(g.root).map(l => l.tabId))).toEqual([['t1'], ['t2']]);
    expect(popSecond.poppedGroup.id).toBe(popSecond.groups[1].id);

    // 3-pane group [t1, t2, t3]
    const s2 = splitLeaf(twoPane.root, 'l2', 'vertical', 'l3', 'sp-2')!;
    const threePane = { ...twoPane, root: replaceLeafTab(s2.root, 'l3', 't3'), activeLeafId: 'l2' };
    const popMid = popOutLeafFromGroups([threePane], 'g2', 'l2')!;
    expect(popMid.groups.map(g => collectLeaves(g.root).map(l => l.tabId))).toEqual([['t2'], ['t1', 't3']]);
    const popLast = popOutLeafFromGroups([threePane], 'g2', 'l3')!;
    expect(popLast.groups.map(g => collectLeaves(g.root).map(l => l.tabId))).toEqual([['t1', 't2'], ['t3']]);

    // Single-pane group cannot pop out
    const single = createGroup('solo', 'g-solo');
    expect(popOutLeafFromGroups([single], 'g-solo', single.activeLeafId)).toBeNull();
  });
});

describe('useTabs split groups workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('creates empty split pane, targets it with new terminal, and keeps split on close', () => {
    const { result } = renderHook(() => useTabs('/demo'), { wrapper });

    // Start with one terminal
    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    const t1 = result.current.terminals[0].id;
    expect(result.current.splitGroups).toHaveLength(1);

    // Split horizontally -> group now has [t1, null], active leaf is the new empty slot
    let ok = false;
    act(() => {
      ok = result.current.splitPane('horizontal');
    });
    expect(ok).toBe(true);
    const group = result.current.activeGroup!;
    const leaves = collectLeaves(group.root);
    expect(leaves).toHaveLength(2);
    expect(leaves[0].tabId).toBe(t1);
    expect(leaves[1].tabId).toBeNull();
    expect(group.activeLeafId).toBe(leaves[1].id);
    expect(group.lastSplit?.leafId).toBe(leaves[1].id);
    expect(group.lastSplit?.direction).toBe('horizontal');

    // Add a terminal into the targeted empty leaf
    act(() => {
      result.current.handleAddRawTerminal(false, undefined, undefined, leaves[1].id);
    });
    const t2 = result.current.terminals.find(t => t.id !== t1)!.id;
    expect(collectLeaves(result.current.activeGroup!.root).map(l => l.tabId)).toEqual([t1, t2]);

    // Closing t2 (Ctrl+W) clears the window only, preserving the 2-pane split structure!
    act(() => {
      result.current.removeTabById(t2);
    });
    expect(result.current.splitGroups).toHaveLength(1);
    expect(collectLeaves(result.current.activeGroup!.root).map(l => l.tabId)).toEqual([t1, null]);
    expect(result.current.activeTabId).toBe('');
  });

  it('creates a new group instead of auto-filling an empty active split pane when no targetLeafId is given', () => {
    const { result } = renderHook(() => useTabs('/demo'), { wrapper });

    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    const g1Id = result.current.activeGroupId!;
    const t1 = result.current.terminals[0].id;

    // Split group 1 -> [t1, null], with the empty leaf currently active
    act(() => {
      result.current.splitPane('horizontal');
    });
    expect(result.current.activeLeaf?.tabId).toBeNull();

    // Creating a terminal without targetLeafId creates group 2 and leaves group 1 untouched
    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    expect(result.current.splitGroups).toHaveLength(2);
    const g1 = result.current.splitGroups.find(g => g.id === g1Id)!;
    expect(collectLeaves(g1.root).map(l => l.tabId)).toEqual([t1, null]);
    expect(result.current.activeGroupId).not.toBe(g1Id);
  });

  it('supports multiple independent split groups in the same project', () => {
    const { result } = renderHook(() => useTabs('/demo'), { wrapper });

    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    const g1Id = result.current.activeGroupId!;
    const t1 = result.current.terminals[0].id;

    // Split group 1
    act(() => {
      result.current.splitPane('horizontal');
    });
    const g1Leaves = collectLeaves(result.current.activeGroup!.root);
    expect(g1Leaves).toHaveLength(2);

    // Switch focus back to t1 (non-empty), then spawn a new terminal -> creates group 2
    act(() => {
      result.current.focusGroup(g1Id, g1Leaves[0].id);
    });
    expect(result.current.activeTabId).toBe(t1);
    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    expect(result.current.splitGroups).toHaveLength(2);
    const g2Id = result.current.activeGroupId!;
    expect(g2Id).not.toBe(g1Id);

    // Switch back to group 1 -> still has 2 panes intact
    act(() => {
      result.current.focusGroup(g1Id);
    });
    expect(collectLeaves(result.current.activeGroup!.root)).toHaveLength(2);
  });

  it('creates an empty two-pane group when splitting from overview', () => {
    const { result } = renderHook(() => useTabs('/demo'), { wrapper });
    expect(result.current.activeGroup).toBeNull();

    act(() => {
      result.current.splitPane('vertical');
    });
    expect(result.current.splitGroups).toHaveLength(1);
    expect(result.current.activeGroup).not.toBeNull();
    const leaves = collectLeaves(result.current.activeGroup!.root);
    expect(leaves).toHaveLength(2);
    expect(leaves.every(l => l.tabId === null)).toBe(true);
    expect(result.current.activeGroup!.lastSplit?.direction).toBe('vertical');
  });

  it('enforces max 8 limit via useTabs.splitPane and disables corresponding SplitButtons', () => {
    const { result } = renderHook(() => useTabs('/demo'), { wrapper });

    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    for (let i = 1; i < MAX_SPLIT_COLS; i++) {
      let ok = false;
      act(() => {
        ok = result.current.splitPane('horizontal');
      });
      expect(ok).toBe(true);
    }
    expect(result.current.horizontalCount).toBe(8);
    expect(result.current.canSplitHorizontal).toBe(false);
    expect(result.current.canSplitVertical).toBe(true);

    let blocked = true;
    act(() => {
      blocked = result.current.splitPane('horizontal');
    });
    expect(blocked).toBe(false);

    const onSplit = vi.fn();
    const { getByTestId } = render(
      <I18nProvider>
        <SplitButtons
          onSplit={onSplit}
          canSplitHorizontal={result.current.canSplitHorizontal}
          canSplitVertical={result.current.canSplitVertical}
          horizontalCount={result.current.horizontalCount}
          verticalCount={result.current.verticalCount}
        />
      </I18nProvider>
    );

    const hBtn = getByTestId('split-horizontal-btn') as HTMLButtonElement;
    const vBtn = getByTestId('split-vertical-btn') as HTMLButtonElement;
    expect(hBtn.disabled).toBe(true);
    expect(vBtn.disabled).toBe(false);
    fireEvent.click(vBtn);
    expect(onSplit).toHaveBeenCalledWith('vertical');
  });

  it('closes empty and occupied split panes cleanly and falls back when closing the last pane', () => {
    const { result } = renderHook(() => useTabs('/demo'), { wrapper });

    // Create t1 and split horizontally -> [t1, empty]
    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    const t1 = result.current.terminals[0].id;
    const grpId = result.current.activeGroupId!;
    act(() => {
      result.current.splitPane('horizontal');
    });
    const [, emptyLeaf] = collectLeaves(result.current.activeGroup!.root);
    expect(collectLeaves(result.current.activeGroup!.root)).toHaveLength(2);

    // Closing empty leaf collapses group back to single pane [t1]
    act(() => {
      result.current.closeSplitPane(grpId, emptyLeaf.id);
    });
    expect(collectLeaves(result.current.activeGroup!.root).map(l => l.tabId)).toEqual([t1]);
    expect(result.current.activeTabId).toBe(t1);

    // Split again and populate second pane with t2, then close occupied pane directly (Ctrl+Shift+W behavior)
    act(() => {
      result.current.splitPane('vertical');
    });
    const secondLeaf = collectLeaves(result.current.activeGroup!.root)[1];
    act(() => {
      result.current.handleAddRawTerminal(false, undefined, undefined, secondLeaf.id);
    });
    const t2 = result.current.terminals.find(t => t.id !== t1)!.id;
    expect(result.current.terminals).toHaveLength(2);

    let removed: string | null = null;
    act(() => {
      removed = result.current.closeSplitPane(grpId, secondLeaf.id);
    });
    expect(removed).toBe(t2);
    expect(result.current.terminals.map(t => t.id)).toEqual([t1]);
    expect(collectLeaves(result.current.activeGroup!.root).map(l => l.tabId)).toEqual([t1]);

    // Closing the last remaining pane removes the group and falls back to overview
    const lastLeaf = collectLeaves(result.current.activeGroup!.root)[0];
    act(() => {
      result.current.closeSplitPane(grpId, lastLeaf.id);
    });
    expect(result.current.splitGroups).toHaveLength(0);
    expect(result.current.activeGroupId).toBeNull();
    expect(result.current.activeTabId).toBe('overview');
  });

  it('reorders leaves within a group and moves groups before/after via useTabs', () => {
    const { result } = renderHook(() => useTabs('/demo'), { wrapper });

    // Create group 1 with [t1, t2]
    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    const g1Id = result.current.activeGroupId!;
    const t1 = result.current.terminals[0].id;
    act(() => {
      result.current.splitPane('horizontal');
    });
    const [, emptyLeaf] = collectLeaves(result.current.activeGroup!.root);
    act(() => {
      result.current.handleAddRawTerminal(false, undefined, undefined, emptyLeaf.id);
    });
    const t2 = result.current.terminals.find(t => t.id !== t1)!.id;

    // Create group 2 with [t3]
    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    const g2Id = result.current.activeGroupId!;
    expect(result.current.splitGroups.map(g => g.id)).toEqual([g1Id, g2Id]);

    // Move t1 after t2 inside group 1; active leaf follows t2
    act(() => {
      result.current.focusGroup(g1Id, collectLeaves(result.current.splitGroups[0].root)[1].id);
    });
    const [l1, l2] = collectLeaves(result.current.splitGroups[0].root);
    act(() => {
      result.current.moveLeafInGroup(g1Id, l1.id, l2.id, true);
    });
    expect(collectLeaves(result.current.splitGroups[0].root).map(l => l.tabId)).toEqual([t2, t1]);
    expect(result.current.activeLeaf?.tabId).toBe(t2);

    // Move group 2 before group 1
    act(() => {
      result.current.moveSplitGroup(g2Id, g1Id, false);
    });
    expect(result.current.splitGroups.map(g => g.id)).toEqual([g2Id, g1Id]);
  });

  it('passes ctrl-click reverse split flag from SplitButtons and supports reverse splitPane', () => {
    const { result } = renderHook(() => useTabs('/demo'), { wrapper });
    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    const t1 = result.current.terminals[0].id;
    act(() => {
      result.current.splitPane('horizontal', true);
    });
    const leaves = collectLeaves(result.current.activeGroup!.root);
    expect(leaves.map(l => l.tabId)).toEqual([null, t1]);
    expect(result.current.activeGroup!.lastSplit?.placeBefore).toBe(true);

    const onSplit = vi.fn();
    const { getByTestId } = render(
      <I18nProvider>
        <SplitButtons
          onSplit={onSplit}
          canSplitHorizontal={true}
          canSplitVertical={true}
          horizontalCount={2}
          verticalCount={1}
        />
      </I18nProvider>
    );
    fireEvent.click(getByTestId('split-horizontal-btn'));
    expect(onSplit).toHaveBeenLastCalledWith('horizontal');
    fireEvent.click(getByTestId('split-horizontal-btn'), { ctrlKey: true });
    expect(onSplit).toHaveBeenLastCalledWith('horizontal', true);
    fireEvent.click(getByTestId('split-vertical-btn'), { ctrlKey: true });
    expect(onSplit).toHaveBeenLastCalledWith('vertical', true);
  });

  it('pops a leaf out via useTabs.popOutLeaf and focuses the new standalone group', () => {
    const { result } = renderHook(() => useTabs('/demo'), { wrapper });
    act(() => {
      result.current.handleAddRawTerminal(false);
    });
    const g1Id = result.current.activeGroupId!;
    const t1 = result.current.terminals[0].id;
    act(() => {
      result.current.splitPane('horizontal');
    });
    const [, emptyLeaf] = collectLeaves(result.current.activeGroup!.root);
    act(() => {
      result.current.handleAddRawTerminal(false, undefined, undefined, emptyLeaf.id);
    });
    const t2 = result.current.terminals.find(t => t.id !== t1)!.id;
    const [l1] = collectLeaves(result.current.activeGroup!.root);

    let ok = false;
    act(() => {
      ok = result.current.popOutLeaf(g1Id, l1.id);
    });
    expect(ok).toBe(true);
    expect(result.current.splitGroups).toHaveLength(2);
    expect(result.current.splitGroups.map(g => collectLeaves(g.root).map(l => l.tabId))).toEqual([[t1], [t2]]);
    expect(result.current.activeGroupId).toBe(result.current.splitGroups[0].id);
    expect(result.current.activeTabId).toBe(t1);
  });
});

vi.mock('../components/TerminalTab', () => ({
  TerminalTab: ({ sessionId, isVisible }: { sessionId: string; isVisible: boolean }) => (
    <div data-testid={`mock-term-${sessionId}`} data-visible={String(isVisible)}>
      {sessionId}
    </div>
  ),
}));

describe('TerminalPanel SplitTree rendering', () => {
  it('renders empty split pane with "+ 新终端" button, push-in animation, and drag resizing', async () => {
    const { TerminalPanel } = await import('../components/TerminalPanel');
    const grp = createGroup('t1', 'grp-1');
    const firstLeaf = grp.activeLeafId;
    const split = splitLeaf(grp.root, firstLeaf, 'horizontal', 'leaf-empty', 'split-h1')!;
    const activeGroup = {
      ...grp,
      root: split.root,
      activeLeafId: 'leaf-empty',
      lastSplit: { leafId: 'leaf-empty', direction: 'horizontal' as const, seq: 1 },
    };
    const onAddTerminalToLeaf = vi.fn();
    const onCloseSplitLeaf = vi.fn();
    const onSplitRatioChange = vi.fn();

    const { container, getByTestId, findByText } = render(
      <I18nProvider>
        <TerminalPanel
          terminals={[{ id: 't1', title: 'T1', type: 'terminal', cwd: '/demo' }]}
          activeTabId=""
          layoutMode={null}
          showGrid={false}
          splitGroup={activeGroup}
          onAddTerminalToLeaf={onAddTerminalToLeaf}
          onCloseSplitLeaf={onCloseSplitLeaf}
          onSplitRatioChange={onSplitRatioChange}
          isVisible={true}
        />
      </I18nProvider>
    );

    const newTermBtn = await findByText('+ 新终端');
    fireEvent.click(newTermBtn);
    expect(onAddTerminalToLeaf).toHaveBeenCalledWith('leaf-empty');

    const closeSplitBtn = getByTestId('close-split-leaf-leaf-empty');
    fireEvent.click(closeSplitBtn);
    expect(onCloseSplitLeaf).toHaveBeenCalledWith('grp-1', 'leaf-empty');

    const emptyPane = getByTestId('empty-leaf-leaf-empty');
    expect(emptyPane.className).toContain('split-pane-push-horizontal');
    expect(emptyPane.className).toContain('focused');

    const treeContainer = container.querySelector('.split-tree-container')!;
    vi.spyOn(treeContainer, 'getBoundingClientRect').mockReturnValue({
      width: 1000, height: 600, left: 0, top: 0, right: 1000, bottom: 600, x: 0, y: 0,
      toJSON: () => ({}),
    } as DOMRect);

    const handle = getByTestId('tree-split-col-split-h1');
    fireEvent.mouseDown(handle, { clientX: 500, button: 0 });
    fireEvent.mouseMove(window, { clientX: 700 });
    fireEvent.mouseUp(window);

    expect(onSplitRatioChange).toHaveBeenCalledTimes(1);
    const [gid, sid, ratios] = onSplitRatioChange.mock.calls[0];
    expect(gid).toBe('grp-1');
    expect(sid).toBe('split-h1');
    expect(ratios[0]).toBeCloseTo(1.4, 2);
    expect(ratios[1]).toBeCloseTo(0.6, 2);
  });

  it('keeps terminal panes mounted (hidden) when switching between split groups', async () => {
    const { TerminalPanel } = await import('../components/TerminalPanel');
    const g1 = createGroup('t1', 'grp-1');
    const g2 = createGroup('t2', 'grp-2');
    const terminals = [
      { id: 't1', title: 'T1', type: 'terminal' as const, cwd: '/demo' },
      { id: 't2', title: 'T2', type: 'terminal' as const, cwd: '/demo' },
    ];

    const { getByTestId, rerender } = render(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId="t1"
          layoutMode={null}
          showGrid={false}
          splitGroup={g1}
          isVisible={true}
        />
      </I18nProvider>
    );

    const pane1 = getByTestId('pane-t1');
    const pane2 = getByTestId('pane-t2');
    expect(pane1.style.display).toBe('flex');
    expect(pane2.style.display).toBe('none');

    rerender(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId="t2"
          layoutMode={null}
          showGrid={false}
          splitGroup={g2}
          isVisible={true}
        />
      </I18nProvider>
    );

    // Same DOM node instances remain mounted (no unmount/remount)
    expect(getByTestId('pane-t1')).toBe(pane1);
    expect(getByTestId('pane-t2')).toBe(pane2);
    expect(pane1.style.display).toBe('none');
    expect(pane2.style.display).toBe('flex');
  });

  it('computes non-overlapping shell border segments and skips empty panes', () => {
    const grp = createGroup('t1', 'grp-1');
    const firstLeaf = grp.activeLeafId;
    const hSplit = splitLeaf(grp.root, firstLeaf, 'horizontal', 'l2', 's-h')!;
    const vSplit = splitLeaf(hSplit.root, 'l2', 'vertical', 'l3', 's-v')!;
    // Leaves: firstLeaf (t1, left full), l2 (t2, right top), l3 (empty, right bottom)
    const populated = replaceLeafTab(vSplit.root, 'l2', 't2');

    const layout = computeTreeLayout(populated, 2);
    const occupied = new Set([firstLeaf, 'l2']);
    const segs = computeShellBorderSegments(layout.leaves, occupied, 2);

    // Expect 3 vertical lines (x=0 [0..100], x=50 [0..100], x=100 [0..50])
    const verticals = segs.filter(s => s.orientation === 'vertical');
    expect(verticals).toHaveLength(3);
    expect(verticals.find(v => v.pos === 100)).toMatchObject({ start: 0, end: 50, align: 'end' });
    // Center vertical line at x=50 spans [0, 100] once (merged, never duplicated)
    expect(verticals.filter(v => v.pos === 50)).toHaveLength(1);

    // Horizontal top y=0 is split cleanly around center vertical line x=50
    const topSegs = segs.filter(s => s.orientation === 'horizontal' && s.pos === 0);
    expect(topSegs).toHaveLength(2);
    expect(topSegs[0]).toMatchObject({ start: 0, end: 50, trimStart: 2, trimEnd: 1 });
    expect(topSegs[1]).toMatchObject({ start: 50, end: 100, trimStart: 1, trimEnd: 2 });

    // Right-bottom empty leaf contributes no bottom edge (y=100 only covers [0..50])
    const bottomSegs = segs.filter(s => s.orientation === 'horizontal' && s.pos === 100);
    expect(bottomSegs).toHaveLength(1);
    expect(bottomSegs[0]).toMatchObject({ start: 0, end: 50, trimStart: 2, trimEnd: 1 });

    // Middle divider y=50 only covers [50..100] and trims around vertical lines at 50 and 100
    const midSegs = segs.filter(s => s.orientation === 'horizontal' && s.pos === 50);
    expect(midSegs).toHaveLength(1);
    expect(midSegs[0]).toMatchObject({ start: 50, end: 100, trimStart: 1, trimEnd: 2 });
  });

  it('renders shell border overlay on empty panes and single-pane groups when enabled', async () => {
    const { TerminalPanel } = await import('../components/TerminalPanel');
    const grp = createGroup('t1', 'grp-1');
    const firstLeaf = grp.activeLeafId;
    const split = splitLeaf(grp.root, firstLeaf, 'horizontal', 'l2', 's-h1')!;
    const groupWithEmpty = {
      ...grp,
      root: split.root,
      activeLeafId: 'l2',
    };
    const terminals = [{ id: 't1', title: 'T1', type: 'terminal' as const, cwd: '/demo' }];

    const { getByTestId, rerender } = render(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId="t1"
          layoutMode={null}
          showGrid={false}
          splitGroup={groupWithEmpty}
          shellBorderEnabled={true}
          shellBorderColor="#8b5cf6"
          shellBorderWidth="2px"
          isVisible={true}
        />
      </I18nProvider>
    );

    // Outer frame spans 0..100% including the empty pane l2, plus 1 center divider
    const overlay = getByTestId('shell-border-overlay');
    const children = Array.from(overlay.children) as HTMLElement[];
    expect(children).toHaveLength(7); // 3 verticals + 2 top + 2 bottom
    const emptyPane = getByTestId('empty-leaf-l2');
    expect(emptyPane.style.paddingTop).toBe('2px');
    expect(emptyPane.style.paddingRight).toBe('2px');
    expect(emptyPane.style.paddingBottom).toBe('2px');
    expect(emptyPane.style.paddingLeft).toBe('1px');

    // Single-pane group also renders outer shell border when enabled
    rerender(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId="t1"
          layoutMode={null}
          showGrid={false}
          splitGroup={grp}
          shellBorderEnabled={true}
          shellBorderColor="#8b5cf6"
          shellBorderWidth="2px"
          isVisible={true}
        />
      </I18nProvider>
    );
    expect(getByTestId('shell-border-overlay').children).toHaveLength(4);
    const singlePane = getByTestId('pane-t1');
    expect(singlePane.style.paddingTop).toBe('2px');
    expect(singlePane.style.paddingRight).toBe('2px');
    expect(singlePane.style.paddingBottom).toBe('2px');
    expect(singlePane.style.paddingLeft).toBe('2px');
  });

  it('renders shell border overlay in SplitTree mode when enabled and hides default white dividers', async () => {
    const { TerminalPanel } = await import('../components/TerminalPanel');
    const grp = createGroup('t1', 'grp-1');
    const firstLeaf = grp.activeLeafId;
    const split = splitLeaf(grp.root, firstLeaf, 'horizontal', 'l2', 's-h1')!;
    const activeGroup = {
      ...grp,
      root: replaceLeafTab(split.root, 'l2', 't2'),
      activeLeafId: firstLeaf,
    };

    const terminals = [
      { id: 't1', title: 'T1', type: 'terminal' as const, cwd: '/demo' },
      { id: 't2', title: 'T2', type: 'terminal' as const, cwd: '/demo' },
    ];

    const { getByTestId, queryByTestId, rerender } = render(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId="t1"
          layoutMode={null}
          showGrid={false}
          splitGroup={activeGroup}
          shellBorderEnabled={true}
          shellBorderColor="#803b82f6"
          shellBorderWidth="2px"
          isVisible={true}
        />
      </I18nProvider>
    );

    const overlay = getByTestId('shell-border-overlay');
    expect(overlay).toBeInTheDocument();
    const firstSeg = overlay.firstElementChild as HTMLElement;
    expect(firstSeg.style.backgroundColor).toBe('rgba(59, 130, 246, 0.502)');
    expect(firstSeg.style.width).toBe('2px');
    // Default white line inside handle is hidden when shell border is enabled
    const handle = getByTestId('tree-split-col-s-h1');
    expect(handle.children).toHaveLength(0);

    // Hovering the split handle shows the purple resize highlight even with shell borders enabled
    fireEvent.mouseEnter(handle);
    expect(handle.children).toHaveLength(1);
    expect((handle.firstElementChild as HTMLElement).style.backgroundColor).toContain('--accent-purple');
    fireEvent.mouseLeave(handle);
    expect(handle.children).toHaveLength(0);

    // Turning shellBorderEnabled off restores default divider and removes overlay
    rerender(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId="t1"
          layoutMode={null}
          showGrid={false}
          splitGroup={activeGroup}
          shellBorderEnabled={false}
          shellBorderColor="#803b82f6"
          shellBorderWidth="2px"
          isVisible={true}
        />
      </I18nProvider>
    );
    expect(queryByTestId('shell-border-overlay')).not.toBeInTheDocument();
    expect(getByTestId('tree-split-col-s-h1').children).toHaveLength(1);
  });

  it('does not replay split push animation after hiding/showing project or animationend', async () => {
    const { TerminalPanel } = await import('../components/TerminalPanel');
    const grp = createGroup('t1', 'grp-anim');
    const firstLeaf = grp.activeLeafId;
    const split = splitLeaf(grp.root, firstLeaf, 'horizontal', 'leaf-2', 'split-h1')!;
    const activeGroup = {
      ...grp,
      root: split.root,
      activeLeafId: 'leaf-2',
      lastSplit: { leafId: 'leaf-2', direction: 'horizontal' as const, seq: 1 },
    };
    const terminals = [{ id: 't1', title: 'T1', type: 'terminal' as const, cwd: '/demo' }];

    const { getByTestId, rerender } = render(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId=""
          layoutMode={null}
          showGrid={false}
          splitGroup={activeGroup}
          isVisible={true}
        />
      </I18nProvider>,
    );

    const emptyPane = getByTestId('empty-leaf-leaf-2');
    expect(emptyPane.className).toContain('split-pane-push-horizontal');

    // Hiding the project before animationend still consumes the animation so switching back won't replay it
    rerender(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId=""
          layoutMode={null}
          showGrid={false}
          splitGroup={activeGroup}
          isVisible={false}
        />
      </I18nProvider>,
    );
    expect(getByTestId('empty-leaf-leaf-2').className).not.toContain('split-pane-push-horizontal');

    rerender(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId=""
          layoutMode={null}
          showGrid={false}
          splitGroup={activeGroup}
          isVisible={true}
        />
      </I18nProvider>,
    );
    expect(getByTestId('empty-leaf-leaf-2').className).not.toContain('split-pane-push-horizontal');

    // A subsequent split (new seq) triggers the animation once and clears on animationend
    const nextGroup = {
      ...activeGroup,
      lastSplit: { leafId: 'leaf-2', direction: 'vertical' as const, seq: 2 },
    };
    rerender(
      <I18nProvider>
        <TerminalPanel
          terminals={terminals}
          activeTabId=""
          layoutMode={null}
          showGrid={false}
          splitGroup={nextGroup}
          isVisible={true}
        />
      </I18nProvider>,
    );
    const animatedPane = getByTestId('empty-leaf-leaf-2');
    expect(animatedPane.className).toContain('split-pane-push-vertical');

    // In jsdom (no AnimationEvent), React listens for webkitAnimationEnd instead of animationend
    const animEndEventName = 'AnimationEvent' in window ? 'animationend' : 'webkitAnimationEnd';
    const animEndEvent = new Event(animEndEventName, { bubbles: true });
    Object.defineProperty(animEndEvent, 'animationName', { value: 'split-push-vertical' });
    fireEvent(animatedPane, animEndEvent);
    expect(getByTestId('empty-leaf-leaf-2').className).not.toContain('split-pane-push-vertical');
  });
});
