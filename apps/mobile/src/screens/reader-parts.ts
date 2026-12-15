// The parts of a page the reader fills in after drawing it (`Part`,
// `reader.ts`): diagrams, drawn in the session's diagram frame; query
// tables and references to other pages' values, from the session's search
// index, as this person may see each now. Each goes into the page in the
// WebView by the reader's own script (`READER_SCRIPT`), so the page isn't
// drawn again, and its place in it kept, as a part changes.
import type { LinkablePage } from '@wikistow/client';
import type { SpaceId } from '@wikistow/contracts';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type RefObject,
} from 'react';
import type { WebView, WebViewMessageEvent } from 'react-native-webview';
import { failureReason } from '../diagrams';
import { queryShown } from '../page-query';
import type { Tree } from '../pages';
import type { DiagramState, PageDocument, PartState, ReadPage } from '../reader';
import { onWithdrawn, withdrawnCount } from '../withdrawals';
import { usePhoneIndex } from './page-index';
import type { PagesTools } from './PagesTab';

/**
 * The reader's own script, which the app gives the WebView (`injectedJavaScript`).
 * The page itself runs none: its policy allows no script, and what it
 * holds is sanitized. This puts each part the app sends in its place
 * (`wikistowParts`), as HTML the app made from the page's own tree and
 * values, marks a Copy that copied (`wikistowCopied`), and says when it's
 * there to take them.
 */
export const READER_SCRIPT = `(function () {
  window.wikistowParts = function (parts) {
    for (var id in parts) {
      var at = document.getElementById(id);
      if (at) at.innerHTML = parts[id];
    }
  };
  // A code block's Copy says it copied, for a moment, as the web's does.
  window.wikistowCopied = function (at, said) {
    var link = document.querySelector('a.copy[href="wikistow-copy:' + Number(at) + '"]');
    if (!link) return;
    var was = link.getAttribute('data-said') || link.textContent;
    link.setAttribute('data-said', was);
    link.textContent = said;
    clearTimeout(link.wikistowTimer);
    link.wikistowTimer = setTimeout(function () {
      link.textContent = was;
    }, 1500);
  };
  window.ReactNativeWebView.postMessage(JSON.stringify({ type: 'ready' }));
})();
true;`;

/**
 * Each part of `document` as it is now, its HTML by its element's ID. The
 * index is wanted only while the page has a query table or a reference to
 * another page's value.
 */
