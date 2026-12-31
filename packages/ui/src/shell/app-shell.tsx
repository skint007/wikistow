import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { sameHref } from './same-href';
import { Menu, Search } from 'lucide-react';
import type { ClientContext, SpaceId } from '@wikistow/client';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { meQuery } from '../api';
import { onSignedOutElsewhere } from '../data/kept-store';
import { OfflinePill, useShellShown } from './offline-pill';
import { TodaysNote, useTodaysNote } from '../daily/todays-note';
import { useSendAccountSettings } from '../data/account-settings';
import { useFollowRecentPages } from '../data/recent-pages';
import { useOfflineChanges } from '../data/offline-changes';
import { useTreeChanges } from '../data/tree-changes';
import { useMeaningIndex } from '../meaning/background';
import { useCommentChanges } from '../comments/changes';
import { OfflineChangesNote } from './offline-changes-note';
import { desktopUpdateQuery } from '../desktop';
import { useAppPlugins } from '../plugins/app-plugins';
import { appReader, RenderedMarkdown } from '../plugins/rendered-markdown';
import { PluginTrashPrompt } from '../plugins/trash-prompt';
import { SafeModeBanner } from '../plugins/safe-mode-banner';
import { runCommand } from '../commands/command';
import { isPaletteKey } from '../commands/palette';
import { usePluginSettingsEntries } from '../commands/plugin-palette';
import {
  PaletteOffers,
  PaletteOffersProvider,
  usePaletteEntries,
} from '../commands/palette-entries';
import {
  lockVault,
  openSearch,
  openTodaysNote,
  requirementsHere,
  setTheme,
} from '../commands/ui-commands';
import { CornerNotices, useNewVersion } from './new-version';
import { SignOutContext, Rail, UpdateDot, useSignOut } from './rail';
import { useConfirmSession, useSessionConfirmed } from '../vault/confirm';
import { signedInAs, typingLostSeen, useTypingLost } from '../vault/account-switch';
import { signedOutElsewhere } from '../vault/other-tabs';
import { useVault, vaultStore } from '../vault/store';
import { FollowNotice } from '../sharing/follow-notice';
import { RestoreNotice } from './restore-notice';
import { SearchDialog } from './search-dialog';
import { SignOutHere } from './session-error';
import { linkedSearch, SearchOpener, takeHeldSearch } from './search-link';
import { isApple, isSearchKey } from './search-model';
import { Sidebar } from './sidebar';
import { SpaceMoves } from './space-moves';
import { useT } from '../i18n';
import { shellEnglish } from '../lib/shell-text';

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** Set by a space tile tapped in the phone drawer, which stays open on that move. */
    drawerTap?: number;
  }
}

type Slot = { setSpace: (spaceId: SpaceId | null) => void; closeDrawer: () => void };
const SlotContext = createContext<Slot | null>(null);

/**
 * Rail + cards. On narrow screens the rail and the current space's sidebar
 * move into a drawer behind a top bar. Space pages tell the shell which
 * space is open with `useShellSpace`. A refused sign-out is reported here,
 * not in the rail, so it still shows after the drawer closed. Search opens
 * from the rail, the top bar or `isSearchKey` while the vault is open, or
 * with a query from a link (`SearchLink`), and meanwhile trees others
 * change load again (`useTreeChanges`). `isPaletteKey` opens it with `>`,
 * as the command palette, listing what is offered there
 * (`usePaletteEntries`).
 */
/** How long after a press in the drawer's rail a plugin's move to a space counts as that press's (#697). */
const RAIL_TAP_MS = 1000;

