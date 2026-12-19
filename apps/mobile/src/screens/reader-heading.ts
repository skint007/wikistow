// The heading the reader holds the person at (#1322): the one a link to
// another page named (`[[Plan#Dates]]`), and the one chosen in **On this
// page** or by a link to a heading of the page itself. The page is drawn
// afresh just after it opens, as the space's tree resolves its links or a
// move is found, and the WebView then starts at the top: each document
// drawn is sent to the heading again, until the person touches the page or
// finds in it. Nothing here guesses which redraw is the last. Keeping the
// place the person scrolled to through later redraws is not this (#1380).
import { useCallback, useEffect, useMemo, useRef, type ComponentRef, type RefObject } from 'react';
import type { WebView } from 'react-native-webview';

/**
 * Where the reader of one screen holds the person, by heading ID, as what
 * happens to the screen changes it. Each step says the heading to go to
 * now, if any.
 */
export class HeadingAim {
  private at: string | null;
  private asked: { pageId: string; heading: string | null };

  /** A screen opened on `pageId`, at `heading` where a link named one. */
  constructor(pageId: string, heading: string | null) {
    this.at = heading;
    this.asked = { pageId, heading };
  }

  /**
   * The screen's page or heading asked for changed (opened again from a
   * link or Search): another page starts at its own heading, or the top,
   * once its document is drawn; the same page goes to a new heading now,
   * and opened again without one stays as it is.
   */
  opened(pageId: string, heading: string | null): string | null {
    const before = this.asked;
    if (before.pageId === pageId && before.heading === heading) return null;
    this.asked = { pageId, heading };
    if (before.pageId !== pageId) {
      this.at = heading;
      return null;
    }
    if (heading === null) return null;
    this.at = heading;
    return heading;
  }

  /** The heading held, if any: a move's screen opens at it. */
  get held(): string | null {
    return this.at;
  }

  /** A document of the page was drawn: it goes to the heading held. */
  drawn(): string | null {
    return this.at;
  }

  /** The person chose a heading of the page (On this page, a link to one): it is held. */
  go(id: string): string {
    this.at = id;
    return id;
  }

  /** The page's own link to a heading took the person there (`went`). */
  went(id: string): void {
    this.at = id;
  }

  /** The person touched the page, or went elsewhere in it, as Find does: nothing is held. */
  left(): void {
    this.at = null;
  }
}

const scrollScript = (id: string) =>
  `window.wikistowScroll && window.wikistowScroll(${JSON.stringify(id)}); true;`;

/**
 * The heading the reader's WebView `view` holds the person at, for the
 * page `pageId` opened at `heading`: `drawn` once a document's script is
 * there, `said` for what the script says of it (true where it was about
 * this), `go` to a heading of the page, `left` as the person goes
 * elsewhere in it from outside the page, as Find on page does, and
 * `held`, the heading held now.
 */
export function useReaderHeading(
  view: RefObject<ComponentRef<typeof WebView> | null>,
  pageId: string,
  heading: string | null,
): {
  drawn: () => void;
  said: (message: { type: string } & Record<string, unknown>) => boolean;
  go: (id: string) => void;
  left: () => void;
  held: () => string | null;
} {
  const aim = useRef<HeadingAim | null>(null);
  aim.current ??= new HeadingAim(pageId, heading);
  const scroll = useCallback(
    (id: string | null) => {
      if (id !== null) view.current?.injectJavaScript(scrollScript(id));
    },
    [view],
  );
  useEffect(() => {
    scroll(aim.current!.opened(pageId, heading));
  }, [pageId, heading, scroll]);
  const drawn = useCallback(() => scroll(aim.current!.drawn()), [scroll]);
  const go = useCallback((id: string) => scroll(aim.current!.go(id)), [scroll]);
  const left = useCallback(() => aim.current!.left(), []);
  const held = useCallback(() => aim.current!.held, []);
  const said = useCallback((message: { type: string } & Record<string, unknown>) => {
    if (message.type === 'left') {
      aim.current!.left();
      return true;
    }
    if (message.type === 'went') {
      if (typeof message['id'] === 'string') aim.current!.went(message['id']);
      return true;
    }
    return false;
  }, []);
  return useMemo(() => ({ drawn, said, go, left, held }), [drawn, said, go, left, held]);
}