export function useReaderParts(
  tools: PagesTools,
  {
    document,
    read,
    spaceId,
    pageId,
    pages,
    table,
    tree,
  }: {
    document: PageDocument | null;
    read: ReadPage | null;
    spaceId: SpaceId;
    pageId: string;
    pages: readonly LinkablePage[] | null;
    table: ReadonlyMap<string, string>;
    /** The space's tree, for a query's folders: null while it loads, undefined if it couldn't. */
    tree: Tree | null | undefined;
  },
): Record<string, string> {
  const lib = tools.library.reader;
  const words = tools.words.reader;
  const parts = document?.parts ?? [];
  const wanted = parts.some((part) => part.kind !== 'diagram');
  const { indexing, keptRuns } = usePhoneIndex(tools.index, wanted);
  // What the server took away since: the parts read again at once.
  const withdrawals = useSyncExternalStore(onWithdrawn, withdrawnCount);

  // Each diagram, drawn in Mermaid's own light theme, as the reader's page is light.
  const sources = useMemo(
    () => [...new Set(parts.flatMap((part) => (part.kind === 'diagram' ? [part.source] : [])))],
    [parts],
  );
  const [drawn, setDrawn] = useState<ReadonlyMap<string, DiagramState>>(new Map());
  useEffect(() => {
    let gone = false;
    const frameWords = {
      notLoaded: words.diagramNotLoaded,
      tooLong: words.diagramTooLong,
      failed: words.diagramFrameFailed,
      locked: words.diagramLocked,
    };
    for (const source of sources) {
      tools.diagrams.draw(source, null).then(
        (svg) => {
          if (!gone) setDrawn((now) => new Map(now).set(source, { kind: 'drawn', svg }));
        },
        (error: unknown) => {
          if (gone) return;
          const why = failureReason(error, frameWords);
          setDrawn((now) => new Map(now).set(source, { kind: 'failed', why }));
        },
      );
    }
    return () => {
      gone = true;
    };
  }, [sources, tools.diagrams, words]);

  return useMemo(() => {
    if (!document || !read) return {};
    const ready = indexing?.state === 'ready' ? indexing : null;
    const allowed = ready ? tools.index.allowed(ready) : () => false;
    // Only what this person may see now, as Search finds it.
    const index = ready
      ? {
          page: (space: SpaceId, page: Parameters<typeof ready.index.page>[1]) => {
            const entry = ready.index.page(space, page);
            return entry && allowed(entry) ? entry : undefined;
          },
        }
      : undefined;
    const others = lib.otherPages(
      index,
      { spaceId, selfId: pageId, pages, links: table },
      read.data,
    );
    const html: Record<string, string> = {};
    for (const part of document.parts) {
      let state: PartState;
      if (part.kind === 'diagram') {
        state = { kind: 'diagram', state: drawn.get(part.source) ?? { kind: 'drawing' } };
      } else if (part.kind === 'query') {
        const shown = queryShown(
          part.source,
          {
            index: ready?.index ?? null,
            failed: indexing?.state === 'failed',
            allowed,
            spaceId,
            folders: tree === undefined ? undefined : (tree?.folders ?? null),
          },
          lib,
        );
        state = { kind: 'query', shown };
      } else {
        state = { kind: 'reference', other: others(part.page) };
      }
      html[part.id] = document.partHtml(part, state);
    }
    return html;
    // `withdrawals` and `keptRuns`: read again when something is taken
    // away, or the keeper kept what changed.
  }, [
    document,
    read,
    indexing,
    tools.index,
    lib,
    spaceId,
    pageId,
    pages,
    table,
    tree,
    drawn,
    withdrawals,
    keptRuns,
  ]);
}

/**
 * The parts `html` holds, put into the page in `view` once its script says
 * it's there, and each again as it changes. A page drawn afresh takes
 * them all again. What the WebView hears goes to `onMessage`.
 */
export function usePartsIn(
  view: RefObject<ComponentRef<typeof WebView> | null>,
  html: Record<string, string>,
  /**
   * The page's HTML as drawn, and how many times the WebView was drawn
   * afresh: the page loads again only when either changes, and takes the
   * parts again once its script says it's there.
   */
  page: string | null,
  drawn: number,
): { onMessage: (event: WebViewMessageEvent) => void } {
  const sent = useRef<Record<string, string> | null>(null);
  const latest = useRef(html);
  latest.current = html;
  const send = useCallback(() => {
    if (!sent.current) return;
    const changed: Record<string, string> = {};
    let any = false;
    for (const [id, part] of Object.entries(latest.current)) {
      if (sent.current[id] === part) continue;
      changed[id] = part;
      any = true;
    }
    if (!any) return;
    sent.current = { ...sent.current, ...changed };
    view.current?.injectJavaScript(`window.wikistowParts(${JSON.stringify(changed)}); true;`);
  }, [view]);
  // A page drawn afresh has none of them, until it says it's there.
  useEffect(() => {
    sent.current = null;
  }, [page, drawn]);
  useEffect(send, [html, send]);
  const onMessage = useCallback(
    ({ nativeEvent }: WebViewMessageEvent) => {
      let message: unknown;
      try {
        message = JSON.parse(nativeEvent.data);
      } catch {
        return;
      }
      if ((message as { type?: unknown } | null)?.type !== 'ready') return;
      sent.current = {};
      send();
    },
    [send],
  );
  return { onMessage };
}