/** Whether `spaceId`'s page is where the router is now, with or without a trailing slash. */
function isHere(router: ReturnType<typeof useRouter>, spaceId: SpaceId) {
  return sameHref(
    router.buildLocation({ to: '/s/$spaceId', params: { spaceId } }).href,
    router.state.location.href,
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { t } = useT('shell');
  const [spaceId, setSpace] = useState<SpaceId | null>(null);
  const [drawer, setDrawer] = useState(false);
  const slot = useMemo(() => ({ setSpace, closeDrawer: () => setDrawer(false) }), []);
  const closeDrawer = slot.closeDrawer;
  const vault = useVault();
  const ctx = vault.status === 'unlocked' ? vault.ctx : null;
  // The titlebar's Offline pill shows only with the shell, not over sign-in or an error.
  useShellShown();
  // A session opened offline is confirmed first once the server answers.
  useConfirmSession();
  const confirmed = useSessionConfirmed(ctx);
  useTreeChanges(confirmed ? ctx : null);
  useCommentChanges(confirmed ? ctx : null);
  // Changes made offline go once the server answers and the session is confirmed.
  useOfflineChanges(ctx, confirmed);
  useSendAccountSettings(ctx, confirmed);
  useFollowRecentPages(ctx);
  // Search by meaning's vectors, made in the background where it is on
  // (ADR 0016): from what the word index holds, so offline too.
  useMeaningIndex(ctx);
  const queryClient = useQueryClient();
  // Another tab signing out deletes what's kept: this one stops keeping first.
  // Who is signed in is then read afresh, with nothing shown meanwhile, a
  // recovery key among it (`AppLayout`); and so as another tab signs in as
  // someone else (#1709).
  // Another tab replacing the keys locks this one, which holds the old keys,
  // as an idle lock does: what can be saved first is, and typing that can't
  // be keeps the tab open rather than go.
  useEffect(
    () =>
      onSignedOutElsewhere(
        () => {
          signedOutElsewhere();
          vaultStore.lock();
          void queryClient.resetQueries({ queryKey: meQuery.queryKey });
        },
        () => void vaultStore.requestLock(() => false, { forget: false }),
        (accountId) => {
          if (queryClient.getQueryData(meQuery.queryKey)?.account.id === accountId) return;
          signedInAs(accountId);
          void queryClient.resetQueries({ queryKey: meQuery.queryKey });
        },
      ),
    [queryClient],
  );
  const { signOut, signOutHere, failed: signOutFailed } = useSignOut();
  const typingLost = useTypingLost();
  // What plugins draw with the app's reader, inside the app's own providers.
  const plugins = useAppPlugins();
  const [reader] = useState(() => appReader(plugins.location));
  // The avatar's update mark is in the drawer, so the button opening it carries it too.
  const { data: update } = useQuery(desktopUpdateQuery);
  const newVersion = useNewVersion();
  const updated = !!update || newVersion.ready;
  // The session search was opened in: unlocking again starts a new one, closed.
  const [searchIn, setSearchIn] = useState<ClientContext | null>(null);
  // What it opens with: empty, or a link's query.
  const [searchFor, setSearchFor] = useState('');
  const search = useCallback((query = '') => {
    const now = vaultStore.get();
    if (now.status !== 'unlocked') return;
    void runCommand(
      openSearch,
      {},
      {
        satisfies: requirementsHere(),
        openSearch: () => {
          setSearchFor(query);
          setSearchIn(now.ctx);
        },
      },
    );
  }, []);
  // A plugin drawing search's results opens one with `host.app.navigate`, which closes search,
  // as the app's own row does.
  useEffect(() => plugins.location.onNavigate(() => setSearchIn(null)), [plugins.location]);
  // An address with a query (`SearchLink`'s, opened in a new tab) opens
  // search on its page, and lets the query go, so reloading or going back
  // doesn't open it again; so does one held while the vault was unlocked.
  const navigate = useNavigate();
  const linked = linkedSearch(useLocation({ select: (location) => location.hash }));
  useEffect(() => {
    if (vault.status !== 'unlocked') return;
    const held = takeHeldSearch();
    if (linked !== null) void navigate({ to: '.', search: true, hash: '', replace: true });
    const query = linked ?? held;
    if (query !== null) search(query);
  }, [linked, vault.status, navigate, search]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Left to whatever handled it first, such as an editor's own keys.
      if (event.defaultPrevented) return;
      const palette = isPaletteKey(event, isApple());
      if (!palette && !isSearchKey(event, isApple())) return;
      if (vaultStore.get().status !== 'unlocked') return;
      // Never the browser's own shortcut. Over another dialog nothing opens; in
      // search itself, it stays where it is.
      event.preventDefault();
      if (document.querySelector('dialog[open]')) return;
      search(palette ? '>' : '');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [search]);
  // Anything that moves to another page closes the drawer: links, menus, and
  // the redirect after locking. A space tile in the drawer leaves it open on
  // that space's sidebar, so a page in it can be picked (#694).
  // Only the history entry the latest tap made keeps it, so no other move does: not one
  // after a tap a draft's prompt kept from moving, nor going back to an older tap's.
  const href = useRouterState({ select: (state) => state.location.href });
  const tapped = useRouterState({ select: (state) => state.location.state.drawerTap });
  const lastTap = useRef<number | null>(null);
  const router = useRouter();
  const openSpace = useCallback(
    (spaceId: SpaceId) => {
      const tap = (lastTap.current = Math.random());
      // The space shown already: its entry is marked, with none added that Back would return to.
      const here = isHere(router, spaceId);
      void navigate({
        to: '/s/$spaceId',
        params: { spaceId },
        state: { drawerTap: tap },
        replace: here,
      });
    },
    [navigate, router],
  );
  // A plugin drawing the rail opens a space with `host.app.navigate`, which
  // keeps the drawer open the same way when a tap in the drawer's rail made
  // it, rather than one in the sidebar or a script's (#697). A plugin's views
  // share one `host`, so the call can't say where it came from: it counts
  // only within `RAIL_TAP_MS` of a press in the drawer's rail, once, so a
  // press that opened nothing doesn't keep the drawer open for a move long after.
  const drawerRail = useRef<HTMLDivElement>(null);
  const railTapAt = useRef<number | null>(null);
  useEffect(() => {
    if (!drawer) return;
    // Only in a plugin's view there: the app's own tiles mark their moves themselves.
    const note = (event: Event) => {
      const view = event.target instanceof Element && event.target.closest('[data-plugin-view]');
      if (view && drawerRail.current?.contains(view)) railTapAt.current = performance.now();
    };
    const kinds = ['pointerdown', 'click', 'keydown'] as const;
    for (const kind of kinds) document.addEventListener(kind, note, true);
    return () => {
      railTapAt.current = null;
      for (const kind of kinds) document.removeEventListener(kind, note, true);
    };
  }, [drawer]);
  useEffect(
    () =>
      plugins.location.onNavigate((to) => {
        const at = railTapAt.current;
        railTapAt.current = null;
        if (to.kind !== 'space' || at === null || performance.now() - at > RAIL_TAP_MS) return;
        return { drawerTap: (lastTap.current = Math.random()) };
      }),
    [plugins.location],
  );
  useEffect(() => {
    const kept = tapped !== undefined && tapped === lastTap.current;
    lastTap.current = null;
    // A press before a move counts for no move after it.
    railTapAt.current = null;
    if (!kept) closeDrawer();
  }, [href, tapped, closeDrawer]);
  const [offers] = useState(() => new PaletteOffers());
  return (
    <SignOutContext value={signOut}>
      <SlotContext value={slot}>
        <Commands offers={offers} onOpenToday={closeDrawer}>
          <AppCommands />
          <SearchOpener value={search}>
            <SpaceMoves unlocked={vault.status === 'unlocked'} onOpen={closeDrawer}>
              <div
                data-region="app"
                className="min-h-[calc(100svh-var(--titlebar-height))] bg-background min-[900px]:grid min-[900px]:h-[calc(100svh-var(--titlebar-height))] min-[900px]:grid-cols-[70px_1fr]"
              >
                <div className="hidden min-h-0 min-[900px]:block">
                  <Rail onSignOut={signOut} onSearch={() => search()} />
                </div>
                <header
                  data-region="topbar"
                  className="sticky top-(--titlebar-height) z-10 flex h-[52px] items-center gap-3 bg-background px-3 min-[900px]:hidden"
                >
                  <button
                    type="button"
                    aria-label={
                      updated ? t('appShell.openNavigationUpdate') : t('appShell.openNavigation')
                    }
                    onClick={() => setDrawer(true)}
                    className="relative grid size-9 place-items-center rounded-control hover:tint active:tint-strong"
                  >
                    <Menu className="size-5" strokeWidth={1.75} />
                    {updated && <UpdateDot />}
                  </button>
                  <span className="font-extrabold">
                    Wiki<span className="text-primary">Stow</span>
                  </span>
                  <OfflinePill />
                  {vault.status === 'unlocked' && (
                    <button
                      type="button"
                      aria-label={t('appShell.search')}
                      onClick={() => search()}
                      className="ml-auto grid size-9 place-items-center rounded-control hover:tint active:tint-strong"
                    >
                      <Search className="size-5" strokeWidth={1.75} />
                    </button>
                  )}
                </header>
                <div
                  data-region="main"
                  className="min-h-0 p-2 min-[900px]:py-3.5 min-[900px]:pr-3.5 min-[900px]:pl-0"
                >
                  {children}
                </div>
              </div>
              <Dialog open={drawer} onOpenChange={setDrawer}>
                <DialogContent
                  side="left"
                  dialogClassName="w-[92vw] max-w-none"
                  className="flex gap-2 p-2"
                  showCloseButton={false}
                >
                  <DialogTitle className="sr-only">{t('appShell.navigation')}</DialogTitle>
                  <div ref={drawerRail} className="w-[70px] shrink-0">
                    <Rail
                      onNavigate={closeDrawer}
                      onSpace={openSpace}
                      onSignOut={signOut}
                      onSearch={() => search()}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    {/* Locking re-renders this before the space page lets go of its space. */}
                    {spaceId && vault.status === 'unlocked' && (
                      // Its own for each space, so a filter typed in one doesn't hide another's pages.
                      <Sidebar key={spaceId} spaceId={spaceId} onNavigate={closeDrawer} />
                    )}
                  </div>
                </DialogContent>
              </Dialog>
              {vault.status === 'unlocked' && (
                <SearchDialog
                  ctx={vault.ctx}
                  open={searchIn === vault.ctx}
                  query={searchFor}
                  onOpenChange={(open) => setSearchIn(open ? vault.ctx : null)}
                />
              )}
              {vault.status === 'unlocked' && (
                <RenderedMarkdown drawings={plugins.markdown} Reader={reader} />
              )}
              <SafeModeBanner />
              {vault.status === 'unlocked' && <PluginTrashPrompt />}
              <RestoreNotice />
              {vault.status === 'unlocked' && <FollowNotice ctx={vault.ctx} />}
              {vault.status === 'unlocked' && <OfflineChangesNote ctx={vault.ctx} />}
              <CornerNotices ctx={ctx}>
                {signOutFailed && (
                  <div
                    role="alert"
                    className="grid w-fit max-w-sm min-w-0 gap-3 rounded-card bg-card px-4 py-2 text-sm shadow-card"
                  >
                    <p className="text-destructive">
                      {signOutFailed === 'refused'
                        ? t('appShell.signOutRefused')
                        : t('appShell.signOutGone')}
                    </p>
                    {signOutFailed === 'gone' && signOutHere && (
                      <SignOutHere signOutHere={signOutHere} />
                    )}
                  </div>
                )}
              </CornerNotices>
            </SpaceMoves>
            <Dialog open={typingLost} onOpenChange={(open) => !open && typingLostSeen()}>
              <DialogContent showCloseButton={false}>
                <DialogHeader>
                  <DialogTitle>{t('appShell.typingLostTitle')}</DialogTitle>
                  <DialogDescription>{t('appShell.typingLost')}</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button onClick={typingLostSeen}>{t('restore.ok')}</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </SearchOpener>
        </Commands>
      </SlotContext>
    </SignOutContext>
  );
}

/** Around the shell: where commands are offered to the palette, and what opens today's note (#1734). */
function Commands({
  offers,
  onOpenToday,
  children,
}: {
  offers: PaletteOffers;
  onOpenToday: () => void;
  children: ReactNode;
}) {
  return (
    <PaletteOffersProvider value={offers}>
      <TodaysNote onOpen={onOpenToday}>{children}</TodaysNote>
    </PaletteOffersProvider>
  );
}

/**
 * What the palette offers anywhere: today's note, locking, the theme, which
 * Settings changes, and each plugin's settings.
 */
function AppCommands() {
  const { t } = useT('shell');
  const navigate = useNavigate();
  const satisfies = requirementsHere();
  const pluginSettings = usePluginSettingsEntries();
  const { openToday } = useTodaysNote();
  usePaletteEntries([
    ...pluginSettings,
    {
      command: openTodaysNote,
      satisfies,
      title: t('daily.today'),
      english: shellEnglish('daily.today'),
      run: () => void runCommand(openTodaysNote, {}, { satisfies, openToday }),
    },
    {
      command: lockVault,
      satisfies,
      title: t('palette.lockVault'),
      english: shellEnglish('palette.lockVault'),
      run: () => void runCommand(lockVault, {}, { satisfies }),
    },
    {
      command: setTheme,
      satisfies,
      title: t('palette.changeTheme'),
      english: shellEnglish('palette.changeTheme'),
      run: () => void navigate({ to: '/settings', hash: 'appearance' }),
    },
  ]);
  return null;
}

/** Put this space's sidebar in the phone drawer while the caller is mounted. */
export function useShellSpace(spaceId: SpaceId) {
  const slot = use(SlotContext);
  useEffect(() => {
    slot?.setSpace(spaceId);
    return () => slot?.setSpace(null);
  }, [slot, spaceId]);
}
