export type SplitDirection = 'horizontal' | 'vertical';

export const MAX_SPLIT_COLS = 8;
export const MAX_SPLIT_ROWS = 8;
export const MIN_SPLIT_RATIO = 0.1;
export const SPLIT_GUTTER_PX = 1.5;
export const SPLIT_GUTTER_HALF_PX = SPLIT_GUTTER_PX / 2;

export interface SplitLeafNode {
  type: 'leaf';
  id: string;
  tabId: string | null;
}

export interface SplitBranchNode {
  type: 'split';
  id: string;
  direction: SplitDirection;
  /** Relative weights [first, second], defaults to [1, 1] for an even split. */
  ratios: [number, number];
  children: [SplitPaneNode, SplitPaneNode];
}

export type SplitPaneNode = SplitLeafNode | SplitBranchNode;

export interface SplitGroupLastSplit {
  leafId: string;
  direction: SplitDirection;
  seq: number;
  placeBefore?: boolean;
}

export interface SplitGroup {
  id: string;
  root: SplitPaneNode;
  activeLeafId: string;
  lastSplit?: SplitGroupLastSplit | null;
}

export interface LeafRect {
  leafId: string;
  tabId: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Exact pixel insets derived from ancestor split branches (zero overlap even with translucent gutters). */
  insetTop: number;
  insetRight: number;
  insetBottom: number;
  insetLeft: number;
}

export interface SplitHandleRect {
  splitId: string;
  direction: SplitDirection;
  /** Handle anchor position as percentage (0..100) relative to root container. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Pixel trims along the handle's main axis so intersecting handles never overlap. */
  trimStart: number;
  trimEnd: number;
  /** Parent branch container bounds as percentage (0..100) for drag ratio math. */
  containerW: number;
  containerH: number;
  ratios: [number, number];
}

export interface PersistedSplitGroup {
  id: string;
  root: SplitPaneNode;
  activeLeafId: string;
}

export interface PersistedSplitState {
  version: 2;
  groups: PersistedSplitGroup[];
  activeGroupId: string | null;
}

function makeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function createLeaf(tabId: string | null = null, id?: string): SplitLeafNode {
  return { type: 'leaf', id: id ?? makeId('leaf'), tabId };
}

export function createGroup(initialTabId: string | null = null, id?: string): SplitGroup {
  const leaf = createLeaf(initialTabId);
  return {
    id: id ?? makeId('grp'),
    root: leaf,
    activeLeafId: leaf.id,
    lastSplit: null,
  };
}

export function collectLeaves(node: SplitPaneNode): SplitLeafNode[] {
  if (node.type === 'leaf') return [node];
  return [...collectLeaves(node.children[0]), ...collectLeaves(node.children[1])];
}

export function findLeafById(node: SplitPaneNode, leafId: string): SplitLeafNode | null {
  if (node.type === 'leaf') return node.id === leafId ? node : null;
  return findLeafById(node.children[0], leafId) ?? findLeafById(node.children[1], leafId);
}

export function findLeafByTabId(node: SplitPaneNode, tabId: string): SplitLeafNode | null {
  if (node.type === 'leaf') return node.tabId === tabId ? node : null;
  return findLeafByTabId(node.children[0], tabId) ?? findLeafByTabId(node.children[1], tabId);
}

export function findGroupByTabId(groups: SplitGroup[], tabId: string): SplitGroup | undefined {
  return groups.find(g => findLeafByTabId(g.root, tabId) !== null);
}

export function findGroupByLeafId(groups: SplitGroup[], leafId: string): SplitGroup | undefined {
  return groups.find(g => findLeafById(g.root, leafId) !== null);
}

export function countGroupLeaves(group: SplitGroup): number {
  return collectLeaves(group.root).length;
}

/** Maximum number of side-by-side (horizontal) panes across any row of the tree. */
export function countHorizontalPanes(node: SplitPaneNode): number {
  if (node.type === 'leaf') return 1;
  if (node.direction === 'horizontal') {
    return countHorizontalPanes(node.children[0]) + countHorizontalPanes(node.children[1]);
  }
  return Math.max(countHorizontalPanes(node.children[0]), countHorizontalPanes(node.children[1]));
}

