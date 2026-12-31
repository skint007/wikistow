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
import { endTicks, leaveAll, PageTicks, pageTicks, type Visit } from '../page-ticks';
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
  ticksWaiting,
  undoneAlready,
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
  ticked: { version: number | null; own: string | null } | null;
  /** Anything of the page's waits in the phone's queue: a move, a rename, a change. */
  waitingAny: boolean;
  /** When the load it was shown from was asked for (`tick`), which an Undo is marked on. */
  asked: number;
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
  /** Whether the draft shown waits for what was ticked to be saved first. */
  savingFirst: boolean;
  /** Whether ticks made here aren't saved yet, or are being saved: what the page holds is ahead of the server. */
  unsaved: boolean;
  /**
   * Undo what was ticked offline, the draft and its Publish at once, as the
   * web's Undo (`PageTicks.undo`); the page loads again after it.
   */
  undo: () => void;
  /**
   * Whether an Undo is under way, or the page still shows the draft it took
   * back: the page takes no tick, and offers no Undo, until it loads again.
   */
  undoing: boolean;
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
      new PageTicks(ctx, pageId, reading, given, (now, changes, on) =>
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
  // From an Undo pressed until the page shows a load asked for after it
  // settled, the page takes no tick (#1385).
  const undoState = useSyncExternalStore(ticks.subscribeUndo, ticks.undoState);
  const undoing = undoState.undoing || (shown !== null && shown.asked <= undoState.undoneAt);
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
      shown && !undoing
        ? reading.readingRights({
            viewer: shown.viewer,
            // As the server gave them: a change waiting here shows as the
            // draft's own, though one of ticks alone takes more (`ticked`).
            // So does the draft of a publish of theirs without an answer (#1913).
            heads:
              shown.ticked?.own && shown.ticked.own === shown.info.heads.draftHead
                ? { ...shown.info.heads, draftChanges: false }
                : shown.info.heads,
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
    [shown, undoing, reading, publicLink, online, waiting, words],
  );

  // The boxes as the page shows them now, put in the page by its script.
  const boxes = useMemo(
    () => (markdown !== null && shownText !== null ? boxesOf(markdown, shownText, reading) : {}),
    [markdown, shownText, reading],
  );
  // With the load they are from, which a tap names: the same read may be
  // kept across loads (`readAgain`), an Undo's among them (#1385).
  const shownAt = shown?.asked ?? 0;
  const send = useCallback(() => {
    view.current?.injectJavaScript(
      `window.wikistowTasks && window.wikistowTasks(${JSON.stringify({
        allowed: rights.allowed,
        hint: rights.allowed ? null : rights.hint,
        boxes,
        at: shownAt,
      })}); true;`,
    );
  }, [view, rights, boxes, shownAt]);
  const sent = useRef(send);
  sent.current = send;
  useEffect(send, [send]);
  const ready = useCallback(() => sent.current(), []);

  const tap = (given: Tapped) => {
    if (!shown || markdown === null || shownText === null) return;
    // Nothing during an Undo, nor on the draft it took back, as the page
    // shows it or as the boxes tapped were sent: left as shown.
    const from = Math.min(given.at ?? 0, shown.asked);
    if (!ticks.takes(from)) {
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
      const taken = ticks.add(
        result.change as ReadingChange,
        // On the draft and publication the page shows, the text it was made
        // in being theirs, both from the same load.
        { version: shown.ticked?.version ?? null, publishedOn: shown.revision },
        from,
      );
      if (!taken) send();
      return;
    }
    // Left as the page shows it, and why, where there's a reason to give.
    send();
    if (result.kind === 'refused' && result.hint) Alert.alert(result.hint);
  };

  const notices = readingNotices(state, !online, words, (error) => publishMessage(words, error));
  // Turning to the draft saves what waits first: the draft, and what can
  // be done to it, wait until that's done, as the web's page waits.
  const [, flushed] = useReducer((n: number) => n + 1, 0);
  const earlier = reading.pageFlushing(ctx, pageId);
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
  const unsaved = earlier !== undefined || state.saving || state.changes.length > 0;
  // The draft Undo is pressed on, as the page shows it.
  const shownDraft = shown?.ticked?.version ?? null;
  const undo = useCallback(() => {
    const page = { spaceId, pageId };
    const pressedOn = shownDraft;
    void ticks
      .undo(async () => {
        // The draft as the queue holds it now, in turn after the page's
        // flushes under way: ticks made before Undo was pressed included.
        const ticked = await ticksWaiting(ctx, page, library, reading);
        const kept = ctx.keptContent?.queue;
        if (!kept) throw new Error('Nothing ticked waits to be undone');
        if (ticked?.version == null) {
          // A flush under way took it back already, its ticks unticked
          // again: done, and what was ticked since goes too. Read strictly.
          if (undoneAlready(reading, pageId, pressedOn, await kept.waitingNow(pageId))) return;
          throw new Error('Nothing ticked waits to be undone');
        }
        // Both at once, refused where either is being sent or changed since.
        await kept.undoTicked(page, ticked.version);
      })
      .catch(() => Alert.alert(words.pagePublish.generic))
      // Shown again from the queue as the Undo left it, or as it was.
      .finally(() => void reloadPage(queries, spaceId, pageId).catch(() => {}));
  }, [ticks, ctx, library, reading, words, queries, spaceId, pageId, shownDraft]);
  return { tap, ready, notices, savingFirst, unsaved, undo, undoing };
}

/**
 * The session's ticks: what waits on every page saved as the app leaves
 * the foreground; the queues and the texts kept for them gone as the
 * session ends (`endTicks`), and as the next starts.
 */
export function useTicksSession(session: object, reading: ReadingLibrary): void {
  useEffect(() => {
    forgetReading(reading);
    const app = AppState.addEventListener('change', (state) => {
      if (state !== 'active') leaveAll();
    });
    return () => {
      app.remove();
      void endTicks(session, reading);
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
