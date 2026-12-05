import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { z } from 'zod';
import { cn } from '@/lib/utils';
import { useT } from '../i18n';
import { deviceStore } from './device-store';

/**
 * The columns beside the page on a wide window, which the person can drag
 * wider or narrower (#877): the space's sidebar, before the page, and the
 * Assistant's or Comments' column, after it, which the two share. Each
 * keeps to its limits, and the page between them to `PAGE_LEAST`.
 */
export const COLUMNS = {
  sidebar: { least: 200, most: 480, side: 'before' },
  aside: { least: 300, most: 640, side: 'after' },
} as const;
export type Column = keyof typeof COLUMNS;

/** The page's least width while columns are beside it; they give way first. */
export const PAGE_LEAST = 420;

/** The right column's width until the person drags it. The sidebar's is the theme's `--sidebar-width`. */
const ASIDE_WIDTH = 380;

/** How far one arrow key press moves a splitter. */
const STEP = 16;

// The width the person chose for a column, kept on this device for every
// space and the Workshop (`null`: the default).
const useKept = deviceStore<number | null>(
  'wikistow.column-width.',
  z.number().int().positive().nullable(),
  null,
);

/** The width chosen for `column` (`null`: its default), and a setter. */
export function useColumnWidth(column: Column) {
  const [width, update] = useKept(null, column);
  const set = (next: number | null) => update(() => next);
  return [width, set] as const;
}

/**
 * The grid track for `column`: its chosen width, or its default, within its
 * limits, as far as the window leaves room for it beside the page's least.
 * A narrower window squeezes it towards its least without forgetting the
 * choice. The sidebar's default is the theme's `--sidebar-width` as it is,
 * which may be any track size, so only its least applies.
 */
function track(column: Column, width: number | null) {
  const { least, most } = COLUMNS[column];
  if (width === null && column === 'sidebar') return `minmax(${least}px,var(--sidebar-width))`;
  const wanted = width ?? ASIDE_WIDTH;
  return `minmax(${least}px,${Math.min(most, Math.max(least, wanted))}px)`;
}

const PAGE = `minmax(${PAGE_LEAST}px,1fr)`;

/**
 * The grid's columns, as `--side-columns` for its `grid-cols-(--side-columns)`: the
 * sidebar if `sidebar`, the page, and the right column if `aside`.
 */
export function columnsStyle(
  widths: { sidebar?: number | null; aside?: number | null },
  shown: { sidebar: boolean; aside: boolean },
): CSSProperties {
  const tracks = [
    ...(shown.sidebar ? [track('sidebar', widths.sidebar ?? null)] : []),
    PAGE,
    ...(shown.aside ? [track('aside', widths.aside ?? null)] : []),
  ];
  return { '--side-columns': tracks.join(' ') } as CSSProperties;
}

/** A column's width as drawn now, and the most it can take beside the page. */
type Measure = { now: number; most: number };

/** `column`'s track in `grid`, and the page's beside it, as the grid lays them out now. */
function measure(grid: Element, column: Column): Measure | null {
  const tracks = getComputedStyle(grid)
    .gridTemplateColumns.split(' ')
    .map((size) => Number.parseFloat(size));
  if (tracks.length < 2 || tracks.some((size) => !Number.isFinite(size))) return null;
  const before = COLUMNS[column].side === 'before';
  const now = (before ? tracks[0] : tracks.at(-1)) ?? 0;
  const page = (before ? tracks[1] : tracks.at(-2)) ?? 0;
  const { least, most } = COLUMNS[column];
  // Wider only as far as the page keeps its least, and never narrower than the column is.
  const room = Math.min(most, now + Math.max(0, page - PAGE_LEAST));
  return { now: Math.round(now), most: Math.max(least, Math.round(now), Math.round(room)) };
}

/**
 * The handle on `column`'s edge beside the page: a focusable splitter. Drag
 * it, or press the arrow keys on it, to resize the column, Home and End for
 * its least and most; double-click it to put back the default. It goes in
 * the columns' grid (`columnsStyle`), positioned over the gap between the
 * column and the page, so it takes no cell there.
 */