/** Maximum number of stacked (vertical) panes across any column of the tree. */
export function countVerticalPanes(node: SplitPaneNode): number {
  if (node.type === 'leaf') return 1;
  if (node.direction === 'vertical') {
    return countVerticalPanes(node.children[0]) + countVerticalPanes(node.children[1]);
  }
  return Math.max(countVerticalPanes(node.children[0]), countVerticalPanes(node.children[1]));
}

export function splitLeaf(
  node: SplitPaneNode,
  targetLeafId: string,
  direction: SplitDirection,
  newLeafId?: string,
  newSplitId?: string,
  placeBefore = false,
): { root: SplitPaneNode; newLeafId: string } | null {
  if (node.type === 'leaf') {
    if (node.id !== targetLeafId) return null;
    const nextLeaf = createLeaf(null, newLeafId);
    const branch: SplitBranchNode = {
      type: 'split',
      id: newSplitId ?? makeId('split'),
      direction,
      ratios: [1, 1],
      children: placeBefore ? [nextLeaf, node] : [node, nextLeaf],
    };
    return { root: branch, newLeafId: nextLeaf.id };
  }
  const leftRes = splitLeaf(node.children[0], targetLeafId, direction, newLeafId, newSplitId, placeBefore);
  if (leftRes) {
    return {
      root: { ...node, children: [leftRes.root, node.children[1]] },
      newLeafId: leftRes.newLeafId,
    };
  }
  const rightRes = splitLeaf(node.children[1], targetLeafId, direction, newLeafId, newSplitId, placeBefore);
  if (rightRes) {
    return {
      root: { ...node, children: [node.children[0], rightRes.root] },
      newLeafId: rightRes.newLeafId,
    };
  }
  return null;
}

export function canSplitLeaf(
  root: SplitPaneNode,
  targetLeafId: string,
  direction: SplitDirection,
): boolean {
  const simulated = splitLeaf(root, targetLeafId, direction, '__sim__', '__sim_split__');
  if (!simulated) return false;
  if (direction === 'horizontal') {
    return countHorizontalPanes(simulated.root) <= MAX_SPLIT_COLS;
  }
  return countVerticalPanes(simulated.root) <= MAX_SPLIT_ROWS;
}

export function replaceLeafTab(node: SplitPaneNode, leafId: string, tabId: string | null): SplitPaneNode {
  if (node.type === 'leaf') {
    return node.id === leafId ? { ...node, tabId } : node;
  }
  const next0 = replaceLeafTab(node.children[0], leafId, tabId);
  const next1 = replaceLeafTab(node.children[1], leafId, tabId);
  if (next0 === node.children[0] && next1 === node.children[1]) return node;
  return { ...node, children: [next0, next1] };
}

export function clearTabFromNode(node: SplitPaneNode, tabId: string): SplitPaneNode {
  if (node.type === 'leaf') {
    return node.tabId === tabId ? { ...node, tabId: null } : node;
  }
  const next0 = clearTabFromNode(node.children[0], tabId);
  const next1 = clearTabFromNode(node.children[1], tabId);
  if (next0 === node.children[0] && next1 === node.children[1]) return node;
  return { ...node, children: [next0, next1] };
}

function applyLeafTabMap(node: SplitPaneNode, tabMap: Map<string, string | null>): SplitPaneNode {
  if (node.type === 'leaf') {
    if (!tabMap.has(node.id)) return node;
    const nextTabId = tabMap.get(node.id) ?? null;
    return nextTabId === node.tabId ? node : { ...node, tabId: nextTabId };
  }
  const next0 = applyLeafTabMap(node.children[0], tabMap);
  const next1 = applyLeafTabMap(node.children[1], tabMap);
  if (next0 === node.children[0] && next1 === node.children[1]) return node;
  return { ...node, children: [next0, next1] };
}

/**
 * Reorder leaf contents within the same split group while preserving the split
 * tree topology, leaf IDs, and split ratios. Returns null if no change occurs.
 */
