import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { DiscardSheet } from './DiscardSheet';
import { HistorySheet } from './HistorySheet';
import type { SheetProps } from './sheet-parts';

/** The page's sheets: History on its bar, Discard changes in its menu. */
export type SheetName = 'history' | 'discard';

/** Which sheet is open, if any, bound to the page as it opened (`usePageSheet`). */
export type PageSheet = {
  shown: SheetName | null;
  /** The page and its access as the sheet opened on them. */
  scope: string;
  open: (sheet: SheetName) => void;
  close: () => void;
};

/**
 * The sheet open on the page, bound to `scope`, the page and its access
 * as it opened: once either changes, as the Page route turns to another
 * page from Search, or the server takes this one away, the sheet is gone,
 * and nothing it was asked for comes back with them. What it says is
 * worked out inside it, so nothing asks after a wait (#1255).
 */
export function usePageSheet(scope: string): PageSheet {
  const [held, setHeld] = useState<{ name: SheetName; scope: string } | null>(null);
  const now = useRef(scope);
  now.current = scope;
  useEffect(() => {
    setHeld((before) => (before && before.scope !== scope ? null : before));
  }, [scope]);
  const open = useCallback((name: SheetName) => setHeld({ name, scope: now.current }), []);
  const close = useCallback(() => setHeld(null), []);
  return { shown: held && held.scope === scope ? held.name : null, scope, open, close };
}

/** The sheet open on the page, drawn afresh for each page and access it opens on (`scope`). */
export function PageSheets({
  sheet,
  ...props
}: { sheet: PageSheet } & Omit<SheetProps, 'onClose' | 'reload'>) {
  const queries = useQueryClient();
  const { spaceId, pageId } = props.page;
  const reload = useCallback(() => {
    void queries.invalidateQueries({ queryKey: ['page', spaceId] });
    void queries.invalidateQueries({ queryKey: ['tree', spaceId] });
    void queries.invalidateQueries({ queryKey: ['history', spaceId, pageId] });
  }, [queries, spaceId, pageId]);
  if (sheet.shown === null) return null;
  const given = { ...props, onClose: sheet.close, reload };
  return sheet.shown === 'history' ? (
    <HistorySheet key={sheet.scope} {...given} />
  ) : (
    <DiscardSheet key={sheet.scope} {...given} />
  );
}