export function ColumnSplitter({
  column,
  label,
  className,
}: {
  column: Column;
  /** What the splitter resizes, such as "Sidebar width". */
  label: string;
  className?: string;
}) {
  const { t } = useT('shell');
  const [width, setWidth] = useColumnWidth(column);
  const ref = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState<Measure | null>(null);
  const drag = useRef<{
    pointer: number;
    x: number;
    from: number;
    most: number;
    /** The width chosen before the drag, kept while the drag changes nothing. */
    kept: number | null;
  } | null>(null);
  const [dragging, setDragging] = useState(false);
  const { least } = COLUMNS[column];
  // Moving right widens the sidebar, and narrows the column on the page's right.
  const sign = COLUMNS[column].side === 'before' ? 1 : -1;

  // Follow the grid: the window resizing, the other column's width, a column opening.
  useLayoutEffect(() => {
    const grid = ref.current?.parentElement;
    if (!grid) return;
    const update = () => {
      const next = measure(grid, column);
      setShown((last) =>
        last && next && last.now === next.now && last.most === next.most ? last : next,
      );
    };
    update();
    const resized = new ResizeObserver(update);
    const watch = () => {
      resized.disconnect();
      resized.observe(grid);
      for (const child of grid.children) resized.observe(child);
    };
    watch();
    const changed = new MutationObserver(watch);
    changed.observe(grid, { childList: true });
    return () => {
      resized.disconnect();
      changed.disconnect();
    };
  }, [column]);

  // The width `next` asks for, within the column's limits and `most`.
  const within = (next: number, most: number) => Math.round(Math.min(most, Math.max(least, next)));

  return (
    <div
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={least}
      aria-valuemax={shown?.most ?? COLUMNS[column].most}
      aria-valuenow={shown?.now ?? width ?? undefined}
      tabIndex={0}
      title={t('splitter.title')}
      data-dragging={dragging || undefined}
      className={cn(
        // Over the 14px gap beside the column, on the column's row only.
        // Its focus shows as the line below, and as an outline in forced colours only.
        'group/splitter absolute inset-y-0 z-10 row-[1/2] w-3.5 cursor-col-resize touch-none focus-visible:outline-hidden',
        // A line down its middle shows on hover, focus and while dragging.
        'after:absolute after:inset-y-3 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:rounded-full after:bg-transparent after:transition-colors',
        'hover:after:bg-border focus-visible:after:bg-ring data-dragging:after:bg-primary',
        COLUMNS[column].side === 'before' ? 'col-[1/2] left-full' : 'col-[-2/-1] right-full',
        className,
      )}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const grid = ref.current?.parentElement;
        const at = grid && measure(grid, column);
        if (!at) return;
        // No text selection while dragging; the focus still moves here.
        event.preventDefault();
        ref.current?.focus();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointer: event.pointerId,
          x: event.clientX,
          from: at.now,
          most: at.most,
          kept: width,
        };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const held = drag.current;
        if (!held || held.pointer !== event.pointerId) return;
        const next = within(held.from + sign * (event.clientX - held.x), held.most);
        // Back where it started, or blocked there by a squeezed window: the
        // width chosen before stays, so it comes back as the window widens.
        setWidth(next === held.from ? held.kept : next);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        setDragging(false);
      }}
      onDoubleClick={() => setWidth(null)}
      onKeyDown={(event) => {
        const grid = ref.current?.parentElement;
        const at = grid && measure(grid, column);
        if (!at) return;
        let next: number;
        if (event.key === 'ArrowLeft') next = at.now - sign * STEP;
        else if (event.key === 'ArrowRight') next = at.now + sign * STEP;
        else if (event.key === 'Home') next = least;
        else if (event.key === 'End') next = at.most;
        else if (event.key === 'Enter') {
          event.preventDefault();
          return setWidth(null);
        } else return;
        event.preventDefault();
        // A key that changes nothing, as the page leaves no room, keeps the width chosen before.
        if (within(next, at.most) !== at.now) setWidth(within(next, at.most));
      }}
    />
  );
}