export function reorderLeafTabsInGroup(
  group: SplitGroup,
  fromLeafId: string,
  toLeafId: string,
  after: boolean,
): SplitGroup | null {
  const leaves = collectLeaves(group.root);
  const fromIdx = leaves.findIndex(l => l.id === fromLeafId);
  let toIdx = leaves.findIndex(l => l.id === toLeafId);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return null;
  if (toIdx > fromIdx) toIdx -= 1;
  if (after) toIdx += 1;
  if (toIdx === fromIdx) return null;

  const entries = leaves.map(l => ({ id: l.id, tabId: l.tabId }));
  const [moved] = entries.splice(fromIdx, 1);
  entries.splice(toIdx, 0, moved);

  const tabMap = new Map<string, string | null>();
  for (let i = 0; i < leaves.length; i++) {
    tabMap.set(leaves[i].id, entries[i].tabId);
  }
  const nextRoot = applyLeafTabMap(group.root, tabMap);
  if (nextRoot === group.root) return null;

  // Keep focus attached to the same content (tab or empty slot) after reordering.
  const activeEntryIdx = entries.findIndex(e => e.id === group.activeLeafId);
  const nextActiveLeafId = activeEntryIdx >= 0 ? leaves[activeEntryIdx].id : group.activeLeafId;

  return {
    ...group,
    root: nextRoot,
    activeLeafId: nextActiveLeafId,
    lastSplit: null,
  };
}

/**
 * Move a split group before or after another split group without nesting/inserting.
 */
