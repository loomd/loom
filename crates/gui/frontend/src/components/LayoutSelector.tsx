import { useCallback, useEffect, useRef, useState } from 'react';
import type { GridLayout } from '../hooks/useTabs';
import { GRID_LAYOUTS, isCompositeLayout, layoutPreview } from '../hooks/useTabs';
import type { SplitDirection } from '../splitTree';
import { MAX_SPLIT_COLS, MAX_SPLIT_ROWS } from '../splitTree';
import { useI18n } from '../I18nContext';

interface SplitButtonsProps {
  onSplit: (direction: SplitDirection, placeBefore?: boolean) => void;
  canSplitHorizontal: boolean;
  canSplitVertical: boolean;
  horizontalCount: number;
  verticalCount: number;
}

export function SplitButtons({
  onSplit,
  canSplitHorizontal,
  canSplitVertical,
  horizontalCount,
  verticalCount,
}: SplitButtonsProps) {
  const { t } = useI18n();
  const hLabel = t('proj.layout.splitHorizontal');
  const vLabel = t('proj.layout.splitVertical');
  const hTitle = canSplitHorizontal
    ? `${t('proj.layout.splitCount', { label: hLabel, count: String(horizontalCount), max: String(MAX_SPLIT_COLS) })} · ${t('proj.layout.splitReverseHintH')}`
    : t('proj.layout.splitLimitReached', { label: hLabel, max: String(MAX_SPLIT_COLS) });
  const vTitle = canSplitVertical
    ? `${t('proj.layout.splitCount', { label: vLabel, count: String(verticalCount), max: String(MAX_SPLIT_ROWS) })} · ${t('proj.layout.splitReverseHintV')}`
    : t('proj.layout.splitLimitReached', { label: vLabel, max: String(MAX_SPLIT_ROWS) });

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
      <button
        type="button"
        className="split-action-btn"
        data-testid="split-horizontal-btn"
        disabled={!canSplitHorizontal}
        title={hTitle}
        aria-label={hLabel}
        onClick={(e) => (e.ctrlKey || e.metaKey ? onSplit('horizontal', true) : onSplit('horizontal'))}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2" y="2.5" width="12" height="11" rx="2" />
          <line x1="8" y1="2.5" x2="8" y2="13.5" />
        </svg>
      </button>
      <button
        type="button"
        className="split-action-btn"
        data-testid="split-vertical-btn"
        disabled={!canSplitVertical}
        title={vTitle}
        aria-label={vLabel}
        onClick={(e) => (e.ctrlKey || e.metaKey ? onSplit('vertical', true) : onSplit('vertical'))}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2" y="2.5" width="12" height="11" rx="2" />
          <line x1="2" y1="8" x2="14" y2="8" />
        </svg>
      </button>
    </div>
  );
}

interface LayoutOptionProps {
  active: boolean;
  label: string;
  cols: number;
  rows: number;
  areas: string;
  onClick: () => void;
}

