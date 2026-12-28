import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

const DRAG_THRESHOLD_PX = 4;

export type DragTabSource =
  | { kind: 'group'; groupId: string; leafId: string; isMultiLeaf: boolean }
  | { kind: 'other'; tabId: string };

export type DragTabDropTarget =
  | { kind: 'leaf'; groupId: string; leafId: string; after: boolean }
  | { kind: 'group'; groupId: string; after: boolean }
  | { kind: 'other'; tabId: string; after: boolean };

interface ActiveDragState {
  source: DragTabSource;
  dropTarget: DragTabDropTarget | null;
  indicatorLeft: number | null;
}

export interface UseTabDragReorderOptions {
  containerRef: React.RefObject<HTMLDivElement | null>;
  onMoveGroup: (fromGroupId: string, toGroupId: string, after: boolean) => void;
  onMoveLeafInGroup: (groupId: string, fromLeafId: string, toLeafId: string, after: boolean) => void;
  onMoveOtherTab: (fromTabId: string, toTabId: string, after: boolean) => void;
}

export function wouldMoveChangeOrder(
  ids: string[],
  fromId: string,
  toId: string,
  after: boolean,
): boolean {
  const fromIdx = ids.indexOf(fromId);
  let toIdx = ids.indexOf(toId);
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return false;
  if (toIdx > fromIdx) toIdx -= 1;
  if (after) toIdx += 1;
  return toIdx !== fromIdx;
}

interface TargetMatch {
  dropTarget: DragTabDropTarget;
  indicatorLeft: number;
}

function findRectByClientX(
  elements: HTMLElement[],
  clientX: number,
): { el: HTMLElement; rect: DOMRect; index: number } | null {
  if (elements.length === 0) return null;
  const entries = elements.map((el, index) => ({ el, rect: el.getBoundingClientRect(), index }));
  // Direct hit within element bounds
  for (const entry of entries) {
    if (clientX >= entry.rect.left && clientX <= entry.rect.right) {
      return entry;
    }
  }
  // Outside all bounds -> clamp to first or last
  if (clientX < entries[0].rect.left) return entries[0];
  if (clientX > entries[entries.length - 1].rect.right) return entries[entries.length - 1];
  // Inside gap between elements -> pick nearest center
  let best = entries[0];
  let bestDist = Infinity;
  for (const entry of entries) {
    const center = entry.rect.left + entry.rect.width / 2;
    const dist = Math.abs(clientX - center);
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
    }
  }
  return best;
}

function computeDropTarget(
  container: HTMLElement,
  source: DragTabSource,
  clientX: number,
): TargetMatch | null {
  const containerRect = container.getBoundingClientRect();
  const scrollLeft = container.scrollLeft;

  if (source.kind === 'group') {
    const groupEls = Array.from(container.querySelectorAll<HTMLElement>('[data-tab-group-id]'));
    const groupIds = groupEls.map(el => el.dataset.tabGroupId || '');
    const hitGroup = findRectByClientX(groupEls, clientX);
    if (!hitGroup) return null;

    const targetGroupId = hitGroup.el.dataset.tabGroupId || '';
    if (!targetGroupId) return null;

    // Intra-group leaf reorder: only when dragging a tab inside its own multi-pane group.
    if (targetGroupId === source.groupId) {
      if (!source.isMultiLeaf) return null;
      const leafEls = Array.from(hitGroup.el.querySelectorAll<HTMLElement>('[data-tab-leaf-id]'));
      const leafIds = leafEls.map(el => el.dataset.tabLeafId || '');
      const hitLeaf = findRectByClientX(leafEls, clientX);
      if (!hitLeaf) return null;

      const targetLeafId = hitLeaf.el.dataset.tabLeafId || '';
      const midX = hitLeaf.rect.left + hitLeaf.rect.width / 2;
      const after = clientX >= midX;
      if (!wouldMoveChangeOrder(leafIds, source.leafId, targetLeafId, after)) {
        return null;
      }

      const rawEdge = after ? hitLeaf.rect.right : hitLeaf.rect.left;
      const minX = hitGroup.rect.left + 1;
      const maxX = hitGroup.rect.right - 1;
      const clampedEdge = Math.max(minX, Math.min(maxX, rawEdge));
      return {
        dropTarget: { kind: 'leaf', groupId: source.groupId, leafId: targetLeafId, after },
        indicatorLeft: clampedEdge - containerRect.left + scrollLeft - 1,
      };
    }

    // Cross-group reorder: never insert into another group; place before/after the whole target group.
    const midX = hitGroup.rect.left + hitGroup.rect.width / 2;
    const after = clientX >= midX;
    if (!wouldMoveChangeOrder(groupIds, source.groupId, targetGroupId, after)) {
      return null;
    }

    const rawLeft = after
      ? hitGroup.rect.right - containerRect.left + scrollLeft + 1
      : hitGroup.rect.left - containerRect.left + scrollLeft - 3;
    return {
      dropTarget: { kind: 'group', groupId: targetGroupId, after },
      indicatorLeft: Math.max(0, rawLeft),
    };
  }

  // Non-splittable tabs (editor / model-config / agents-skills) reorder among themselves.
  const otherEls = Array.from(container.querySelectorAll<HTMLElement>('[data-tab-other-id]'));
  const otherIds = otherEls.map(el => el.dataset.tabOtherId || '');
  const hitOther = findRectByClientX(otherEls, clientX);
  if (!hitOther) return null;

  const targetTabId = hitOther.el.dataset.tabOtherId || '';
  const midX = hitOther.rect.left + hitOther.rect.width / 2;
  const after = clientX >= midX;
  if (!wouldMoveChangeOrder(otherIds, source.tabId, targetTabId, after)) {
    return null;
  }

  const rawLeft = after
    ? hitOther.rect.right - containerRect.left + scrollLeft + 1
    : hitOther.rect.left - containerRect.left + scrollLeft - 3;
  return {
    dropTarget: { kind: 'other', tabId: targetTabId, after },
    indicatorLeft: Math.max(0, rawLeft),
  };
}

