import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { CopiesSheet } from './CopiesSheet';
import { DiscardSheet } from './DiscardSheet';
import { HistorySheet } from './HistorySheet';
import { linksKey, PublicLinkSheet } from './PublicLinkSheet';
import { copiesKey, PublishElsewhereSheet } from './PublishElsewhereSheet';
import { PublishLinkedSheet } from './PublishLinkedSheet';
import type { SheetProps } from './sheet-parts';
import { UnpublishSheet } from './UnpublishSheet';

/**
 * The page's sheets: History on its bar; Discard changes, Publish to
 * another space…, its copies there, Share public link… and Unpublish… in
 * its menu; and Publish on a page with a public link, which asks first.
 */
export type SheetName =
  | 'history'
  | 'discard'
  | 'publishElsewhere'
  | 'copies'
  | 'publicLink'
  | 'publishLinked'
  | 'unpublish';

/** Sheets only someone who can publish the page has: they close once that changes. */
const PUBLISHERS: ReadonlySet<SheetName> = new Set([
  'publishElsewhere',
  'copies',
  'publicLink',
  'publishLinked',
  'unpublish',
]);

const SHEETS: Record<SheetName, (props: SheetProps) => ReactNode> = {
  history: HistorySheet,
  discard: DiscardSheet,
  publishElsewhere: PublishElsewhereSheet,
  copies: CopiesSheet,
  publicLink: PublicLinkSheet,
  publishLinked: PublishLinkedSheet,
  unpublish: UnpublishSheet,
};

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
    void queries.invalidateQueries({ queryKey: linksKey(spaceId) });
    void queries.invalidateQueries({ queryKey: copiesKey({ spaceId, pageId }) });
  }, [queries, spaceId, pageId]);
  // Publish rights taken away while one is open, as an owner can while
  // leaving the person an editor: the page loads again with them gone, and
  // nothing the sheet loaded for a publisher stays on screen.
  const { opened } = props;
  const lost =
    sheet.shown !== null &&
    PUBLISHERS.has(sheet.shown) &&
    !!opened &&
    (opened.viewer.role === 'reader' || !opened.viewer.canPublish);
  const { close } = sheet;
  useEffect(() => {
    if (lost) close();
  }, [lost, close]);
  if (sheet.shown === null || lost) return null;
  const Shown = SHEETS[sheet.shown];
  return <Shown key={sheet.scope} {...props} onClose={sheet.close} reload={reload} />;
}
