// The place the person used last (#1501, #1630), as this phone keeps it for
// them (`LastPlaces`): set as a place opens, and read as the app opens.
import type { ClientContext } from '@wikistow/client';
import { LastPlaces, type Place } from '../current-place';
import { lastPlacesNote } from '../device';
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

/** The place the person used last, or null. */
export const lastPlace = (tools: Pick<PagesTools, 'ctx' | 'library'>): Place | null =>
  lastPlaces().get(personTag(tools));

/** `place` is in use: the app opens there next. */
export const usedPlace = (tools: Pick<PagesTools, 'ctx' | 'library'>, place: Place): void =>
  lastPlaces().set(personTag(tools), place);

/** A place, or all of a space, is gone: the app opens on the list of spaces, unless another was used since. */
export const forgetPlace = (
  tools: Pick<PagesTools, 'ctx' | 'library'>,
  gone: Place | Pick<Place, 'spaceId'>,
): void => lastPlaces().forget(personTag(tools), gone);
