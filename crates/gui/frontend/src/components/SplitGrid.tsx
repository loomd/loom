import { useEffect, useMemo, useRef, useState } from 'react';
import type { GridSplitLine, SplitWeights } from '../hooks/useTabs';
import { isDefaultSplitWeights, splitLines } from '../hooks/useTabs';

const MIN_RATIO = 0.1;
const HANDLE_SIZE = 6;
const HIGHLIGHT_SIZE = 2;

function isValidWeightArray(arr: unknown, expectedLen: number): arr is number[] {
  return (
    Array.isArray(arr) &&
    arr.length === expectedLen &&
    arr.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)
  );
}

interface SplitGridProps {
  cols: number;
  rows: number;
  areas: string;
  grid: boolean;
  layoutKey?: string | null;
  projectId?: string;
  initialWeightsMap?: Record<string, SplitWeights>;
  onWeightsChange?: (weightsMap: Record<string, SplitWeights>) => void;
  children: React.ReactNode;
}

export function SplitGrid({
  cols,
  rows,
  areas,
  grid,
  layoutKey,
  projectId,
  initialWeightsMap,
  onWeightsChange,
  children,
}: SplitGridProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const latestRef = useRef<SplitWeights | null>(null);
  const latestMapRef = useRef<Record<string, SplitWeights> | null>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const [internalWeightsMap, setInternalWeightsMap] = useState<Record<string, SplitWeights>>({});
  const [draggingWeightsMap, setDraggingWeightsMap] = useState<Record<string, SplitWeights> | null>(null);
  const [activeLine, setActiveLine] = useState<GridSplitLine | null>(null);
  const isControlled = initialWeightsMap !== undefined && onWeightsChange !== undefined;
  const weightsMap = isControlled
    ? (draggingWeightsMap ?? initialWeightsMap)
    : (Object.keys(internalWeightsMap).length > 0 ? internalWeightsMap : (initialWeightsMap ?? internalWeightsMap));
  const weightsMapRef = useRef<Record<string, SplitWeights>>(weightsMap);
  const onWeightsChangeRef = useRef(onWeightsChange);
  const isControlledRef = useRef(isControlled);
  const [hovered, setHovered] = useState<GridSplitLine | null>(null);

  useEffect(() => {
    weightsMapRef.current = weightsMap;
  }, [weightsMap]);

  useEffect(() => {
    onWeightsChangeRef.current = onWeightsChange;
    isControlledRef.current = isControlled;
  }, [onWeightsChange, isControlled]);

  const key = grid && layoutKey ? layoutKey : '__single__';
  const stored = weightsMap[key];
  const storedCol = stored && isValidWeightArray(stored.col, cols) ? stored.col : Array(cols).fill(1);
  const storedRow = stored && isValidWeightArray(stored.row, rows) ? stored.row : Array(rows).fill(1);

  const lines = useMemo(() => (grid ? splitLines(areas) : []), [grid, areas]);
  const totalCol = storedCol.reduce((a, b) => a + b, 0);
  const totalRow = storedRow.reduce((a, b) => a + b, 0);

  const reportDirty = (w: SplitWeights | undefined) => {
    if (!layoutKey) return;
    window.dispatchEvent(new CustomEvent('loom-splits-dirty', {
      detail: { projectId, layout: layoutKey, dirty: !isDefaultSplitWeights(w) },
    }));
  };

  const updateWeights = (isCol: boolean, next: number[]) => {
    const prev = weightsMapRef.current;
    const cur = prev[key] ?? { col: Array(cols).fill(1), row: Array(rows).fill(1) };
    const safeCur: SplitWeights = {
      col: isValidWeightArray(cur.col, cols) ? cur.col : Array(cols).fill(1),
      row: isValidWeightArray(cur.row, rows) ? cur.row : Array(rows).fill(1),
    };
    const merged = isCol ? { ...safeCur, col: next } : { ...safeCur, row: next };
    const nextMap = { ...prev, [key]: merged };
    weightsMapRef.current = nextMap;
    latestRef.current = merged;
    latestMapRef.current = nextMap;
    if (isControlledRef.current) {
      setDraggingWeightsMap(nextMap);
    } else {
      setInternalWeightsMap(nextMap);
    }
  };

  useEffect(() => {
    if (layoutKey) {
      window.dispatchEvent(new CustomEvent('loom-splits-dirty', {
        detail: { projectId, layout: layoutKey, dirty: !isDefaultSplitWeights(weightsMap[layoutKey]) },
      }));
    }
    const onReset = (e: Event) => {
      const detail = (e as CustomEvent).detail as { projectId?: string; layout?: string } | string | undefined;
      const layout = typeof detail === 'string' ? detail : detail?.layout;
      const pid = typeof detail === 'string' ? undefined : detail?.projectId;
      if (pid !== projectId || layout !== layoutKey) return;
      const nextMap = { ...weightsMapRef.current };
      delete nextMap[key];
      weightsMapRef.current = nextMap;
      if (isControlledRef.current) {
        setDraggingWeightsMap(null);
      } else {
        setInternalWeightsMap(nextMap);
      }
      onWeightsChangeRef.current?.(nextMap);
      if (layoutKey) {
        window.dispatchEvent(new CustomEvent('loom-splits-dirty', {
          detail: { projectId, layout: layoutKey, dirty: false },
        }));
      }
    };
    window.addEventListener('loom-reset-splits', onReset);
    return () => window.removeEventListener('loom-reset-splits', onReset);
  }, [key, cols, rows, layoutKey, projectId, weightsMap]);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
    };
  }, []);

  const startDrag = (line: GridSplitLine) => (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    activeDragCleanupRef.current?.();
    latestRef.current = null;
    latestMapRef.current = null;
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const isCol = line.axis === 'col';
    const size = isCol ? rect.width : rect.height;
    if (size <= 0) return;
    const startPos = isCol ? e.clientX : e.clientY;
    const startWeights = (isCol ? storedCol : storedRow).slice();
    const total = startWeights.reduce((a, b) => a + b, 0);
    const min = total * MIN_RATIO;
    let finished = false;

    const move = (ev: MouseEvent) => {
      const delta = ((isCol ? ev.clientX : ev.clientY) - startPos) / size * total;
      const next = startWeights.slice();
      const maxNext = startWeights[line.index] + (startWeights[line.index + 1] - min);
      next[line.index] = Math.min(Math.max(startWeights[line.index] + delta, min), maxNext);
      next[line.index + 1] = startWeights[line.index + 1] - (next[line.index] - startWeights[line.index]);
      updateWeights(isCol, next);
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
      if (activeDragCleanupRef.current === unmountCleanup) {
        activeDragCleanupRef.current = null;
      }
      if (!commit) return;
      setActiveLine(null);
      if (latestRef.current) {
        reportDirty(latestRef.current);
        if (latestMapRef.current) {
          onWeightsChangeRef.current?.(latestMapRef.current);
        }
      }
      if (isControlledRef.current) {
        setDraggingWeightsMap(null);
      }
    };
    const up = () => cleanup(true);
    const unmountCleanup = () => cleanup(false);

    activeDragCleanupRef.current = unmountCleanup;
    document.body.classList.add('loom-resizing');
    document.body.style.cursor = isCol ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    setActiveLine(line);
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', up, true);
    window.addEventListener('blur', up);
  };

  const colBoundaryPct = (index: number) => storedCol.slice(0, index + 1).reduce((a, b) => a + b, 0) / totalCol * 100;
  const rowBoundaryPct = (index: number) => storedRow.slice(0, index + 1).reduce((a, b) => a + b, 0) / totalRow * 100;
  const rangePct = (weights: number[], total: number, start: number, span: number) => ({
    start: weights.slice(0, start).reduce((a, b) => a + b, 0) / total * 100,
    span: weights.slice(start, start + span).reduce((a, b) => a + b, 0) / total * 100,
  });
  const rowRange = (line: GridSplitLine) => rangePct(storedRow, totalRow, line.start, line.span);
  const colRange = (line: GridSplitLine) => rangePct(storedCol, totalCol, line.start, line.span);

  return (
    <div ref={containerRef} className="grid-pane-container" style={{
      flex: 1,
      minHeight: 0,
      display: grid ? 'grid' : 'flex',
      flexDirection: grid ? undefined : 'column',
      position: 'relative',
      gridTemplateColumns: grid ? storedCol.map(w => `${w}fr`).join(' ') : undefined,
      gridTemplateRows: grid ? storedRow.map(w => `${w}fr`).join(' ') : undefined,
      gridTemplateAreas: grid ? areas : undefined,
      gap: 0,
      backgroundColor: grid ? 'var(--border-subtle, #27272a)' : undefined,
    }}>
      {children}
      {grid && lines.map(line => {
        const isHighlighted = hovered === line || (activeLine !== null && activeLine.axis === line.axis && activeLine.index === line.index);
        return line.axis === 'col' ? (
        <div
          key={`col-${line.index}`}
          data-testid={`split-col-${line.index}`}
          onMouseDown={startDrag(line)}
          onMouseEnter={() => setHovered(line)}
          onMouseLeave={() => setHovered(l => (l === line ? null : l))}
          style={{
            position: 'absolute',
            left: `calc(${colBoundaryPct(line.index)}% - ${HANDLE_SIZE / 2}px)`,
            top: `${rowRange(line).start}%`,
            height: `${rowRange(line).span}%`,
            width: HANDLE_SIZE,
            cursor: 'col-resize',
            zIndex: 20,
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <div
            aria-hidden="true"
            style={{
              width: HIGHLIGHT_SIZE,
              height: '100%',
              borderRadius: 1,
              pointerEvents: 'none',
              backgroundColor: isHighlighted ? 'var(--accent-purple)' : 'transparent',
              transition: 'background-color 0.15s',
            }}
          />
        </div>
      ) : (
        <div
          key={`row-${line.index}`}
          data-testid={`split-row-${line.index}`}
          onMouseDown={startDrag(line)}
          onMouseEnter={() => setHovered(line)}
          onMouseLeave={() => setHovered(l => (l === line ? null : l))}
          style={{
            position: 'absolute',
            top: `calc(${rowBoundaryPct(line.index)}% - ${HANDLE_SIZE / 2}px)`,
            left: `${colRange(line).start}%`,
            width: `${colRange(line).span}%`,
            height: HANDLE_SIZE,
            cursor: 'row-resize',
            zIndex: 20,
            display: 'flex',
            alignItems: 'center',
          }}
        >
          <div
            aria-hidden="true"
            style={{
              width: '100%',
              height: HIGHLIGHT_SIZE,
              borderRadius: 1,
              pointerEvents: 'none',
              backgroundColor: isHighlighted ? 'var(--accent-purple)' : 'transparent',
              transition: 'background-color 0.15s',
            }}
          />
        </div>
      );
      })}
      {activeLine && (
        <div
          data-testid="split-drag-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            cursor: activeLine.axis === 'col' ? 'col-resize' : 'row-resize',
            userSelect: 'none',
            backgroundColor: 'transparent',
          }}
        />
      )}
    </div>
  );
}