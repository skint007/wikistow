// The parts of a page the reader fills in after drawing it (`Part`,
// `reader.ts`): diagrams, drawn in the session's diagram frame; query
// tables and references to other pages' values, from the session's search
// index, as this person may see each now. Each goes into the page in the
// WebView by the reader's own script (`useReaderScript`), so the page isn't
// drawn again, and its place in it kept, as a part changes.
import { useQuery } from '@tanstack/react-query';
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
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import { failureReason } from '../diagrams';
import { queryShown, type QueryShown } from '../page-query';
import { shown, type Tree } from '../pages';
import type { DiagramState, LinkingPage, PageDocument, PartState, ReadPage } from '../reader';
import { diagramLook, useColors } from '../theme';
import { onWithdrawn, withdrawnCount } from '../withdrawals';
import { usePhoneIndex } from './page-index';
import type { PagesTools } from './PagesTab';

/** The reader's own script, built by `apps/mobile-editor` (`src/reader-script.ts`) as text. */
const SCRIPT = require('../../assets/editor/reader-script.txt') as number;

let scriptText: Promise<string> | null = null;
function loadScript(): Promise<string> {
  scriptText ??= (async () => {
    const asset = Asset.fromModule(SCRIPT);
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error('The reader script is missing');
    return new File(asset.localUri).text();
  })();
  scriptText.catch(() => {
    scriptText = null;
  });
  return scriptText;
}

/**
 * The reader's own script, which the app gives the WebView
 * (`injectedJavaScript`), once read from the app's files; null until then.
 * The page itself runs none: its policy allows no script, and what it holds
 * is sanitized. The script puts each part the app sends in its place, finds
 * on the page, goes to a heading, and says when it's there to take them
 * (`apps/mobile-editor/src/reader-script.ts`).
 */
export function useReaderScript(): string | null {
  const [script, setScript] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const read = () =>
      void loadScript().then(
        (text) => {
          if (!gone) setScript(text);
        },
        // Read again a moment later, a few times; then the page opens
        // without it, as its static document, with none of its parts.
        () => {
          if (gone) return;
          tries += 1;
          if (tries < 3) timer = setTimeout(read, 1_000);
          else setScript('');
        },
      );
    read();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, []);
  return script;
}