export function moveGroupInList(
  groups: SplitGroup[],
  fromGroupId: string,
  toGroupId: string,
  after: boolean,
): SplitGroup[] {
  const fromIdx = groups.findIndex(g => g.id === fromGroupId);
  let toIdx = groups.findIndex(g => g.id === toGroupId);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return groups;
  if (toIdx > fromIdx) toIdx -= 1;
  if (after) toIdx += 1;
  if (toIdx === fromIdx) return groups;

  const next = [...groups];
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

/**
 * Pop a leaf out of a multi-pane split group into its own standalone single-pane group.
 * Leaves in the first half (index < count / 2) pop before the group; the rest pop after it.
 */
export function popOutLeafFromGroups(
  groups: SplitGroup[],
  groupId: string,
  leafId: string,
): { groups: SplitGroup[]; poppedGroup: SplitGroup } | null {
  const groupIdx = groups.findIndex(g => g.id === groupId);
  if (groupIdx < 0) return null;
  const group = groups[groupIdx];
  const leaves = collectLeaves(group.root);
  if (leaves.length < 2) return null;

  const leafIdx = leaves.findIndex(l => l.id === leafId);
  if (leafIdx < 0) return null;
  const targetLeaf = leaves[leafIdx];

  const nextRoot = removeLeafFromNode(group.root, leafId);
  if (!nextRoot) return null;

  const remainingLeaves = collectLeaves(nextRoot);
  const fallbackLeaf = remainingLeaves[Math.min(leafIdx, remainingLeaves.length - 1)] ?? remainingLeaves[0];
  const nextActiveLeafId =
    group.activeLeafId !== leafId && findLeafById(nextRoot, group.activeLeafId)
      ? group.activeLeafId
      : fallbackLeaf.id;

  const updatedGroup: SplitGroup = {
    ...group,
    root: nextRoot,
    activeLeafId: nextActiveLeafId,
    lastSplit: null,
  };
  const poppedGroup = createGroup(targetLeaf.tabId);
  const popBefore = leafIdx < leaves.length / 2;

  const nextGroups = groups.map((g, i) => (i === groupIdx ? updatedGroup : g));
  nextGroups.splice(popBefore ? groupIdx : groupIdx + 1, 0, poppedGroup);
  return { groups: nextGroups, poppedGroup };
}

export function updateSplitRatios(
  node: SplitPaneNode,
  splitId: string,
  ratios: [number, number],
): SplitPaneNode {
  if (node.type === 'leaf') return node;
  if (node.id === splitId) {
    return { ...node, ratios };
  }
  const next0 = updateSplitRatios(node.children[0], splitId, ratios);
  const next1 = updateSplitRatios(node.children[1], splitId, ratios);
  if (next0 === node.children[0] && next1 === node.children[1]) return node;
  return { ...node, children: [next0, next1] };
}

/**
 * Remove a leaf node and collapse its parent split branch to the sibling node.
 * Returns null if the removed leaf was the root itself.
 * (Reserved for closing split panes.)
 */
export function removeLeafFromNode(node: SplitPaneNode, leafId: string): SplitPaneNode | null {
  if (node.type === 'leaf') {
    return node.id === leafId ? null : node;
  }
  if (node.children[0].type === 'leaf' && node.children[0].id === leafId) {
    return node.children[1];
  }
  if (node.children[1].type === 'leaf' && node.children[1].id === leafId) {
    return node.children[0];
  }
  const next0 = removeLeafFromNode(node.children[0], leafId);
  if (next0 !== node.children[0]) {
    return next0 ? { ...node, children: [next0, node.children[1]] } : node.children[1];
  }
  const next1 = removeLeafFromNode(node.children[1], leafId);
  if (next1 !== node.children[1]) {
    return next1 ? { ...node, children: [node.children[0], next1] } : node.children[0];
  }
  return node;
}

export function sanitizeRatios(ratios: unknown): [number, number] {
  if (
    Array.isArray(ratios) &&
    ratios.length === 2 &&
    typeof ratios[0] === 'number' &&
    typeof ratios[1] === 'number' &&
    Number.isFinite(ratios[0]) &&
    Number.isFinite(ratios[1]) &&
    ratios[0] > 0 &&
    ratios[1] > 0
  ) {
    return [ratios[0], ratios[1]];
  }
  return [1, 1];
}

export interface ShellBorderSegment {
  id: string;
  orientation: 'horizontal' | 'vertical';
  /** Anchor coordinate as percentage (0..100). For horizontal it's y; for vertical it's x. */
  pos: number;
  /** Span start/end along the main axis as percentage (0..100). */
  start: number;
  end: number;
  /** Edge alignment: 'start' snaps inward from 0%, 'end' snaps inward from 100%, 'center' centers on pos. */
  align: 'start' | 'end' | 'center';
  /** Pixel trims along the main axis so perpendicular segments never overlap. */
  trimStart: number;
  trimEnd: number;
}

export function computeTreeLayout(
  root: SplitPaneNode,
  gutterPx: number = SPLIT_GUTTER_PX,
): { leaves: LeafRect[]; handles: SplitHandleRect[] } {
  const leaves: LeafRect[] = [];
  const handles: SplitHandleRect[] = [];
  const halfGutter = gutterPx / 2;

  const visit = (
    node: SplitPaneNode,
    x: number,
    y: number,
    w: number,
    h: number,
    insetTop: number,
    insetRight: number,
    insetBottom: number,
    insetLeft: number,
  ) => {
    if (node.type === 'leaf') {
      leaves.push({
        leafId: node.id,
        tabId: node.tabId,
        x,
        y,
        w,
        h,
        insetTop,
        insetRight,
        insetBottom,
        insetLeft,
      });
      return;
    }
    const [r0, r1] = sanitizeRatios(node.ratios);
    const total = r0 + r1;
    const f0 = r0 / total;
    const f1 = r1 / total;
    if (node.direction === 'horizontal') {
      const w0 = w * f0;
      const w1 = w * f1;
      handles.push({
        splitId: node.id,
        direction: 'horizontal',
        x: x + w0,
        y,
        w: 0,
        h,
        trimStart: insetTop,
        trimEnd: insetBottom,
        containerW: w,
        containerH: h,
        ratios: [r0, r1],
      });
      visit(node.children[0], x, y, w0, h, insetTop, halfGutter, insetBottom, insetLeft);
      visit(node.children[1], x + w0, y, w1, h, insetTop, insetRight, insetBottom, halfGutter);
    } else {
      const h0 = h * f0;
      const h1 = h * f1;
      handles.push({
        splitId: node.id,
        direction: 'vertical',
        x,
        y: y + h0,
        w,
        h: 0,
        trimStart: insetLeft,
        trimEnd: insetRight,
        containerW: w,
        containerH: h,
        ratios: [r0, r1],
      });
      visit(node.children[0], x, y, w, h0, insetTop, insetRight, halfGutter, insetLeft);
      visit(node.children[1], x, y + h0, w, h1, halfGutter, insetRight, insetBottom, insetLeft);
    }
  };

  visit(root, 0, 0, 100, 100, 0, 0, 0, 0);
  return { leaves, handles };
}

/**
 * Compute deduplicated, strictly non-overlapping border segments around occupied
 * leaves so translucent ARGB shell borders never double-alpha brighten at edges,
 * corners, T-junctions, or crossings. Empty panes contribute no segments.
 */
export function computeShellBorderSegments(
  leaves: LeafRect[],
  occupiedLeafIds: Set<string>,
  borderWidthPx: number,
): ShellBorderSegment[] {
  if (borderWidthPx <= 0 || occupiedLeafIds.size === 0) return [];
  const EPS = 1e-4;
  const half = borderWidthPx / 2;

  type Align = 'start' | 'end' | 'center';
  interface RawLine {
    pos: number;
    align: Align;
    intervals: Array<[number, number]>;
  }

  const hGroups = new Map<string, RawLine>();
  const vGroups = new Map<string, RawLine>();

  const pushInterval = (
    groups: Map<string, RawLine>,
    pos: number,
    align: Align,
    start: number,
    end: number,
  ) => {
    if (end - start <= EPS) return;
    const key = `${align}:${pos.toFixed(4)}`;
    let entry = groups.get(key);
    if (!entry) {
      entry = { pos, align, intervals: [] };
      groups.set(key, entry);
    }
    entry.intervals.push([start, end]);
  };

  const mergeIntervals = (intervals: Array<[number, number]>): Array<[number, number]> => {
    if (intervals.length === 0) return [];
    const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]];
    for (let i = 1; i < sorted.length; i++) {
      const last = merged[merged.length - 1];
      if (sorted[i][0] <= last[1] + EPS) {
        last[1] = Math.max(last[1], sorted[i][1]);
      } else {
        merged.push([sorted[i][0], sorted[i][1]]);
      }
    }
    return merged;
  };

  for (const leaf of leaves) {
    if (!occupiedLeafIds.has(leaf.leafId)) continue;
    const x0 = leaf.x;
    const x1 = leaf.x + leaf.w;
    const y0 = leaf.y;
    const y1 = leaf.y + leaf.h;

    pushInterval(hGroups, y0, y0 <= EPS ? 'start' : 'center', x0, x1);
    pushInterval(hGroups, y1, y1 >= 100 - EPS ? 'end' : 'center', x0, x1);
    pushInterval(vGroups, x0, x0 <= EPS ? 'start' : 'center', y0, y1);
    pushInterval(vGroups, x1, x1 >= 100 - EPS ? 'end' : 'center', y0, y1);
  }

  const verticalSegments: ShellBorderSegment[] = [];
  let seq = 0;
  for (const group of vGroups.values()) {
    for (const [start, end] of mergeIntervals(group.intervals)) {
      verticalSegments.push({
        id: `v-${seq++}`,
        orientation: 'vertical',
        pos: group.pos,
        start,
        end,
        align: group.align,
        trimStart: 0,
        trimEnd: 0,
      });
    }
  }

  // Pixel extent of a vertical segment relative to its anchor percentage coordinate.
  const vLeftTrimForEnd = (align: Align) =>
    align === 'end' ? borderWidthPx : align === 'center' ? half : 0;
  const vRightTrimForStart = (align: Align) =>
    align === 'start' ? borderWidthPx : align === 'center' ? half : 0;

  const horizontalSegments: ShellBorderSegment[] = [];
  for (const group of hGroups.values()) {
    const y = group.pos;
    const crossingVerticals = verticalSegments
      .filter(v => v.start - EPS <= y && y <= v.end + EPS)
      .sort((a, b) => a.pos - b.pos);

    for (const [rawStart, rawEnd] of mergeIntervals(group.intervals)) {
      // Split horizontal spans wherever a covering vertical segment crosses them,
      // and trim endpoints so horizontal and vertical segments never overlap.
      let curStart = rawStart;
      let curTrimStart = 0;

      for (const v of crossingVerticals) {
        if (v.pos < rawStart - EPS) continue;
        if (v.pos > rawEnd + EPS) break;

        if (Math.abs(v.pos - curStart) <= EPS) {
          curTrimStart = Math.max(curTrimStart, vRightTrimForStart(v.align));
        } else if (v.pos < rawEnd - EPS) {
          horizontalSegments.push({
            id: `h-${seq++}`,
            orientation: 'horizontal',
            pos: y,
            start: curStart,
            end: v.pos,
            align: group.align,
            trimStart: curTrimStart,
            trimEnd: vLeftTrimForEnd(v.align),
          });
          curStart = v.pos;
          curTrimStart = vRightTrimForStart(v.align);
        } else {
          // v.pos aligns with rawEnd
          horizontalSegments.push({
            id: `h-${seq++}`,
            orientation: 'horizontal',
            pos: y,
            start: curStart,
            end: rawEnd,
            align: group.align,
            trimStart: curTrimStart,
            trimEnd: vLeftTrimForEnd(v.align),
          });
          curStart = rawEnd;
          curTrimStart = 0;
          break;
        }
      }

      if (rawEnd - curStart > EPS) {
        horizontalSegments.push({
          id: `h-${seq++}`,
          orientation: 'horizontal',
          pos: y,
          start: curStart,
          end: rawEnd,
          align: group.align,
          trimStart: curTrimStart,
          trimEnd: 0,
        });
      }
    }
  }

  return [...verticalSegments, ...horizontalSegments];
}

