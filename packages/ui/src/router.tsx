import {
  focusManager,
  MutationCache,
  onlineManager,
  QueryCache,
  QueryClient,
} from '@tanstack/react-query';
import { FolderId, PageId, SpaceId } from '@wikistow/client';
import { ApiError } from '@wikistow/client/api';
import { PluginError, type AppLocation } from '@wikistow/plugin-sdk';
import { forgetSharedReads, meQuery } from './api';
import { connection } from './data/connection';
import { vaultStore } from './vault/store';
import { startAppPlugins, type AppPlugins } from './plugins/app-plugins';
import type { Place } from './plugins/location';
import { sameHref } from './shell/same-href';
import { createRouter, type HistoryState, type RouterHistory } from '@tanstack/react-router';
import { routeTree } from './routeTree.gen';
import { z } from 'zod';

export type RouterContext = { queryClient: QueryClient; plugins: AppPlugins };

/** The app's router, given a history (browser in the web app, memory in tests). */
export function createAppRouter({ history }: { history: RouterHistory }) {
  // A request refused for lack of a session (signed out elsewhere, suspended)
  // re-checks who is signed in, which sends this tab back to sign-in.
  const sessionLost = (error: unknown) => {
    if (error instanceof ApiError && (error.status === 401 || error.code === 'account-suspended'))
      void queryClient.invalidateQueries({ queryKey: meQuery.queryKey });
  };
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: sessionLost }),
    mutationCache: new MutationCache({ onError: sessionLost }),
    // Never paused for the browser's idea of offline: offline, queries read
    // what's kept (ADR 0009, decision 4), and the app has its own idea of it.
    defaultOptions: {
      // `refetchOnReconnect` is off by default with `networkMode: 'always'`.
      queries: {
        retry: false,
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
        networkMode: 'always',
      },
      mutations: { networkMode: 'always' },
    },
  });
  // Back online, what's shown loads again from the server (`refetchOnReconnect`).
  onlineManager.setEventListener((setOnline) =>
    connection.subscribe(() => setOnline(connection.get().online)),
  );
  // What the app reads after the person acts is read afresh, as what they
  // open may have changed in ways no change the server tells of says, and
  // the request is how the app finds out it went offline. So is what loads
  // again back in view or online: the tab heard of no changes meanwhile
  // (`useTreeChanges`). Nothing one session read is shared with the next (#943).
  for (const acted of ['pointerdown', 'keydown'] as const) {
    document.addEventListener(acted, forgetSharedReads, { capture: true });
  }
  focusManager.subscribe((focused) => focused && forgetSharedReads());
  // Offline, nothing shared from before is read: what reads then reads what's kept.
  onlineManager.subscribe(forgetSharedReads);
  vaultStore.subscribe(() => vaultStore.get().status === 'locked' && forgetSharedReads());
  vaultStore.attach(queryClient);
  const plugins = startAppPlugins(queryClient);
  const router = createRouter({
    routeTree,
    history,
    context: { queryClient, plugins },
    defaultPreload: 'intent',
    scrollRestoration: true,
    // Settings' pane scrolls by itself on a computer, and each section starts at its top:
    // without this the router carries a scrolling box's place over to the next page.
    scrollToTopSelectors: ['[data-settings-pane]'],
  });
  // Plugins are told where the person is from here, whatever the app draws there.
  router.subscribe('onResolved', () => plugins.location.routed(locationOf(router)));
  plugins.location.navigateWith((to, state) => navigateTo(router, to, state));
  return router;
}

export type AppRouter = ReturnType<typeof createAppRouter>;

/** Where `router` is, as plugins see it. */
function locationOf(router: AppRouter): AppLocation {
  const match = router.state.matches.at(-1);
  switch (match?.routeId) {
    case '/_app/_vault/s/$spaceId/':
      return { kind: 'space', spaceId: match.params.spaceId };
    case '/_app/_vault/s/$spaceId/f/$folderId':
      return { kind: 'folder', spaceId: match.params.spaceId, folderId: match.params.folderId };
    case '/_app/_vault/s/$spaceId/p/$pageId':
      return { kind: 'page', spaceId: match.params.spaceId, pageId: match.params.pageId };
    case '/_app/_vault/plugin/$pluginId/$viewId':
      return { kind: 'plugin', pluginId: match.params.pluginId, viewId: match.params.viewId };
    case '/_app/_vault/s/$spaceId/members':
    case '/_app/_vault/s/$spaceId/groups/':
    case '/_app/_vault/s/$spaceId/groups/$groupId':
      return { kind: 'other', spaceId: match.params.spaceId };
    default:
      return { kind: 'other' };
  }
}

/** Go where a plugin asked, as a link there would. */
async function navigateTo(router: AppRouter, to: Place, state: HistoryState): Promise<void> {
  // Only state given, so a move with none keeps the router's own.
  const given = Object.keys(state).length > 0 ? { state } : {};
  switch (to.kind) {
    case 'space': {
      const params = { spaceId: SpaceId.parse(to.spaceId) };
      // State given for where it is already marks that entry, rather than add one Back returns to.
      const here = sameHref(
        router.buildLocation({ to: '/s/$spaceId', params }).href,
        router.state.location.href,
      );
      return router.navigate({
        to: '/s/$spaceId',
        params,
        ...given,
        replace: here && 'state' in given,
      });
    }
    case 'folder':
      return router.navigate({
        to: '/s/$spaceId/f/$folderId',
        params: { spaceId: SpaceId.parse(to.spaceId), folderId: FolderId.parse(to.folderId) },
        ...given,
      });
    case 'page':
      return router.navigate({
        to: '/s/$spaceId/p/$pageId',
        params: { spaceId: SpaceId.parse(to.spaceId), pageId: PageId.parse(to.pageId) },
        search: to.version ? { view: to.version } : {},
        ...given,
      });
    case 'plugin':
      return router.navigate({
        to: '/plugin/$pluginId/$viewId',
        params: { pluginId: to.pluginId, viewId: z.string().min(1).parse(to.viewId) },
        ...given,
      });
    case 'settings':
      return router.navigate({
        to: '/settings/installed/$pluginId',
        params: { pluginId: to.pluginId },
        search: { settings: 'open' },
        ...given,
      });
    default:
      // A plugin's code isn't checked by its types.
      throw new PluginError('invalid', 'No such place to go');
  }
}

declare module '@tanstack/react-router' {
  interface Register {
    router: AppRouter;
  }
}