/**
 * Each part of `document` as it is now, its HTML by its element's ID. The
 * index is wanted by every page, for Linked from, as the web's pages want it.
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
  const { palette } = useColors();
  const look = useMemo(() => diagramLook(palette), [palette]);
  // Every page lists those linking to it (Linked from), as the web's do, from the index.
  const { indexing, keptRuns } = usePhoneIndex(tools.index, document !== null);
  const parts = document?.parts ?? [];
  // What the server took away since: the parts read again at once.
  const withdrawals = useSyncExternalStore(onWithdrawn, withdrawnCount);

  // Each diagram, drawn in the palette's colours, as the reader's page is (#1263).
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
      tools.diagrams.draw(source, look).then(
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
  }, [sources, tools.diagrams, words, look]);

  // Each query block's table, from the index as this person may see it now.
  const queries = useMemo(() => {
    const shownOf = new Map<string, QueryShown>();
    if (!document) return shownOf;
    const ready = indexing?.state === 'ready' ? indexing : null;
    const allowed = ready ? tools.index.allowed(ready) : () => false;
    for (const part of document.parts) {
      if (part.kind !== 'query') continue;
      shownOf.set(
        part.id,
        queryShown(
          part.source,
          {
            index: ready?.index ?? null,
            failed: indexing?.state === 'failed',
            allowed,
            spaceId,
            folders: tree === undefined ? undefined : (tree?.folders ?? null),
          },
          lib,
        ),
      );
    }
    return shownOf;
    // `withdrawals` and `keptRuns`: read again when something is taken
    // away, or the keeper kept what changed.
  }, [document, indexing, tools.index, lib, spaceId, tree, withdrawals, keptRuns]);
  // Where the pages their rows' values link to went, by each row's entry,
  // when a move took them into another space this person can open, as the
  // web's `useMovedRows` (#1316): one lookup for every table of the page.
  const away = useMemo(
    () =>
      lib.rowLinksAway(
        pages,
        [...queries.values()].flatMap((shown) =>
          shown.kind === 'table'
            ? shown.rows.map((row) => ({ page: row, values: row.values }))
            : [],
        ),
      ),
    [lib, pages, queries],
  );
  const { ctx, connection, library } = tools;
  const moves = useQuery({
    queryKey: ['moves', spaceId, 'rows', ...away],
    enabled: away.length > 0 && connection.get().online && !ctx.unconfirmed,
    queryFn: async () => {
      const found = new Map<string, { spaceId: string; pageId: string }>();
      for (const nodeId of away) {
        const place = await library.movedTo(ctx, { spaceId, nodeId }).catch(() => null);
        if (place?.kind === 'page')
          found.set(nodeId, { spaceId: place.spaceId, pageId: place.nodeId });
      }
      return found;
    },
  });
  const moved = moves.data;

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
    // The pages linking here, as this person may see them now, each with the folders it is in.
    const linking: LinkingPage[] = ready
      ? ready.index
          .linksTo(spaceId, pageId as Parameters<typeof ready.index.linksTo>[1])
          .filter(allowed)
          .map((entry) => ({
            pageId: entry.pageId,
            // Names someone else chose, shown so none can reorder what's around it.
            title: shown(entry.title),
            folders: entry.path
              .slice(entry.path.length - entry.folderIds.length)
              .map((name) => (name === null ? null : shown(name))),
            draft: entry.draft,
            restored: entry.restored === true,
            unpublished: entry.unpublished,
          }))
      : [];
    const html: Record<string, string> = {};
    for (const part of document.parts) {
      let state: PartState;
      if (part.kind === 'diagram') {
        state = { kind: 'diagram', state: drawn.get(part.source) ?? { kind: 'drawing' } };
      } else if (part.kind === 'query') {
        state = { kind: 'query', shown: queries.get(part.id) ?? { kind: 'building' }, moved };
      } else if (part.kind === 'linkedFrom') {
        state = { kind: 'linkedFrom', pages: linking };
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
    drawn,
    withdrawals,
    keptRuns,
    queries,
    moved,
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
  /**
   * The page's script is there, for what goes to it once loaded; what Find
   * on page found; and anything else it says, as of comments' passages
   * (`selection`, `passages`, `passage`).
   */
  heard: {
    /**
     * The read the page was drawn from (`<meta name="wikistow-read">`), which
     * its own script says with each message: only its own are heard. Nothing
     * else knows it, not a plugin's frame in the page, whose messages the
     * WebView hands on as the page's (#1270).
     */
    read?: string | null;
    ready?: () => void;
    found?: (found: { count: number; current: number | null }) => void;
    said?: (message: { type: string } & Record<string, unknown>) => void;
    /** A task's box tapped (`wikistowTasks`). */
    tick?: (tap: { read: string; offset: number; checked: boolean }) => void;
  } = {},
): { onMessage: (event: WebViewMessageEvent) => void } {
  const told = useRef(heard);
  told.current = heard;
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
      const said = message as {
        type?: unknown;
        count?: unknown;
        current?: unknown;
        read?: unknown;
        offset?: unknown;
        checked?: unknown;
      } | null;
      if (told.current.read !== undefined && said?.read !== told.current.read) return;
      if (
        said?.type === 'tick' &&
        typeof said.read === 'string' &&
        typeof said.offset === 'number' &&
        typeof said.checked === 'boolean'
      ) {
        told.current.tick?.({ read: said.read, offset: said.offset, checked: said.checked });
        return;
      }
      if (said?.type === 'found' && typeof said.count === 'number') {
        const current = typeof said.current === 'number' ? said.current : null;
        told.current.found?.({ count: said.count, current });
        return;
      }
      if (said?.type !== 'ready') {
        if (typeof said?.type === 'string')
          told.current.said?.(said as { type: string } & Record<string, unknown>);
        return;
      }
      sent.current = {};
      send();
      told.current.ready?.();
    },
    [send],
  );
  return { onMessage };
}