function LayoutOption({ active, label, cols, rows, areas, onClick }: LayoutOptionProps) {
  const letters = Array.from(new Set(areas.replaceAll('"', '').split(/\s+/).filter(Boolean)));
  return (
    <button
      onClick={onClick}
      title={label}
      style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', padding: '6px',
        cursor: 'pointer', borderRadius: 'var(--radius-sm, 6px)', border: '1px solid',
        borderColor: active ? 'var(--accent-emerald, #10b981)' : 'var(--border-subtle, #27272a)',
        backgroundColor: active ? 'rgba(16, 185, 129, 0.12)' : 'var(--bg-elevated, #18181b)',
        transition: 'border-color 0.15s, background-color 0.15s',
      }}
    >
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, 10px)`, gridTemplateRows: `repeat(${rows}, 10px)`, gap: '2px', gridTemplateAreas: areas }}>
        {letters.map(ch => (
          <div key={ch} style={{ gridArea: ch, minWidth: 0, minHeight: 0, borderRadius: 2, backgroundColor: active ? 'var(--accent-emerald, #10b981)' : 'var(--text-tertiary, #71717a)' }} />
        ))}
      </div>
      <span style={{ fontSize: '0.68rem', color: 'var(--text-secondary, #a1a1aa)', userSelect: 'none' }}>{label}</span>
    </button>
  );
}

interface LayoutSelectorProps {
  layoutMode: GridLayout | null;
  pendingLayout?: GridLayout | null;
  onRestorePending?: () => void;
  onSelect: (layout: GridLayout | null) => void;
  projectId?: string;
}

export function LayoutSelector({ layoutMode, pendingLayout, onRestorePending, onSelect, projectId }: LayoutSelectorProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [dirtyLayouts, setDirtyLayouts] = useState<Set<string>>(() => new Set());
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLDivElement>(null);
  const effectiveMode = layoutMode ?? pendingLayout ?? null;
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCloseTimeout = useCallback(() => {
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
  }, []);

  const handleMouseEnter = () => {
    clearCloseTimeout();
    setOpen(true);
  };

  const handleMouseLeave = () => {
    clearCloseTimeout();
    closeTimeoutRef.current = setTimeout(() => {
      setOpen(false);
    }, 20);
  };

  const closePopup = useCallback(() => {
    clearCloseTimeout();
    setOpen(false);
  }, [clearCloseTimeout]);

  useEffect(() => {
    return () => {
      clearCloseTimeout();
    };
  }, [clearCloseTimeout]);

  useEffect(() => {
    const onDirty = (e: Event) => {
      const { projectId: pid, layout, dirty } = (e as CustomEvent).detail as { projectId?: string; layout: string; dirty: boolean };
      if (pid !== projectId) return;
      setDirtyLayouts(prev => {
        if (prev.has(layout) === dirty) return prev;
        const next = new Set(prev);
        if (dirty) next.add(layout);
        else next.delete(layout);
        return next;
      });
    };
    window.addEventListener('loom-splits-dirty', onDirty);
    return () => window.removeEventListener('loom-splits-dirty', onDirty);
  }, [projectId]);

  const handleReset = () => {
    if (!effectiveMode) return;
    window.dispatchEvent(new CustomEvent('loom-reset-splits', { detail: { projectId, layout: effectiveMode } }));
    setDirtyLayouts(prev => {
      const next = new Set(prev);
      next.delete(effectiveMode);
      return next;
    });
    closePopup();
  };

  const handleClick = () => {
    if (!layoutMode && pendingLayout && onRestorePending) {
      onRestorePending();
      return;
    }
    clearCloseTimeout();
    setOpen(o => !o);
  };

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (btnRef.current?.contains(e.target as Node) || containerRef.current?.contains(e.target as Node)) return;
      closePopup();
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') closePopup(); };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, closePopup]);

  return (
    <div
      ref={containerRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '2px' }}
    >
      <div
        ref={btnRef}
        onClick={handleClick}
        className={`workspace-tab-item ${effectiveMode ? 'active' : ''}`}
        title={t('proj.layout.title')}
        style={{
          gap: '6px', padding: '4px 4px', cursor: 'pointer',
        }}
      >
        <span style={{ display: 'inline-grid', gridTemplateAreas: '"content"', placeItems: 'center' }}>
          <span
            style={{
              gridArea: 'content',
              visibility: 'hidden',
              userSelect: 'none',
              whiteSpace: 'nowrap',
            }}
            aria-hidden="true"
          >
            {t('proj.layout.multi')}
          </span>
          <span
            style={{
              gridArea: 'content',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              textAlign: 'center',
            }}
          >
            {effectiveMode ? effectiveMode : t('proj.layout.multi')}
          </span>
        </span>
      </div>
      {open && (
        <div style={{
          position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 100,
          backgroundColor: 'var(--bg-modal, #1c1917)', border: '1px solid var(--border-subtle, #27272a)',
          borderRadius: 'var(--radius-md, 8px)', padding: '8px', boxShadow: '0 8px 24px rgba(0, 0, 0, 0.4)',
        }}>
          <div
            style={{
              position: 'absolute',
              top: -8,
              left: 0,
              right: 0,
              height: 8,
            }}
          />
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 4px 6px', userSelect: 'none' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{t('proj.layout.title')}</span>
            <button
              onClick={handleReset}
              title={t('proj.layout.reset')}
              disabled={!effectiveMode}
              style={{
                fontSize: '0.68rem',
                color: effectiveMode ? 'var(--text-secondary, #a1a1aa)' : 'var(--text-tertiary, #52525b)',
                cursor: effectiveMode ? 'pointer' : 'default',
                padding: '2px 6px',
                borderRadius: 'var(--radius-sm, 4px)',
                border: '1px solid',
                borderColor: (effectiveMode && dirtyLayouts.has(effectiveMode)) ? 'var(--accent-purple, #a855f7)' : 'var(--border-subtle, #27272a)',
                backgroundColor: 'var(--bg-elevated, #18181b)',
                opacity: effectiveMode ? 1 : 0.5,
                userSelect: 'none',
              }}
            >
              {t('proj.layout.reset')}
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, auto)', gap: '6px' }}>
            <LayoutOption active={effectiveMode === null} label={t('proj.layout.single')} {...layoutPreview(null)}
              onClick={() => { onSelect(null); closePopup(); }} />
            {GRID_LAYOUTS.map(l => {
              const { cols, rows, areas } = layoutPreview(l);
              return (
                <LayoutOption key={l} active={effectiveMode === l} label={isCompositeLayout(l) ? l : `${cols}×${rows}`} cols={cols} rows={rows} areas={areas}
                  onClick={() => { onSelect(l); closePopup(); }} />
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
