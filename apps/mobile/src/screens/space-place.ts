// The place the Pages tab shows (#1501), as this phone keeps it for the
// person signed in (`LastPlaces`): read as it changes, and changed by the
// space switcher, or by a screen that opens a space, as New space does.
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

/** A stack's routes, as `leaveRoute` reads and changes them. */
type Leaving = Parameters<typeof leaveRoute>[0];

/**
 * Leave the screen `routeKey` for the top of `spaceId`, as New space and a
 * space's copy or move end: the space's own screen on top, as before, so
 * the person sees it whatever is under it and whatever the lists did; and
 * it is the place used last, which the Pages tab shows (#1501) once back.
 */
export function leaveForSpace(
  navigation: Leaving,
  routeKey: string,
  tools: Pick<PagesTools, 'ctx' | 'library'>,
  space: { spaceId: SpaceId; title: string },
): void {
  showPlace(tools, { spaceId: space.spaceId, folderId: null });
  leaveRoute(navigation, routeKey, {
    name: 'Tree',
    params: { spaceId: space.spaceId, folderId: null, title: space.title },
  });
}
