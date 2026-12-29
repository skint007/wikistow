import {
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
  useNavigationContainerRef,
  type NavigatorScreenParams,
  type Theme,
} from '@react-navigation/native';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Alert, AppState } from 'react-native';
import { changeResolved } from '../access';
import { stoppedCount } from '../offline-changes';
import { lostQuery, waitingQuery } from '../waiting-reads';
import { filled } from '../words';
import { firstRoutes } from '../current-place';
import { useSendSyncedSettings } from '../synced-settings';
import { recheckOnNarrowing } from '../trust-checked';
import { AccessChanged } from './access-changed';
import { followRefusals } from '../own-refusals';
import { followTrees } from '../space-refusals';
import { followUnreadTrees } from '../space-tree';
import { keeper as makeKeeper, type Keeper } from '../keeper';
import { RecordReads } from '../record-reads';
import { ApiError } from '@wikistow/client/api';
import { StatusBar } from 'expo-status-bar';
import { ColorsContext, fonts, useColors, type Colors } from '../theme';
import { createTabs, TAB_ORDER, tabListeners, tabOptions, tabsOptions } from './tab-bar';
import type { TabName } from './tab-names';
import { PluginThemesContext, usePluginThemeColors } from './plugin-themes';
// Not the client library's root, which loads only once libsodium is ready (`src/sodium.ts`).
import { sendLaterDeadline } from '@wikistow/client/send-later';
import type { PageId, SpaceId } from '@wikistow/contracts';
import {
  checkOpenPage,
  PagesTab,
  reloaded,
  versionRefusal,
  treeChanged,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { useResumePicks } from './resumed-picks';
import { HoldsPlaces } from './place-lists';
import { lastPlace } from './space-place';
import { pageTabBar } from './page-tab-bar';
import { stackTitle } from './stack-header';
import { SearchTab } from './SearchTab';
import { NewTab, openMade } from './NewTab';
import { openNote } from './TodaysNote';
import { PhoneIndex } from './page-index';
import { Diagrams } from '../diagrams';
import { DiagramFrameView } from './DiagramFrameView';
import { PhonePlugins, type PluginTools } from '../plugins';
import { pluginPagesTools } from './plugin-pages';
import { pluginFrameText } from './page-plugins';
import { useConfirm } from './WaitingChanges';

/** How long a plugin's trash question waits before it takes a tap, as the web's (`SETTLE_MS`). */
const TRASH_SETTLE_MS = 600;
import { KeepForOffline } from './KeepForOffline';
import { ShareSheet } from './ShareSheet';
import { onShared } from '../../modules/wikistow-share';
import { heldShare, letGo, nextShare, type HeldShare } from '../shares-in';
import { editorOpen } from '../unsaved';
import { keepChoice, meaningChoice, pluginsOffHere, seenRestores } from '../device';
import { PhoneMeaning } from '../meaning';
import { MeaningHost } from '../meaning-host';
import { MeaningPageView } from './MeaningPageView';
import { SearchByMeaningCard } from './SearchByMeaningCard';
import { RestoreNotice } from './RestoreNotice';
import { forgetOpenedFiles } from './FileSheet';
import { AgentToolsProvider } from './agent-parts';
import { AssistantHost } from './AssistantMerge';
import { YouTab, type YouHome, type YouTools } from './YouTab';
import { useTicksSession } from './reading-ticks-hook';

/** What following the server needs besides the tab's tools. */
export type Following = {
  /** `fetch` for the session's server, as its requests are sent. */
  fetch: typeof fetch;
  /** False while a session opened offline waits for the server. */
  confirmed: boolean;
  /**
   * Ask the server who the session is (`whoAmI`): WikiStow's word that the
   * session ended signs the phone out; a proxy's 401 leaves it be.
   */
  recheck: () => void;
};

const onAppState = (listener: () => void) => {
  const listening = AppState.addEventListener('change', listener);
  return () => listening.remove();
};

/**
 * While the app is in front, online, and the session confirmed: keep every
 * page current (`keeper`), and hear which spaces' trees change, as the web
 * does (`useTreeChanges`), loading those again and keeping them. A stream
 * that dropped loads everything again once it is back. Going offline, or
 * coming back, loads what's shown again: from what's kept, or the server.
 */
function useFollowing(
  queries: QueryClient,
  tools: PagesTools,
  { fetch, confirmed, recheck }: Following,
  keeper: Keeper,
) {
  const { ctx, library, server, connection } = tools;
  // The tools as now, without hearing the stream afresh each time they're made.
  const current = useRef(tools);
  current.current = tools;
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  const active = useSyncExternalStore(onAppState, () => AppState.currentState === 'active');
  // What's shown reads the server only once the session is confirmed too.
  const live = online && confirmed;
  // A load still running from before (a kept read, say) is given up first:
  // invalidating alone would take its answer as fresh.
  const loadAgain = useCallback(async () => {
    await queries.cancelQueries();
    await queries.invalidateQueries();
  }, [queries]);
  const before = useRef(live);
  useEffect(() => {
    if (before.current === live) return;
    before.current = live;
    void loadAgain();
  }, [live, loadAgain]);
  // Back in front, online: changes while away went unheard, so what's
  // shown loads again, as the web's queries do when a tab is back in view.
  const wasActive = useRef(active);
  useEffect(() => {
    const back = active && !wasActive.current;
    wasActive.current = active;
    if (back && live) void loadAgain();
  }, [active, live, loadAgain]);
  // Something failed by itself while the server answers: what's shown and
  // kept loads again after a pause, as on coming back online.
  useEffect(() => {
    if (!live || !active) return;
    return connection.onAskAgain(() => {
      void loadAgain();
      keeper.changed(ctx);
    });
  }, [live, active, connection, loadAgain, keeper, ctx]);
  useEffect(() => {
    if (!live || !active) return;
    keeper.changed(ctx);
    const stop = new AbortController();
    // Each loads again; one loading now does once that load is done, so a
    // change isn't lost to an older load, and changes that come faster than
    // a load ends still let one reach the screen (as the web's `reloadTree`).
    const cache = queries.getQueryCache();
    const after = new Set<string>();
    const settled = cache.subscribe((event) => {
      if (event.type !== 'updated') return;
      const { query } = event;
      if (query.state.fetchStatus !== 'idle' || !after.delete(query.queryHash)) return;
      void queries.invalidateQueries({ queryKey: query.queryKey, exact: true });
    });
    const again = (queryKey: string[]) => {
      for (const query of cache.findAll({ queryKey })) {
        if (query.state.fetchStatus === 'fetching') after.add(query.queryHash);
        else void queries.invalidateQueries({ queryKey: query.queryKey, exact: true });
      }
    };
    // Pages still loading, their images say: asked about at once.
    const checkLoading = (queryKey: string[]) => {
      for (const query of cache.findAll({ queryKey })) {
        const [, spaceId, pageId] = query.queryKey as [string, SpaceId, PageId];
        if (query.state.fetchStatus === 'fetching') checkOpenPage(current.current, spaceId, pageId);
      }
    };
    const lists = () => {
      again(['spaces']);
      again(['shared']);
    };
    // The stream refused for want of a session, as when another device
    // signed this one out: the account check says whether it is so.
    const checked: typeof fetch = async (url, init) => {
      const answer = await fetch(url, init);
      if (answer.status === 401) recheck();
      return answer;
    };
    // Which pages' comments changed, from a stream of its own beside the
    // tree's, as the web hears them (`useCommentChanges`): those pages'
    // threads load again, and New comments.
    void library.comments.watchCommentChanges({
      baseUrl: server,
      fetch: checked,
      signal: stop.signal,
      onChange: (pageIds) => {
        again(['new-comments']);
        for (const pageId of pageIds) again(['comments', pageId]);
      },
      onMissed: () => {
        again(['new-comments']);
        again(['comments']);
      },
    });
    void library.watchTreeChanges({
      baseUrl: server,
      fetch: checked,
      signal: stop.signal,
      onChange: (spaceIds) => {
        // Comments go by the page's access and the tree's pages: what a
        // reader may read, and New comments' titles and pages.
        again(['comments']);
        again(['new-comments']);
        for (const spaceId of spaceIds) {
          again(['tree', spaceId]);
          // Its open pages too: a save, or access taken away.
          // Those already loading asked at once, before the others load again.
          checkLoading(['page', spaceId]);
          again(['page', spaceId]);
          // Its public links, turned on or off elsewhere, as the web's do.
          again(['public-links', spaceId]);
        }
        // Where moved pages are now, wherever they went.
        again(['moves']);
        // What went into a space's trash, or came out of it.
        again(['trash']);
        lists();
        keeper.changed(ctx, spaceIds);
      },
      onMissed: () => {
        // Access may have changed unheard: comments and New comments too.
        again(['comments']);
        again(['new-comments']);
        again(['tree']);
        checkLoading(['page']);
        again(['page']);
        again(['public-links']);
        again(['moves']);
        again(['trash']);
        lists();
        keeper.changed(ctx);
      },
    });
    // A new version of the person's contacts record, written on another
    // device, as a plugin turned off or its page access narrowed there
    // (#1442): read and checked, and the plugins go by it (`observe`); the
    // session doesn't take it. Read too as the stream opens, for what came before.
    // One read at a time, tried again while the server can't answer it; one
    // that fails its checks isn't taken (`record-reads.ts`).
    const reads = new RecordReads(
      async () => {
        const book = await library.readNewerContacts(ctx);
        if (!book) return;
        current.current.plugins?.observe(book);
        library.accountSettings(ctx).observe(book);
      },
      {
        failed: (error) => error instanceof library.CryptoError,
        signedOut: (error) => error instanceof ApiError && error.code === 'unauthenticated',
      },
      { signedOut: recheck },
      stop.signal,
    );
    void library.watchContactsChanges({
      baseUrl: server,
      fetch: checked,
      signal: stop.signal,
      onChange: () => reads.heard(),
    });
    return () => {
      stop.abort();
      settled();
    };
  }, [live, active, ctx, library, server, fetch, recheck, queries, keeper]);
}

// As the web's sending (`useOfflineChanges`): a change waits this long after
// it was saved, so a run of saves goes as one; another sender waits longer.
const SEND_AFTER_MS = 1_000;
const BUSY_MS = 30_000;

/**
 * Changes this phone kept while offline, or whose answer was lost (its
 * queue, ADR 0009 decision 7), sent as the web sends them: once online
 * and the session confirmed, after each change saved, and once the server
 * answers again; one sender at a time. The trees and pages they change
 * load again as they land.
 */
function useSending(queries: QueryClient, tools: PagesTools, confirmed: boolean) {
  const { ctx, connection } = tools;
  const online = useSyncExternalStore(connection.subscribe, () => connection.get().online);
  const queue = ctx.keptContent?.queue ?? null;
  useEffect(() => {
    if (!queue) return;
    return queue.subscribe((event) => {
      // What waits here, as the tree's sheets read it (#1241).
      void reloaded(queries, ['queue']);
      // Saved into a change waiting: the page, which shows it, loads again,
      // and the tree too for a page made here, which is listed by it.
      if (event.kind === 'saved') {
        void queries.invalidateQueries({ queryKey: ['page', event.entry.spaceId] });
        if (event.entry.kind === 'page' && event.entry.newPage) {
          void treeChanged(queries, event.entry.spaceId);
        }
        return;
      }
      // A delete or rename that landed: the trash has it, and what's kept
      // follows, as the web's `followQueue` does.
      if (event.kind === 'sent') {
        void reloaded(queries, ['trash']);
        tools.keepSpace(event.spaceId);
      }
      // A change made here landed: its page was opened here, so it is kept
      // from now on with Pages I open, as the web's `followQueue` marks it,
      // a page made offline too, after a lock before it was sent (#1287).
      if (event.kind === 'landed') {
        tools.pageOpened?.({ spaceId: event.spaceId, pageId: event.pageId });
      }
      // Resolved: what was kept for it of a page taken away goes (`changeResolved`).
      if (event.kind === 'discarded') {
        void changeResolved(ctx, event.spaceId, event.pageId).catch(() => {});
      }
      // Even during its first load, which read the queue before this (`treeChanged`).
      void treeChanged(queries, event.spaceId);
      void queries.invalidateQueries({ queryKey: ['page', event.spaceId] });
    });
  }, [ctx, queue, queries]);
  const { library } = tools;
  // A tree that loaded while the queue couldn't be listed gets the changes once it can (#1650).
  useEffect(
    () => (queue ? followUnreadTrees(queries, { ctx, library }) : undefined),
    [ctx, queue, queries, library],
  );
  const sending = online && confirmed;
  useEffect(() => {
    if (!queue || !sending) return;
    let running = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Past the server's limit, nothing is sent before then (#1111), nor
    // later than it asked, whatever the clock does meanwhile (#1163).
    const deadline = sendLaterDeadline();
    // Ended: a send that ends after schedules nothing more.
    let ended = false;
    const send = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          // The queue answers a send before its deadline itself (#1134).
          deadline.clear();
          // `'offline'` waits for the connection, which this effect follows.
          const sent = await queue.send(ctx).catch(() => null);
          if (ended) return;
          if (sent === 'busy') later(BUSY_MS);
          // Past the server's limit: what is left goes once it has passed,
          // whatever was saved meanwhile.
          if (typeof sent === 'object' && sent !== null) {
            deadline.set(sent.later);
            later(sent.later);
            break;
          }
        } while (again);
      } finally {
        running = false;
      }
    };
    const later = (wait = SEND_AFTER_MS) => {
      clearTimeout(timer);
      timer = setTimeout(() => void send(), deadline.wait(wait));
    };
    void send();
    const stop = queue.subscribe((event) => {
      if (event.kind === 'saved' || event.kind === 'changed') later();
    });
    // One the server failed while it answered others: tried again (#1688).
    const stopAgain = connection.onAskAgain(() => later(0));
    return () => {
      ended = true;
      stop();
      stopAgain();
      clearTimeout(timer);
    };
  }, [ctx, queue, sending, connection]);
}