export function serializeSplitState(
  groups: SplitGroup[],
  activeGroupId: string | null,
): string {
  const payload: PersistedSplitState = {
    version: 2,
    groups: groups.map(g => ({
      id: g.id,
      root: g.root,
      activeLeafId: g.activeLeafId,
    })),
    activeGroupId,
  };
  return JSON.stringify(payload);
}

function isValidNode(value: unknown): value is SplitPaneNode {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  if (obj.type === 'leaf') {
    return typeof obj.id === 'string' && (obj.tabId === null || typeof obj.tabId === 'string');
  }
  if (obj.type === 'split') {
    return (
      typeof obj.id === 'string' &&
      (obj.direction === 'horizontal' || obj.direction === 'vertical') &&
      Array.isArray(obj.children) &&
      obj.children.length === 2 &&
      isValidNode(obj.children[0]) &&
      isValidNode(obj.children[1])
    );
  }
  return false;
}

function remapNodeTabIds(
  node: SplitPaneNode,
  tabIdMap?: Map<string, string>,
  validTabIds?: Set<string>,
): SplitPaneNode {
  if (node.type === 'leaf') {
    if (node.tabId === null) return node;
    const mapped = tabIdMap ? (tabIdMap.get(node.tabId) ?? null) : node.tabId;
    const finalTabId = mapped && (!validTabIds || validTabIds.has(mapped)) ? mapped : null;
    return { ...node, tabId: finalTabId };
  }
  return {
    ...node,
    ratios: sanitizeRatios(node.ratios),
    children: [
      remapNodeTabIds(node.children[0], tabIdMap, validTabIds),
      remapNodeTabIds(node.children[1], tabIdMap, validTabIds),
    ],
  };
}

