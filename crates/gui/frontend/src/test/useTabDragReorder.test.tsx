import React, { useRef } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, act } from '@testing-library/react';
import { useTabDragReorder, wouldMoveChangeOrder } from '../hooks/useTabDragReorder';

function makeRect(left: number, width: number, top = 0, height = 24): DOMRect {
  return {
    left,
    right: left + width,
    top,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function mockRect(el: Element, rect: DOMRect) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => rect,
  });
}

interface HarnessProps {
  onMoveGroup: (fromGroupId: string, toGroupId: string, after: boolean) => void;
  onMoveLeafInGroup: (groupId: string, fromLeafId: string, toLeafId: string, after: boolean) => void;
  onMoveOtherTab: (fromTabId: string, toTabId: string, after: boolean) => void;
  onTabClick?: (id: string) => void;
}

function TabBarHarness({ onMoveGroup, onMoveLeafInGroup, onMoveOtherTab, onTabClick }: HarnessProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const drag = useTabDragReorder({
    containerRef,
    onMoveGroup,
    onMoveLeafInGroup,
    onMoveOtherTab,
  });

  return (
    <div ref={containerRef} data-testid="tab-container">
      <div
        data-testid="group-g1"
        data-tab-group-id="g1"
        data-dragging={String(drag.isGroupDragging('g1'))}
      >
        <div
          data-testid="leaf-a"
          data-tab-leaf-id="a"
          data-dragging={String(drag.isLeafDragging('g1', 'a'))}
          onPointerDown={(e) => drag.startGroupDrag(e, 'g1', 'a', true)}
          onClick={() => {
            if (drag.consumeSuppressedClick()) return;
            onTabClick?.('a');
          }}
        >
          A
          <span data-testid="close-a" className="tab-close-icon" />
        </div>
        <div
          data-testid="leaf-b"
          data-tab-leaf-id="b"
          data-dragging={String(drag.isLeafDragging('g1', 'b'))}
          onPointerDown={(e) => drag.startGroupDrag(e, 'g1', 'b', true)}
        >
          B
        </div>
        <div
          data-testid="leaf-c"
          data-tab-leaf-id="c"
          data-dragging={String(drag.isLeafDragging('g1', 'c'))}
          onPointerDown={(e) => drag.startGroupDrag(e, 'g1', 'c', true)}
        >
          C
        </div>
      </div>

      <div
        data-testid="group-g2"
        data-tab-group-id="g2"
        data-dragging={String(drag.isGroupDragging('g2'))}
      >
        <div
          data-testid="leaf-d"
          data-tab-leaf-id="d"
          onPointerDown={(e) => drag.startGroupDrag(e, 'g2', 'd', true)}
        >
          D
        </div>
        <div
          data-testid="leaf-e"
          data-tab-leaf-id="e"
          onPointerDown={(e) => drag.startGroupDrag(e, 'g2', 'e', true)}
        >
          E
        </div>
      </div>

      <div
        data-testid="group-g3"
        data-tab-group-id="g3"
        data-dragging={String(drag.isGroupDragging('g3'))}
        onPointerDown={(e) => drag.startGroupDrag(e, 'g3', 'f', false)}
      >
        F
      </div>

      <div
        data-testid="other-o1"
        data-tab-other-id="o1"
        onPointerDown={(e) => drag.startOtherDrag(e, 'o1')}
      >
        O1
      </div>
      <div
        data-testid="other-o2"
        data-tab-other-id="o2"
        onPointerDown={(e) => drag.startOtherDrag(e, 'o2')}
      >
        O2
      </div>

      {drag.indicatorLeft !== null && (
        <div data-testid="indicator" style={{ left: `${drag.indicatorLeft}px` }} />
      )}
    </div>
  );
}

