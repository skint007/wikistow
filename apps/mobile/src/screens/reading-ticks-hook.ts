// Ticking a task while reading a page (#1251): the page's one queue of
// changes this session (`PageTicks`), saved once changes pause, as the
// person leaves the page or the app, and before a lock or sign-out, which
// every visit to the page shows; the boxes as the
// page shows them now, which the reader's script puts in the page
// (`wikistowTasks`); and what the queue says. As the web's
// `useReadingQueue`, with the phone's steps (`reading-ticks.ts`).
import { useFocusEffect } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import type { ReadingChange, ReadingRights } from '@wikistow/client/reading-changes';
import type { PageId, SpaceId } from '@wikistow/contracts';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
  type ComponentRef,
  type RefObject,
} from 'react';
import { Alert, AppState } from 'react-native';
import type { WebView } from 'react-native-webview';
import {
  forgetPageTicks,
  leaveAll,
  madeNow,
  PageTicks,
  pageTicks,
  type Visit,
} from '../page-ticks';
import { publishMessage } from '../publishing';
import {
  boxesOf,
  flushOf,
  forgetReading,
  readingNotices,
  readingWords,
  rightsHint,
  shownByTicks,
  tapped,
  tickAvailable,
  type ReadingLibrary,
  type Tapped,
} from '../reading-ticks';
import type { PageState, PagesTools } from './PagesTab';

/** What a page's flush runs with, as its visits last gave it: the batch's, as it starts. */
type TickNow = {
  tools: PagesTools;
  queries: ReturnType<typeof useQueryClient>;
  spaceId: SpaceId;
  title: string;
  heads: TickedPage['info']['heads'] | undefined;
};

/** The page shown, as ticks need it: its version, who is looking, its text and the read it was drawn from. */
export type TickedPage = PageState & {
  /** The publication shown. */
  revision: string;
  /** Its text, and the read the page was drawn from (`ReadPage.mark`). */
  markdown: string;
  mark: string;
  /** What was ticked offline, waiting as its draft, shown here (`ticksWaiting`). */
  ticked: { version: number } | null;
  /** Anything of the page's waits in the phone's queue: a move, a rename, a change. */
  waitingAny: boolean;
};

/**
 * The page's ticks: `tap` for a box tapped, `ready` for a page drawn
 * afresh (its boxes are sent again), and what the queue says. `shown`,
 * null while no page is, is the page as it opened; `waiting`, whether a
 * Publish of this phone's waits for it.
 */