function buildEvenTree(
  tabIds: (string | null)[],
  direction: SplitDirection,
): SplitPaneNode {
  if (tabIds.length === 0) return createLeaf(null);
  if (tabIds.length === 1) return createLeaf(tabIds[0]);
  const mid = Math.ceil(tabIds.length / 2);
  const left = buildEvenTree(tabIds.slice(0, mid), direction);
  const right = buildEvenTree(tabIds.slice(mid), direction);
  return {
    type: 'split',
    id: makeId('split'),
    direction,
    ratios: [mid, tabIds.length - mid],
    children: [left, right],
  };
}

function legacyLayoutToTree(
  layout: string,
  slots: (string | null)[],
): SplitPaneNode | null {
  switch (layout) {
    case '2x1':
      return buildEvenTree([slots[0] ?? null, slots[1] ?? null], 'horizontal');
    case '3x1':
      return buildEvenTree([slots[0] ?? null, slots[1] ?? null, slots[2] ?? null], 'horizontal');
    case '1x2':
      return buildEvenTree([slots[0] ?? null, slots[1] ?? null], 'vertical');
    case '1x3':
      return buildEvenTree([slots[0] ?? null, slots[1] ?? null, slots[2] ?? null], 'vertical');
    case '2+1':
      return {
        type: 'split',
        id: makeId('split'),
        direction: 'horizontal',
        ratios: [1, 1],
        children: [
          buildEvenTree([slots[0] ?? null, slots[1] ?? null], 'vertical'),
          createLeaf(slots[2] ?? null),
        ],
      };
    case '1+2':
      return {
        type: 'split',
        id: makeId('split'),
        direction: 'horizontal',
        ratios: [1, 1],
        children: [
          createLeaf(slots[0] ?? null),
          buildEvenTree([slots[1] ?? null, slots[2] ?? null], 'vertical'),
        ],
      };
    case '2x2':
      return {
        type: 'split',
        id: makeId('split'),
        direction: 'vertical',
        ratios: [1, 1],
        children: [
          buildEvenTree([slots[0] ?? null, slots[1] ?? null], 'horizontal'),
          buildEvenTree([slots[2] ?? null, slots[3] ?? null], 'horizontal'),
        ],
      };
    case '2x3':
    case '3x2':
    case '3x3': {
      const [cols, rows] = layout.split('x').map(Number);
      const rowNodes: SplitPaneNode[] = [];
      for (let r = 0; r < rows; r++) {
        const rowSlots: (string | null)[] = [];
        for (let c = 0; c < cols; c++) {
          rowSlots.push(slots[r * cols + c] ?? null);
        }
        rowNodes.push(buildEvenTree(rowSlots, 'horizontal'));
      }
      const combine = (nodes: SplitPaneNode[]): SplitPaneNode => {
        if (nodes.length === 1) return nodes[0];
        const mid = Math.ceil(nodes.length / 2);
        return {
          type: 'split',
          id: makeId('split'),
          direction: 'vertical',
          ratios: [mid, nodes.length - mid],
          children: [combine(nodes.slice(0, mid)), combine(nodes.slice(mid))],
        };
      };
      return combine(rowNodes);
    }
    default:
      return null;
  }
}

