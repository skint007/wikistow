// Where the person is in the page the reader shows (#1322), kept across
// every time the page is drawn afresh: the space's tree resolving its
// links, a move found, a newer version, the WebView drawn again. The
// page's own script says where they are as they read, and is told it again
// once a new document is there (`apps/mobile-editor/src/reader-place.ts`),
// so nothing here guesses when the last redraw is. A link to another
// page's heading opens it there, as the place it starts at.
import { useCallback, useEffect, useRef, type ComponentRef, type RefObject } from 'react';
import type { WebView } from 'react-native-webview';

/**
 * A place in the page, as its script says it and takes it back: kept as
 * given, which the script checks. `near` and `heading` are elements by ID,
 * and how far below their tops the window is; `top` the window's offset.
 */
type Place = {
  near?: { id: string; offset: number } | null;
  heading?: { id: string; offset: number } | null;
  top?: number;
};

/** The place at the heading `id`, where the page opens at it, or goes to it, as the script's `goneTo`. */
function goneTo(was: Place | null, id: string): Place {
  return {
    near: { id, offset: 0 },
    heading: was?.heading ?? null,
    ...(was?.top !== undefined && { top: was.top }),
  };
}

/**
 * The person's place in the page `pageId`, opened at `heading` if a link
 * named one, in the reader's WebView `view`: `ready` once a document's
 * script is there, `heard` as it says where the person is, and `go` to go
 * to a heading of the page and stay there.
 */
export function useReaderPlace(
  view: RefObject<ComponentRef<typeof WebView> | null>,
  pageId: string,
  heading: string | null,
): {
  ready: (doc: string) => void;
  heard: (doc: string, place: unknown) => void;
  go: (id: string) => void;
} {
  const place = useRef<Place | null>(heading ? goneTo(null, heading) : null);
  // The document whose script last said it was there: only its word counts.
  const shown = useRef<string | null>(null);
  const asked = useRef({ pageId, heading });
  const inject = useCallback(
    (script: string) => view.current?.injectJavaScript(`${script}; true;`),
    [view],
  );
  // Another page, or another heading of it asked for (the screen opened
  // again from Search or a link): it starts there. Another page's document
  // says nothing for this one until it is drawn.
  useEffect(() => {
    const before = asked.current;
    if (before.pageId === pageId && before.heading === heading) return;
    asked.current = { pageId, heading };
    place.current = heading ? goneTo(null, heading) : null;
    if (before.pageId !== pageId) shown.current = null;
    else if (heading)
      inject(`window.wikistowScroll && window.wikistowScroll(${JSON.stringify(heading)})`);
  }, [pageId, heading, inject]);
  const ready = useCallback(
    (doc: string) => {
      shown.current = doc;
      inject(`window.wikistowPlace && window.wikistowPlace(${JSON.stringify(place.current)})`);
    },
    [inject],
  );
  const heard = useCallback((doc: string, said: unknown) => {
    if (doc === '' || doc !== shown.current) return;
    if (typeof said === 'object' && said !== null) place.current = said as Place;
  }, []);
  const go = useCallback(
    (id: string) => {
      // Kept here too, so a document drawn before its script says so starts there.
      place.current = goneTo(place.current, id);
      inject(`window.wikistowScroll && window.wikistowScroll(${JSON.stringify(id)})`);
    },
    [inject],
  );
  return { ready, heard, go };
}
