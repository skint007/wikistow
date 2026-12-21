// The place the Pages tab shows (#1501), as this phone keeps it for the
// person signed in (`LastPlaces`): read as it changes, and changed by the
// space switcher, or by a screen that opens a space, as New space does.
import type { QueryClient } from '@tanstack/react-query';
import type { ClientContext } from '@wikistow/client';
import type { SpaceId } from '@wikistow/contracts';
import { useSyncExternalStore } from 'react';
import { LastPlaces, type Place } from '../current-place';
import { lastPlacesNote } from '../device';
import { leaveRoute } from './move-parts';
import type { PagesTools } from './PagesTab';

// The phone's one store of places, read when first wanted.
let places: LastPlaces | null = null;
const lastPlaces = () => (places ??= new LastPlaces(lastPlacesNote()));

// The person's tag, worked out once a session.
const tags = new WeakMap<ClientContext, string>();
function personTag({ ctx, library }: Pick<PagesTools, 'ctx' | 'library'>): string {
  let tag = tags.get(ctx);
  if (tag === undefined) {
    tag = library.folderTable.deviceTag(ctx.identity, 'wikistow.last-place', 'pages');
    tags.set(ctx, tag);
  }
  return tag;
}

/** The place the person used last, or null; read again as it changes. */
export function useLastPlace(tools: Pick<PagesTools, 'ctx' | 'library'>): Place | null {
  const store = lastPlaces();
  return useSyncExternalStore(store.subscribe, () => store.get(personTag(tools)));
}

/** Show `place` in the Pages tab, now and when the app opens next. */
export function showPlace(tools: Pick<PagesTools, 'ctx' | 'library'>, place: Place): void {
  lastPlaces().set(personTag(tools), place);
}

/** A stack's routes, as `leaveRoute` reads and changes them, with their names. */
type Leaving = {
  getState(): { routes: readonly { key: string; name: string }[] };
  reset(state: never): void;
};

/**
 * Leave the screen `routeKey` for the top of `spaceId`, as New space and a
 * space's copy or move end. Shown on the Pages tab's own screen (#1501)
 * where that is what's under it and it lists the space; else, as when
 * another screen (a page) is under it, or the list loaded since doesn't
 * have it yet, as the space's own screen on top, as before, so the person
 * is never left looking at something else.
 */
export function leaveForSpace(
  navigation: Leaving,
  routeKey: string,
  tools: Pick<PagesTools, 'ctx' | 'library'>,
  queries: QueryClient,
  space: { spaceId: SpaceId; title: string },
): void {
  const under = navigation.getState().routes.filter((each) => each.key !== routeKey);
  const listed = queries
    .getQueryData<{ id: string }[]>(['spaces'])
    ?.some((each) => each.id === space.spaceId);
  // Used last either way, so the app opens on it next.
  showPlace(tools, { spaceId: space.spaceId, folderId: null });
  if (under.length === 1 && under[0]?.name === 'Places' && listed) {
    leaveRoute(navigation, routeKey);
    return;
  }
  leaveRoute(navigation, routeKey, {
    name: 'Tree',
    params: { spaceId: space.spaceId, folderId: null, title: space.title },
  });
}