export function parseSplitState(
  raw: string | null | undefined,
  tabIdMap?: Map<string, string>,
  fallbackSlots?: (string | null)[],
  validTabIds?: string[],
): { groups: SplitGroup[]; activeGroupId: string | null } | null {
  const validSet = validTabIds ? new Set(validTabIds) : undefined;
  if (!raw || typeof raw !== 'string') return null;

  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as Partial<PersistedSplitState>;
      if (parsed && parsed.version === 2 && Array.isArray(parsed.groups)) {
        const groups: SplitGroup[] = [];
        const assignedTabs = new Set<string>();
        for (const rawGroup of parsed.groups) {
          if (!rawGroup || typeof rawGroup.id !== 'string' || !isValidNode(rawGroup.root)) continue;
          const remappedRoot = remapNodeTabIds(rawGroup.root, tabIdMap, validSet);
          const leaves = collectLeaves(remappedRoot);
          if (leaves.length === 0) continue;
          // Drop single-leaf empty groups on restore to avoid ghost tabs
          if (leaves.length === 1 && leaves[0].tabId === null) continue;
          for (const l of leaves) {
            if (l.tabId) assignedTabs.add(l.tabId);
          }
          const activeLeafId =
            typeof rawGroup.activeLeafId === 'string' && findLeafById(remappedRoot, rawGroup.activeLeafId)
              ? rawGroup.activeLeafId
              : leaves[0].id;
          groups.push({ id: rawGroup.id, root: remappedRoot, activeLeafId, lastSplit: null });
        }
        // Any restored terminal not referenced in any saved group becomes its own single-pane group
        if (validTabIds) {
          for (const tid of validTabIds) {
            if (!assignedTabs.has(tid)) {
              groups.push(createGroup(tid));
            }
          }
        }
        const activeGroupId =
          parsed.activeGroupId && groups.some(g => g.id === parsed.activeGroupId)
            ? parsed.activeGroupId
            : (groups[0]?.id ?? null);
        return { groups, activeGroupId };
      }
    } catch {
      return null;
    }
  }

  // Backward compatibility: migrate legacy GridLayout string (e.g. "2x1", "2x2", "2+1")
  const mappedSlots = (fallbackSlots ?? []).map(id => {
    if (!id) return null;
    const next = tabIdMap ? (tabIdMap.get(id) ?? null) : id;
    return next && (!validSet || validSet.has(next)) ? next : null;
  });
  // If saved slots were missing or all invalid, fill sequentially from validTabIds
  const hasAnyMapped = mappedSlots.some(id => id !== null);
  const effectiveSlots = hasAnyMapped
    ? mappedSlots
    : (validTabIds ? [...validTabIds] : []);

  const legacyRoot = legacyLayoutToTree(trimmed, effectiveSlots);
  if (!legacyRoot) return null;

  const assigned = new Set(
    collectLeaves(legacyRoot)
      .map(l => l.tabId)
      .filter((id): id is string => id !== null),
  );
  const mainLeaves = collectLeaves(legacyRoot);
  const mainGroup: SplitGroup = {
    id: makeId('grp'),
    root: legacyRoot,
    activeLeafId: (mainLeaves.find(l => l.tabId !== null) ?? mainLeaves[0]).id,
    lastSplit: null,
  };
  const groups: SplitGroup[] = [mainGroup];
  if (validTabIds) {
    for (const tid of validTabIds) {
      if (!assigned.has(tid)) {
        groups.push(createGroup(tid));
      }
    }
  }
  return { groups, activeGroupId: mainGroup.id };
}
