// Ticking a task while reading a page (#1251): the page's queue of
// changes (`ReadingQueue`), saved once changes pause, as the person leaves
// the page or the app, and before a lock or sign-out; the boxes as the
// page shows them now, which the reader's script puts in the page
// (`wikistowTasks`); and what the queue says. As the web's
// `useReadingQueue`, with the phone's steps (`reading-ticks.ts`).
import type { NavigationProp, ParamListBase } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import type { ReadingChange, ReadingRights } from '@wikistow/client/reading-changes';
import type { PageId, SpaceId } from '@wikistow/contracts';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ComponentRef,
  type RefObject,
} from 'react';
import { Alert, AppState } from 'react-native';
import type { WebView } from 'react-native-webview';
import { publishMessage } from '../publishing';
import {
  boxesOf,
  flushOf,
  readingNotices,
  readingWords,
  rightsHint,
  tapped,
  tickAvailable,
  type Tapped,
} from '../reading-ticks';
import { settleBeforeLeaving } from '../unsaved';
import { madeNow, queueShown, shownByTicks, ticksCancelled } from '../reading-ticks';
import type { PageState, PagesTools } from './PagesTab';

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
  navigation,
  spaceId,
  pageId,
  title,
  shown,
  waiting,
  publicLink,
  view,
}: {
  tools: PagesTools;
  navigation: NavigationProp<ParamListBase>;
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
} {
  const { ctx, library, words } = tools;
  const { reading } = library;
  const queries = useQueryClient();
  const now = useRef({ tools, shown, title, heads: shown?.info.heads, page: pageId as string });
  const lastHeads =
    shown?.info.heads ?? (now.current.page === pageId ? now.current.heads : undefined);
  now.current = { tools, shown, title, heads: lastHeads, page: pageId };
  const { queue, shownHere } = useMemo(() => {
    const page = { spaceId, pageId };
    let left = false;
    const flush = flushOf({
      ctx,
      page,
      title: () => now.current.title,
      library,
      reading,
      online: () => now.current.tools.connection.get().online && !ctx.unconfirmed,
      // As the server last gave them, not as a change waiting here shows them.
      // As the page last showed them, while its next view loads.
      heads: () => now.current.shown?.info.heads ?? now.current.heads,
      words,
      // The page and its space loaded again, the new version shown, before the flush settles.
      refreshed: () =>
        Promise.all([
          queries.refetchQueries({ queryKey: ['page', spaceId, pageId] }),
          queries.invalidateQueries({ queryKey: ['tree', spaceId] }),
        ]),
    });
    const queue = new reading.ReadingQueue((changes, on) =>
      reading
        .inTurn(pageId, () => flush(changes, on))
        .then(
          (last) => {
            if (left) reading.leftOutcome(pageId, { last, error: null });
            return last;
          },
          (error: unknown) => {
            if (left) reading.leftOutcome(pageId, { last: null, error });
            throw error;
          },
        ),
    );
    return {
      queue,
      shownHere: (here: boolean) => {
        left = !here;
      },
    };
  }, [ctx, library, reading, words, queries, spaceId, pageId]);
  // How a flush made after the page was left went, said when it shows again.
  useEffect(() => {
    shownHere(true);
    const ends = reading.showing(pageId, queue);
    return () => {
      ends();
      shownHere(false);
    };
  }, [reading, pageId, queue, shownHere]);
  // Saved at once as the person leaves the page, or the app; and before a
  // lock or sign-out, which wait for it.
  useEffect(() => {
    const leave = () => reading.holding(queue.flush());
    const blur = navigation.addListener('blur', () => void leave());
    const app = AppState.addEventListener('change', (state) => {
      if (state !== 'active') void leave();
    });
    // Lock and sign-out wait for it, and ask where it couldn't be saved,
    // until its last flush has settled, the page left meanwhile included.
    const settles = settleBeforeLeaving({
      settle: () => queue.flush(),
      unsaved: () => queue.busy(),
    });
    // The editor saves what waits here first (`readingSettled`).
    const shownHere = queueShown(pageId, queue);
    return () => {
      blur();
      app.remove();
      shownHere();
      void leave().finally(settles);
    };
  }, [reading, queue, navigation, pageId]);

  const state = useSyncExternalStore(queue.subscribe, queue.get);
  // Only on the publication, as the web makes them (`readingRights`);
  // turning to the draft saves what waits at once, as the web's does.
  const latest = shown?.audience === 'published';
  const onPage = shown !== null;
  useEffect(() => {
    if (!onPage || latest) return;
    // Then what failed to save doesn't wait to go in under the draft the
    // person now edits, which it would overwrite: the page said why, as
    // the web's (`failedBeforeDraft`).
    void reading.holding(queue.flush()).then(() => {
      const { saving, error, changes } = queue.get();
      if (!saving && error !== null && changes.length > 0) queue.discard();
    });
  }, [onPage, latest, reading, queue]);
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
      shown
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
    [shown, reading, publicLink, online, waiting, words],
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
  /**
   * Cancel `cancel`, the page's Publish its ticks queued: what was ticked
   * before it never saved after it, by any queue of the page, a visit's
   * left behind included (`ticksCancelled`), and what waits here dropped;
   * the Publish cancelled in turn with the page's flushes, after one under
   * way, which may queue it again just before (#695).
   */
  const stop = useCallback(
    (cancel: () => Promise<unknown>) => {
      ticksCancelled(pageId);
      queue.discard();
      return reading.inTurn(pageId, cancel);
    },
    [queue, reading, pageId],
  );
  return { tap, ready, notices, stop };
}