export function useTabDragReorder({
  containerRef,
  onMoveGroup,
  onMoveLeafInGroup,
  onMoveOtherTab,
}: UseTabDragReorderOptions) {
  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  const callbacksRef = useRef({ onMoveGroup, onMoveLeafInGroup, onMoveOtherTab });
  useEffect(() => {
    callbacksRef.current = { onMoveGroup, onMoveLeafInGroup, onMoveOtherTab };
  }, [onMoveGroup, onMoveLeafInGroup, onMoveOtherTab]);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
    };
  }, []);

  const beginDrag = useCallback((e: React.PointerEvent, source: DragTabSource) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('.tab-close-icon')) return;

    cleanupRef.current?.();
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    let latestTarget: DragTabDropTarget | null = null;
    const prevBodyCursor = document.body.style.cursor;
    const prevBodyUserSelect = document.body.style.userSelect;

    const cleanup = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKeyDown);
      if (started) {
        document.body.style.cursor = prevBodyCursor;
        document.body.style.userSelect = prevBodyUserSelect;
      }
      setDragState(null);
      cleanupRef.current = null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!started) {
        const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
        if (dist < DRAG_THRESHOLD_PX) return;
        started = true;
        suppressClickRef.current = true;
        if (suppressTimerRef.current !== null) {
          window.clearTimeout(suppressTimerRef.current);
          suppressTimerRef.current = null;
        }
        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
      }

      const container = containerRef.current;
      if (!container) {
        latestTarget = null;
        setDragState({ source, dropTarget: null, indicatorLeft: null });
        return;
      }

      const match = computeDropTarget(container, source, ev.clientX);
      latestTarget = match?.dropTarget ?? null;
      setDragState({
        source,
        dropTarget: latestTarget,
        indicatorLeft: match?.indicatorLeft ?? null,
      });
    };

    const onPointerUp = () => {
      const committed = started ? latestTarget : null;
      if (started) {
        if (suppressTimerRef.current !== null) {
          window.clearTimeout(suppressTimerRef.current);
        }
        // Reset after the synchronous click event (if any) finishes so a drag released
        // outside the original element never swallows a future unrelated click.
        suppressTimerRef.current = window.setTimeout(() => {
          suppressClickRef.current = false;
          suppressTimerRef.current = null;
        }, 0);
      }
      cleanup();
      if (!committed) return;

      if (committed.kind === 'leaf' && source.kind === 'group') {
        callbacksRef.current.onMoveLeafInGroup(
          committed.groupId,
          source.leafId,
          committed.leafId,
          committed.after,
        );
      } else if (committed.kind === 'group' && source.kind === 'group') {
        callbacksRef.current.onMoveGroup(source.groupId, committed.groupId, committed.after);
      } else if (committed.kind === 'other' && source.kind === 'other') {
        callbacksRef.current.onMoveOtherTab(source.tabId, committed.tabId, committed.after);
      }
    };

    const onCancel = () => {
      if (started) {
        suppressClickRef.current = false;
      }
      cleanup();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (started) {
          suppressClickRef.current = false;
        }
        cleanup();
      }
    };

    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKeyDown);
  }, [containerRef]);

  const startGroupDrag = useCallback(
    (e: React.PointerEvent, groupId: string, leafId: string, isMultiLeaf: boolean) => {
      beginDrag(e, { kind: 'group', groupId, leafId, isMultiLeaf });
    },
    [beginDrag],
  );

  const startOtherDrag = useCallback(
    (e: React.PointerEvent, tabId: string) => {
      beginDrag(e, { kind: 'other', tabId });
    },
    [beginDrag],
  );

  const consumeSuppressedClick = useCallback(() => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return true;
    }
    return false;
  }, []);

  const isGroupDragging = useCallback(
    (groupId: string) => {
      if (!dragState || dragState.source.kind !== 'group' || dragState.source.groupId !== groupId) {
        return false;
      }
      return !dragState.source.isMultiLeaf || dragState.dropTarget?.kind === 'group';
    },
    [dragState],
  );

  const isLeafDragging = useCallback(
    (groupId: string, leafId: string) => {
      if (
        !dragState ||
        dragState.source.kind !== 'group' ||
        !dragState.source.isMultiLeaf ||
        dragState.source.groupId !== groupId ||
        dragState.source.leafId !== leafId
      ) {
        return false;
      }
      return dragState.dropTarget?.kind !== 'group';
    },
    [dragState],
  );

  const isOtherDragging = useCallback(
    (tabId: string) => {
      return Boolean(
        dragState && dragState.source.kind === 'other' && dragState.source.tabId === tabId,
      );
    },
    [dragState],
  );

  return {
    isDragging: dragState !== null,
    dropTarget: dragState?.dropTarget ?? null,
    indicatorLeft: dragState?.indicatorLeft ?? null,
    startGroupDrag,
    startOtherDrag,
    consumeSuppressedClick,
    isGroupDragging,
    isLeafDragging,
    isOtherDragging,
  };
}