export type TabParams = {
  Pages: NavigatorScreenParams<PagesParams> | undefined;
  Search: undefined;
  New: undefined;
  You: undefined;
};

const Tab = createTabs<TabParams>();

// Each palette's tabs and headers, made once, on React Navigation's light or dark base.
const THEMES = new Map<Colors, Theme>();
function navigationTheme(colors: Colors): Theme {
  let theme = THEMES.get(colors);
  if (!theme) {
    const base = colors.scheme === 'dark' ? DarkTheme : DefaultTheme;
    theme = {
      ...base,
      fonts,
      colors: {
        ...base.colors,
        primary: colors.primary,
        background: colors.background,
        card: colors.card,
        text: colors.foreground,
        border: colors.border,
      },
    };
    THEMES.set(colors, theme);
  }
  return theme;
}

/**
 * The app once the vault is open: tabs at the bottom (#1013, Navigation B),
 * Pages, Search, You and New (#1240), in each system's order (#1518). Everything
 * loaded is held for this open vault only: locking draws the locked screen
 * in its place, and the cache of what was loaded is emptied.
 */
export function SignedInTabs({
  pages: given,
  following,
  you,
  youTools,
  notice,
}: {
  pages: Omit<PagesTools, 'keepSpace' | 'index' | 'diagrams' | 'plugins' | 'meaning'>;
  following: Following;
  /** The account, the vault and their settings, for the You tab. */
  you: YouHome;
  /** What the You tab's own screens need, such as Administration's (`YouTab`). */
  youTools: YouTools;
  /** Shown over the tabs, with their access refresh (`AccessChanged`), as a decline's owed warnings. */
  notice?: ReactNode;
}) {
  const palette = useColors();
  const [queries] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        // A list that fails says so, with Try again; nothing is retried behind the person's back.
        queries: { retry: false, staleTime: 30_000 },
      },
    });
    // Each page query's refusals, from before any screen loads (#1417).
    followRefusals(client.getQueryCache(), versionRefusal);
    return client;
  });
  // What was loaded holds decrypted names: it goes when the tabs do, on
  // Lock or signing out, and a load still running then lands nowhere.
  useEffect(
    () => () => {
      void queries.cancelQueries();
      queries.clear();
    },
    [queries],
  );
  // Every page, as the desktop keeps them, or those opened on this phone,
  // as **Keep for offline** says (ADR 0009, decision 1). A run that ends
  // once the app is offline kept what's shown meanwhile: it loads again
  // from what's kept. Told each pass, as Search checks again (`onKept`).
  const kept = useMemo(() => new Set<() => void>(), []);
  // The choice, as read from the phone (every page until it says otherwise),
  // and the pages opened in this session, which `opened` keeps.
  const [every, setEvery] = useState(true);
  const scope = useRef<'every' | 'opened'>('every');
  // Pages opened that the phone doesn't keep yet, for the next pass to
  // keep (`opened`); one kept already is marked opened at once.
  const pending = useRef<{ spaceId: SpaceId; pageId: PageId }[]>([]);
  // The choice read from the phone, which the keeper's first run waits for.
  const choiceRead = useMemo(
    () =>
      keepChoice.read().then(
        (value) => {
          const all = value !== '0';
          scope.current = all ? 'every' : 'opened';
          setEvery(all);
        },
        () => {},
      ),
    [],
  );
  // How far the keeper is, while it runs, for the card under You.
  const [progress, setProgress] = useState<{ pages: number; total: number } | null>(null);
  const keeper = useMemo(
    () =>
      makeKeeper(
        async (ctx, spaces) => {
          await choiceRead;
          const opened = pending.current;
          await given.library.keep(ctx, spaces, scope.current, opened, setProgress);
          // Kept, and marked opened by it: not passed again. One the server
          // didn't list yet, as a page made offline not sent, is passed again.
          const kept = ctx.keptContent;
          pending.current = pending.current.filter(
            (page) => !opened.includes(page) || !kept?.page(page.spaceId, page.pageId),
          );
        },
        () => {
          if (given.connection.get().online) return;
          void queries.cancelQueries().then(() => queries.invalidateQueries());
        },
        // After each pass, not only the run's end: a run of changes keeps passing.
        () => {
          setProgress(null);
          for (const listener of kept) listener();
        },
      ),
    [given.library, given.connection, queries, kept, choiceRead],
  );
  // The tab keeps a space at once when access to it changed under it.
  // The session's search index, which Search and pages read (`PhoneIndex`),
  // ended with the tabs.
  const indexTools = useRef<PagesTools | null>(null);
  const index = useMemo(
    () =>
      new PhoneIndex(() => {
        if (!indexTools.current) throw new Error('The index is read before its tools');
        return indexTools.current;
      }, queries),
    [queries],
  );
  useEffect(() => () => index.end(), [index]);
  // Search by meaning (#1269): the model's hidden page, and the queue, which go with the tabs.
  const meaningHost = useMemo(
    () =>
      new MeaningHost(() => {
        throw new Error('Search by meaning isn’t running');
      }),
    [],
  );
  const meaning = useMemo(
    () =>
      new PhoneMeaning(
        () => {
          if (!indexTools.current) throw new Error('Search by meaning ran before its tools');
          return indexTools.current;
        },
        queries,
        meaningHost,
      ),
    [queries, meaningHost],
  );
  useEffect(() => () => meaning.end(), [meaning]);
  // On here, as chosen under You (off until chosen), read from the phone.
  const [meaningOn, setMeaningOn] = useState<boolean | null>(null);
  useEffect(() => {
    let gone = false;
    // A read that fails leaves it unknown: off for now, with nothing deleted.
    meaningChoice.read().then(
      (value) => {
        if (!gone) setMeaningOn(value === '1');
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, []);
  // The session's diagram frame, which goes with the tabs, and what it drew.
  const diagrams = useMemo(() => new Diagrams(), []);
  useEffect(() => () => diagrams.end(), [diagrams]);
  // The session's plugins (#1270), listed and read with the session, which go with the tabs.
  // Their page operations read the Pages tab's trees and the index (`pluginPagesTools`).
  // Their trash prompt is asked here, in the tabs, so it goes with them at a lock.
  // A new question's buttons wait a moment, as the web's: a double tap answers one only.
  const [trashPrompt, askTrash, cancelTrash] = useConfirm(given.words, TRASH_SETTLE_MS);
  const trashConfirm = useRef({ ask: askTrash, cancel: cancelTrash });
  trashConfirm.current = { ask: askTrash, cancel: cancelTrash };
  const pluginPages = useMemo(
    () =>
      pluginPagesTools(
        () => {
          if (!indexTools.current)
            throw new Error('The plugins’ pages are read before their tools');
          return indexTools.current;
        },
        queries,
        () => trashConfirm.current,
      ),
    [queries],
  );
  const pluginTools = useRef<PluginTools>({
    ctx: given.ctx,
    server: given.server,
    fetch: following.fetch,
    pages: pluginPages,
    offHere: pluginsOffHere.of(given.ctx),
  });
  pluginTools.current = {
    ctx: given.ctx,
    server: given.server,
    fetch: following.fetch,
    pages: pluginPages,
    offHere: pluginsOffHere.of(given.ctx),
  };
  const plugins = useMemo(() => new PhonePlugins(() => pluginTools.current, pluginFrameText), []);
  useEffect(() => () => plugins.end(), [plugins]);
  // A plugin theme chosen on this phone, over the palette, while its plugin offers it (#1270).
  const { colors, here: pluginThemes } = usePluginThemeColors(plugins, palette);
  // The record the session holds changed: its own write, one merged from
  // another device, the one read at confirmation or heard of from the
  // server (#1442). Plugins it turned off or narrowed stop drawing.
  useEffect(
    () => given.library.watchContacts(given.ctx, () => plugins.recordChanged()),
    [given.library, given.ctx, plugins],
  );
  // While the server can be reached, a listing that failed or left a
  // plugin's files out, as when the connection went during the first, is
  // asked again, for pages and themes alike (#1448).
  const reachable = useSyncExternalStore(
    given.connection.subscribe,
    () => given.connection.get().online,
  );
  useEffect(() => {
    plugins.reachable(reachable && following.confirmed);
  }, [plugins, reachable, following.confirmed]);
  // The files decrypted for the share sheet go as a session starts and
  // ends (#1319), but for the one handed out last, which its app may still
  // be reading as the vault locks behind the share sheet.
  useEffect(() => {
    forgetOpenedFiles();
    return () => forgetOpenedFiles({ keepHandedOut: true });
  }, []);
  // Ticks while reading: one queue per page this session (#1251).
  useTicksSession(given.ctx, given.library.reading);
  const pages = useMemo<PagesTools>(
    () => ({
      ...given,
      index,
      diagrams,
      plugins,
      meaning,
      keepSpace: (spaceId) => keeper.changed(given.ctx, [spaceId]),
      onKept: (listener) => {
        kept.add(listener);
        return () => void kept.delete(listener);
      },
      // As the web's: a page kept already is marked opened, kept so,
      // whatever the choice, across sessions; one not kept is kept by the
      // next pass (`opened`), as is one that couldn't be marked for now.
      pageOpened: (page) => {
        const kept = given.ctx.keptContent;
        const before = kept?.page(page.spaceId, page.pageId);
        if (!kept || before?.opened) return;
        const marking = before ? kept.markOpened(page).catch(() => false) : Promise.resolve(false);
        void marking.then((marked) => {
          if (marked) return;
          const known = pending.current.some(
            (each) => each.spaceId === page.spaceId && each.pageId === page.pageId,
          );
          if (!known) pending.current = [...pending.current, page];
          keeper.changed(given.ctx, [page.spaceId]);
        });
      },
    }),
    [given, keeper, kept, index, diagrams, plugins, meaning],
  );
  indexTools.current = pages;
  // The queue runs while it is on and every page is kept, as the web's needs
  // Every page; where it is off, or every page isn't kept, the vectors kept
  // go, and where it is off, the model's files too.
  useEffect(() => {
    // It follows Keep for offline as the keeper does, every page until the
    // phone says otherwise; its own choice, once read or made. Off, or not
    // on Every page, what it has goes, whatever the other is.
    meaning.set(meaningOn === true && every);
    if (meaningOn === false) meaning.forget({ model: true });
    else if (!every) meaning.forget({ model: false });
  }, [meaning, meaningOn, every]);
  const chooseMeaning = useCallback(async (on: boolean) => {
    await meaningChoice.write(on ? '1' : '0');
    setMeaningOn(on);
  }, []);
  // Chosen under You: kept on the phone, and what's kept follows at once.
  const chooseKeep = useCallback(
    async (all: boolean) => {
      await keepChoice.write(all ? '1' : '0');
      scope.current = all ? 'every' : 'opened';
      setEvery(all);
      keeper.changed(given.ctx);
    },
    [keeper, given.ctx],
  );
  // Whom the phone trusts changed, as after a decline: as the web's `refreshAccess`.
  const accessChanged = useCallback(() => {
    given.ctx.revisions.clear();
    index.reset();
    // A keeper run under way ends with the revisions it read; this runs it again.
    keeper.changed(given.ctx);
    // A page not on screen goes, as the web drops revisions not shown: reopened, it is read again
    // under the changed pins. One on screen loads again, and shows nothing it checked before
    // till then (#1348, `trust-checked.ts`).
    // Not one a screen still reads, as its page's basis (#1298), which no fetch brings back.
    queries.removeQueries({
      queryKey: ['page'],
      type: 'inactive',
      predicate: (query) => query.getObserversCount() === 0,
    });
    void queries.cancelQueries().then(() => queries.invalidateQueries());
  }, [given.ctx, index, keeper, queries]);
  // Whom the phone trusts narrowed, here or merged from another device:
  // the pages on screen are checked again (#1348).
  // Search's index is built afresh first, as after a decline here: what a
  // page's references and tables show of other pages comes from it.
  useEffect(
    () =>
      recheckOnNarrowing(
        () => given.ctx.trust,
        queries,
        () => index.reset(),
      ),
    [given.ctx, queries, index],
  );
  // The spaces the server refused, as their trees settle (#1354).
  useEffect(() => followTrees(queries.getQueryCache(), given.ctx), [queries, given.ctx]);
  useFollowing(queries, pages, following, keeper);
  useSending(queries, pages, following.confirmed);
  useSendSyncedSettings(pages, following.confirmed);
  // What another app shared (#1046): taken once the vault is open, when the
  // app comes back to the front, and when one comes while it runs, one at a
  // time, the next once the sheet is done (`shares-in.ts`), then saved from
  // the sheet (`ShareSheet`). One held from before a lock comes back.
  const [share, setShare] = useState<HeldShare | null>(heldShare);
  const lookForShare = useRef(() => {});
  const shareTools = useRef(pages);
  shareTools.current = pages;
  useEffect(() => {
    let gone = false;
    const look = () =>
      void nextShare(
        () => ({
          pageId: shareTools.current.library.newPageId() as PageId,
          revisionId: shareTools.current.library.editing.newRevisionId(),
          filesRevisionId: shareTools.current.library.editing.newRevisionId(),
        }),
        // Nothing it could read: said, not a sheet with nothing in it.
        () => Alert.alert(shareTools.current.words.share.unreadable),
      )
        .then((found) => {
          if (!gone && found) setShare(found);
        })
        .catch(() => {});
    lookForShare.current = look;
    look();
    const stopShared = onShared(look);
    const listening = AppState.addEventListener('change', (state) => {
      if (state === 'active') look();
    });
    return () => {
      gone = true;
      lookForShare.current = () => {};
      stopShared();
      listening.remove();
    };
  }, []);
  const navigation = useNavigationContainerRef<TabParams>();
  // The app opens in the place used last, with the list of spaces under it (#1630).
  const [opensAt] = useState(() => ({
    routes: [{ name: 'Pages', state: { routes: firstRoutes(lastPlace(given)) } }],
  }));
  // A photo or file picked before the vault locked goes on in the screen that asked (#1378).
  useResumePicks(navigation);
  const { words } = pages;
  const online = useSyncExternalStore(
    pages.connection.subscribe,
    () => pages.connection.get().online,
  );
  // How many changes made here stopped, and wait under You for a choice
  // (#1728), and one for what this phone went on without, until read (#1613).
  const waiting = useQuery(waitingQuery(given.ctx), queries);
  const lost = useQuery(lostQuery(given.ctx), queries);
  const stopped = stoppedCount(waiting.data ?? []) + (lost.data?.length ? 1 : 0);
  const badge =
    stopped > 0
      ? {
          count: stopped,
          spoken: filled(words.pages.youNeedsChoice, {
            tab: words.pages.you,
            count: String(stopped),
          }),
        }
      : null;
  const agentTools = useMemo(() => ({ pages, you: youTools }), [pages, youTools]);
  // Each tab, drawn in the order its system's bar has them (`TAB_ORDER`).
  const screens: Record<TabName, ReactElement> = {
    Pages: (
      <Tab.Screen
        key="Pages"
        name="Pages"
        options={({ route }) => ({
          // Hidden while a page is open, its own bar in its place (#1502).
          ...pageTabBar(route),
          ...tabOptions('Pages', words.pages.tab),
          headerShown: false,
        })}
      >
        {() => (
          // Adding an assistant (#1274) asks for a recent sign-in, as the You tab's screens do.
          <AgentToolsProvider value={agentTools}>
            <HoldsPlaces>
              <PagesTab tools={pages} />
            </HoldsPlaces>
          </AgentToolsProvider>
        )}
      </Tab.Screen>
    ),
    New: (
      <Tab.Screen
        key="New"
        name="New"
        options={{
          ...tabOptions('New', words.newTab.tab),
          ...stackTitle,
          headerShown: true,
        }}
      >
        {({ navigation }) => (
          <NewTab
            tools={pages}
            opened={(made) => openMade(navigation as never, made, words.newTab.madeIn)}
            openNote={(note) => openNote(navigation as never, note)}
          />
        )}
      </Tab.Screen>
    ),
    You: (
      <Tab.Screen
        key="You"
        name="You"
        options={{
          ...tabOptions('You', words.pages.you, badge),
          // Its own stack draws the header (`YouTab`).
          headerShown: false,
        }}
      >
        {() => (
          <YouTab
            tools={youTools}
            pages={pages}
            you={you}
            keep={every ? words.keep.every : words.keep.opened}
            offline={
              <KeepForOffline tools={pages} every={every} choose={chooseKeep} progress={progress}>
                <SearchByMeaningCard
                  words={pages.words}
                  meaning={meaning}
                  every={every}
                  on={meaningOn === true}
                  choose={chooseMeaning}
                />
              </KeepForOffline>
            }
          />
        )}
      </Tab.Screen>
    ),
    Search: (
      <Tab.Screen
        key="Search"
        name="Search"
        options={{
          ...tabOptions('Search', words.search.title),
          // The field at the top stands for a title (#1503).
          headerShown: false,
        }}
      >
        {({ navigation, route }) => (
          <SearchTab
            tools={pages}
            navigation={navigation}
            asked={route.params as { query: string; asked: number } | undefined}
          />
        )}
      </Tab.Screen>
    ),
  };
  return (
    <ColorsContext value={colors}>
      <PluginThemesContext value={pluginThemes}>
        {colors !== palette && <StatusBar style={colors.scheme === 'dark' ? 'light' : 'dark'} />}
        <QueryClientProvider client={queries}>
          <AccessChanged.Provider value={accessChanged}>
            <NavigationContainer
              theme={navigationTheme(colors)}
              ref={navigation}
              initialState={opensAt}
            >
              <Tab.Navigator
                screenListeners={tabListeners}
                screenOptions={{
                  ...tabsOptions(colors),
                  headerStyle: { backgroundColor: colors.background },
                  headerTitleStyle: { color: colors.foreground },
                  headerShadowVisible: false,
                }}
              >
                {TAB_ORDER.map((tab) => screens[tab])}
              </Tab.Navigator>
              {/* The assistant's chat for the session, and its Merge… over every tab (#1274). */}
              <AssistantHost tools={pages} />
              {trashPrompt}
              {share && (
                <ShareSheet
                  key={share.progress.ids.pageId}
                  tools={pages}
                  share={share}
                  done={() => {
                    letGo(share);
                    setShare((now) => (now === share ? null : now));
                    lookForShare.current();
                  }}
                  opened={(page) => {
                    // An editor open stays where it is.
                    if (editorOpen() || !navigation.isReady()) return;
                    navigation.navigate('Pages', {
                      screen: 'Page',
                      params: { ...page, pageId: page.pageId as PageId, emoji: null },
                      initial: false,
                    });
                  }}
                />
              )}
              <DiagramFrameView diagrams={diagrams} />
              <MeaningPageView host={meaningHost} />
              {notice}
            </NavigationContainer>
          </AccessChanged.Provider>
          <RestoreNotice tools={pages} live={online && following.confirmed} seen={seenRestores} />
        </QueryClientProvider>
      </PluginThemesContext>
    </ColorsContext>
  );
}