function setupLayout(getByTestId: (id: string) => HTMLElement) {
  mockRect(getByTestId('tab-container'), makeRect(0, 600));
  // g1: [0..180] -> a: [0..60], b: [60..120], c: [120..180]
  mockRect(getByTestId('group-g1'), makeRect(0, 180));
  mockRect(getByTestId('leaf-a'), makeRect(0, 60));
  mockRect(getByTestId('leaf-b'), makeRect(60, 60));
  mockRect(getByTestId('leaf-c'), makeRect(120, 60));
  // g2: [184..304] -> d: [184..244], e: [244..304]
  mockRect(getByTestId('group-g2'), makeRect(184, 120));
  mockRect(getByTestId('leaf-d'), makeRect(184, 60));
  mockRect(getByTestId('leaf-e'), makeRect(244, 60));
  // g3: [308..368] (single leaf)
  mockRect(getByTestId('group-g3'), makeRect(308, 60));
  // other tabs: o1 [372..432], o2 [436..496]
  mockRect(getByTestId('other-o1'), makeRect(372, 60));
  mockRect(getByTestId('other-o2'), makeRect(436, 60));
}

describe('useTabDragReorder', () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  });

  it('detects whether a move changes order', () => {
    expect(wouldMoveChangeOrder(['a', 'b', 'c'], 'a', 'b', false)).toBe(false);
    expect(wouldMoveChangeOrder(['a', 'b', 'c'], 'a', 'b', true)).toBe(true);
    expect(wouldMoveChangeOrder(['a', 'b', 'c'], 'c', 'b', true)).toBe(false);
    expect(wouldMoveChangeOrder(['a', 'b', 'c'], 'c', 'b', false)).toBe(true);
  });

  it('reorders leaves inside the same group without moving the group', () => {
    const onMoveGroup = vi.fn();
    const onMoveLeafInGroup = vi.fn();
    const onMoveOtherTab = vi.fn();
    const { getByTestId } = render(
      <TabBarHarness
        onMoveGroup={onMoveGroup}
        onMoveLeafInGroup={onMoveLeafInGroup}
        onMoveOtherTab={onMoveOtherTab}
      />
    );
    setupLayout(getByTestId);

    fireEvent.pointerDown(getByTestId('leaf-a'), { button: 0, clientX: 20, clientY: 12 });
    fireEvent.pointerMove(window, { clientX: 160, clientY: 12 });

    expect(getByTestId('leaf-a').dataset.dragging).toBe('true');
    expect(getByTestId('group-g1').dataset.dragging).toBe('false');
    expect(getByTestId('indicator')).toBeTruthy();

    fireEvent.pointerUp(window, { clientX: 160, clientY: 12 });

    expect(onMoveLeafInGroup).toHaveBeenCalledWith('g1', 'a', 'c', true);
    expect(onMoveGroup).not.toHaveBeenCalled();
    expect(onMoveOtherTab).not.toHaveBeenCalled();
  });

  it('moves the whole group before/after instead of inserting into another group', () => {
    const onMoveGroup = vi.fn();
    const onMoveLeafInGroup = vi.fn();
    const onMoveOtherTab = vi.fn();
    const { getByTestId } = render(
      <TabBarHarness
        onMoveGroup={onMoveGroup}
        onMoveLeafInGroup={onMoveLeafInGroup}
        onMoveOtherTab={onMoveOtherTab}
      />
    );
    setupLayout(getByTestId);

    // Drag leaf A from g1 directly onto the middle between D and E in g2 (clientX=244)
    fireEvent.pointerDown(getByTestId('leaf-a'), { button: 0, clientX: 20, clientY: 12 });
    fireEvent.pointerMove(window, { clientX: 244, clientY: 12 });

    // Whole group g1 is shown as dragging, indicator is on g2 outer right edge (304 + 1 = 305)
    expect(getByTestId('group-g1').dataset.dragging).toBe('true');
    expect(getByTestId('leaf-a').dataset.dragging).toBe('false');
    expect(getByTestId('indicator').style.left).toBe('305px');

    fireEvent.pointerUp(window, { clientX: 244, clientY: 12 });

    expect(onMoveGroup).toHaveBeenCalledWith('g1', 'g2', true);
    expect(onMoveLeafInGroup).not.toHaveBeenCalled();
  });

  it('moves a single-pane group before/after a multi-pane group without inserting inside', () => {
    const onMoveGroup = vi.fn();
    const onMoveLeafInGroup = vi.fn();
    const onMoveOtherTab = vi.fn();
    const { getByTestId } = render(
      <TabBarHarness
        onMoveGroup={onMoveGroup}
        onMoveLeafInGroup={onMoveLeafInGroup}
        onMoveOtherTab={onMoveOtherTab}
      />
    );
    setupLayout(getByTestId);

    // Drag single-pane g3 over the left half of multi-pane g2 (over leaf D at x=210)
    fireEvent.pointerDown(getByTestId('group-g3'), { button: 0, clientX: 330, clientY: 12 });
    fireEvent.pointerMove(window, { clientX: 210, clientY: 12 });

    // Indicator snaps to g2 outer left edge (184 - 3 = 181), not inside g2
    expect(getByTestId('indicator').style.left).toBe('181px');
    fireEvent.pointerUp(window, { clientX: 210, clientY: 12 });

    expect(onMoveGroup).toHaveBeenCalledWith('g3', 'g2', false);
    expect(onMoveLeafInGroup).not.toHaveBeenCalled();
  });

  it('reorders non-splittable tabs only among themselves', () => {
    const onMoveGroup = vi.fn();
    const onMoveLeafInGroup = vi.fn();
    const onMoveOtherTab = vi.fn();
    const { getByTestId } = render(
      <TabBarHarness
        onMoveGroup={onMoveGroup}
        onMoveLeafInGroup={onMoveLeafInGroup}
        onMoveOtherTab={onMoveOtherTab}
      />
    );
    setupLayout(getByTestId);

    fireEvent.pointerDown(getByTestId('other-o1'), { button: 0, clientX: 400, clientY: 12 });
    fireEvent.pointerMove(window, { clientX: 480, clientY: 12 });
    fireEvent.pointerUp(window, { clientX: 480, clientY: 12 });

    expect(onMoveOtherTab).toHaveBeenCalledWith('o1', 'o2', true);
    expect(onMoveGroup).not.toHaveBeenCalled();
    expect(onMoveLeafInGroup).not.toHaveBeenCalled();
  });

  it('cancels drag on Escape and ignores clicks on close icon', () => {
    const onMoveGroup = vi.fn();
    const onMoveLeafInGroup = vi.fn();
    const onMoveOtherTab = vi.fn();
    const { getByTestId, queryByTestId } = render(
      <TabBarHarness
        onMoveGroup={onMoveGroup}
        onMoveLeafInGroup={onMoveLeafInGroup}
        onMoveOtherTab={onMoveOtherTab}
      />
    );
    setupLayout(getByTestId);

    // Dragging from close icon does nothing
    fireEvent.pointerDown(getByTestId('close-a'), { button: 0, clientX: 50, clientY: 12 });
    fireEvent.pointerMove(window, { clientX: 160, clientY: 12 });
    expect(queryByTestId('indicator')).toBeNull();
    fireEvent.pointerUp(window, { clientX: 160, clientY: 12 });
    expect(onMoveLeafInGroup).not.toHaveBeenCalled();

    // Pressing Escape cancels an active drag
    fireEvent.pointerDown(getByTestId('leaf-a'), { button: 0, clientX: 20, clientY: 12 });
    fireEvent.pointerMove(window, { clientX: 160, clientY: 12 });
    expect(queryByTestId('indicator')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(queryByTestId('indicator')).toBeNull();
    fireEvent.pointerUp(window, { clientX: 160, clientY: 12 });
    expect(onMoveLeafInGroup).not.toHaveBeenCalled();
  });

  it('does not swallow unrelated click after drag released outside original element', () => {
    vi.useFakeTimers();
    const onTabClick = vi.fn();
    const { getByTestId } = render(
      <TabBarHarness
        onMoveGroup={vi.fn()}
        onMoveLeafInGroup={vi.fn()}
        onMoveOtherTab={vi.fn()}
        onTabClick={onTabClick}
      />
    );
    setupLayout(getByTestId);

    fireEvent.pointerDown(getByTestId('leaf-a'), { button: 0, clientX: 20, clientY: 12 });
    fireEvent.pointerMove(window, { clientX: 160, clientY: 12 });
    fireEvent.pointerUp(window, { clientX: 160, clientY: 12 });

    // No click fired on release outside; timer resets suppression
    act(() => {
      vi.runAllTimers();
    });

    fireEvent.click(getByTestId('leaf-a'));
    expect(onTabClick).toHaveBeenCalledTimes(1);
    expect(onTabClick).toHaveBeenCalledWith('a');
  });
});