export function useReadingTicks({
  tools,
  spaceId,
  pageId,
  title,
  shown,
  waiting,
  publicLink,
  view,
}: {
  tools: PagesTools;
  spaceId: SpaceId;
  pageId: PageId;
  title: string;
  shown: TickedPage | null;
  waiting: boolean;
  /** Whether the page has a public link, null until known. */
  publicLink: boolean | null;
  view: RefObject<ComponentRef<typeof WebView> | null>;
}): {
  tap: (tap: Tapped) => void;
  ready: () => void;
  notices: string[];
  stop: (cancel: () => Promise<unknown>) => Promise<unknown>;
  /** Whether the draft shown waits for what was ticked to be saved first. */
  savingFirst: boolean;
} {
  const { ctx, library, words } = tools;
  const { reading } = library;
  const queries = useQueryClient();
  // What the page's next flush runs with, as this visit gives it now. The
  // heads as the server last gave them, not as a change waiting here shows
  // them; as the page last showed them, while its next view loads.
  const given: TickNow = { tools, queries, spaceId, title, heads: shown?.info.heads };
  // The page's one queue this session, which every visit to it shows.
  const ticks = pageTicks<TickNow>(
    ctx,
    pageId,
    () =>
      new PageTicks(pageId, reading, given, (now, changes, on) =>
        flushOf({
          ctx: now.tools.ctx,
          page: { spaceId: now.spaceId, pageId },
          title: () => now.title,
          library: now.tools.library,
          reading: now.tools.library.reading,
          online: () => now.tools.connection.get().online && !now.tools.ctx.unconfirmed,
          heads: () => now.heads,
          words: now.tools.words,
          // The page and its space loaded again, the new version shown, before the flush settles.
          refreshed: () =>
            Promise.all([
              reloadPage(now.queries, now.spaceId, pageId),
              now.queries.invalidateQueries({ queryKey: ['tree', now.spaceId] }),
            ]),
        })(changes, on),
      ),
  );
  ticks.now = { ...given, heads: given.heads ?? ticks.now.heads };
  const { queue } = ticks;
  // This visit, as the page's ticks know it: which is focused, what each
  // shows. Leaving it, for another screen or page, saves what waits at once.
  const visit = useRef<Visit>({}).current;
  useFocusEffect(
    useCallback(() => {
      ticks.focus(visit);
      return () => void ticks.blur(visit);
    }, [ticks, visit]),
  );
  useEffect(() => () => void ticks.end(visit), [ticks, visit]);
  const audience = shown?.audience ?? null;
  useEffect(() => ticks.view(visit, audience), [ticks, visit, audience]);

  const state = useSyncExternalStore(queue.subscribe, queue.get);
  // A Cancel of the Publish ticks queued holds them until the page has loaded again.
  const held = useSyncExternalStore(ticks.subscribe, ticks.held);
  // Only on the publication, as the web makes them (`readingRights`).
  const latest = shown?.audience === 'published';
  const made = useMemo(
    () => (latest ? state.changes.map(({ change }) => change) : []),
    [latest, state.changes],
  );
  const markdown = shown?.markdown ?? null;
  const shownText = useMemo(
    () =>
      markdown === null ? null : reading.applyChanges(markdown, made, readingWords(words)).markdown,
    [markdown, made, reading, words],
  );
  // What this phone's own ticks showed: a version of the page that is it
  // keeps the page as drawn (`readAgain`).
  useEffect(() => {
    if (made.length > 0 && shownText !== null) shownByTicks(pageId, shownText);
  }, [made, shownText, pageId]);
  const online = tools.connection.get().online && !ctx.unconfirmed;
  const rights: ReadingRights = useMemo(
    () =>
      held
        ? { allowed: false, hint: null }
        : shown
          ? reading.readingRights({
              viewer: shown.viewer,
              // As the server gave them: a change waiting here shows as the
              // draft's own, though one of ticks alone takes more (`ticked`).
              heads: shown.info.heads,
              view: shown.audience,
              revision: shown.revision,
              publicLink,
              offline: !online,
              // Only what was ticked waits, which more ticks go into (`ticksOnly`).
              // Anything of the page's waiting here holds a tick, but what was
              // ticked alone, which more go into (`ticksOnly`).
              available: tickAvailable(
                shown.ticked === null && (shown.waitingAny || shown.waiting || waiting),
                words,
              ),
              hint: rightsHint(words),
            })
          : { allowed: false, hint: null },
    [held, shown, reading, publicLink, online, waiting, words],
  );

  // The boxes as the page shows them now, put in the page by its script.
  const boxes = useMemo(
    () => (markdown !== null && shownText !== null ? boxesOf(markdown, shownText, reading) : {}),
    [markdown, shownText, reading],
  );
  const send = useCallback(() => {
    view.current?.injectJavaScript(
      `window.wikistowTasks && window.wikistowTasks(${JSON.stringify({
        allowed: rights.allowed,
        hint: rights.allowed ? null : rights.hint,
        boxes,
      })}); true;`,
    );
  }, [view, rights, boxes]);
  const sent = useRef(send);
  sent.current = send;
  useEffect(send, [send]);
  const ready = useCallback(() => sent.current(), []);

  const tap = (given: Tapped) => {
    if (!shown || markdown === null || shownText === null) return;
    // Held by a Cancel since the page last drew: left as it shows.
    if (ticks.held()) {
      send();
      return;
    }
    const result = tapped(
      given,
      { mark: shown.mark, read: markdown, shown: shownText },
      rights,
      reading,
    );
    if (result.kind === 'change') {
      queue.add(
        result.change as ReadingChange,
        madeNow({ version: shown.ticked?.version ?? null, publishedOn: shown.revision }),
      );
      return;
    }
    // Left as the page shows it, and why, where there's a reason to give.
    send();
    if (result.kind === 'refused' && result.hint) Alert.alert(result.hint);
  };

  const notices = readingNotices(state, !online, words, (error) => publishMessage(words, error));
  /** Cancel `cancel`, the page's Publish its ticks queued (`PageTicks.stop`). */
  const stop = useCallback(
    (cancel: () => Promise<unknown>) =>
      ticks.stop(cancel, () => loadedAgain(queries, spaceId, pageId)),
    [ticks, queries, spaceId, pageId],
  );
  // Turning to the draft saves what waits first: the draft, and what can
  // be done to it, wait until that's done, as the web's page waits.
  const [, flushed] = useReducer((n: number) => n + 1, 0);
  const earlier = reading.pageFlushing(pageId);
  useEffect(() => {
    let live = true;
    void earlier?.then(() => live && flushed());
    return () => {
      live = false;
    };
  }, [earlier]);
  const savingFirst =
    shown !== null &&
    shown.audience !== 'published' &&
    (earlier !== undefined || state.saving || (state.changes.length > 0 && state.error === null));
  return { tap, ready, notices, stop, savingFirst };
}

/**
 * The session's ticks: what waits on every page saved as the app leaves
 * the foreground; the queues and the texts kept for them gone as the
 * session ends, once its flushes have settled, and as the next starts.
 */
export function useTicksSession(session: object, reading: ReadingLibrary): void {
  useEffect(() => {
    forgetReading(reading);
    const app = AppState.addEventListener('change', (state) => {
      if (state !== 'active') leaveAll();
    });
    return () => {
      app.remove();
      void (reading.flushesUnderway() ?? Promise.resolve()).finally(() => {
        forgetPageTicks(session);
        forgetReading(reading);
      });
    };
  }, [session, reading]);
}

/**
 * The page loaded again, every view of it: a load still running from
 * before is given up first, as one with no data yet would be reused, and
 * may hold the page from before a flush (as `EditScreen` does).
 */
function reloadPage(
  queries: ReturnType<typeof useQueryClient>,
  spaceId: SpaceId,
  pageId: PageId,
): Promise<unknown> {
  const queryKey = ['page', spaceId, pageId];
  return queries.cancelQueries({ queryKey }).then(() => queries.refetchQueries({ queryKey }));
}

/**
 * Once the page has loaded again, successfully, after a Cancel: a load
 * still running from before is given up, and the next that succeeds is
 * one asked since. A failed load keeps waiting, for the next that
 * succeeds, as the page is opened or pulled again.
 */
function loadedAgain(
  queries: ReturnType<typeof useQueryClient>,
  spaceId: SpaceId,
  pageId: PageId,
): Promise<void> {
  const queryKey = ['page', spaceId, pageId];
  return queries.cancelQueries({ queryKey }).then(
    () =>
      new Promise<void>((resolve) => {
        const ends = queries.getQueryCache().subscribe((event) => {
          const [kind, space, page] = event.query.queryKey as unknown[];
          if (
            event.type === 'updated' &&
            event.action.type === 'success' &&
            kind === 'page' &&
            space === spaceId &&
            page === pageId
          ) {
            ends();
            resolve();
          }
        });
        void queries.refetchQueries({ queryKey });
      }),
  );
}
