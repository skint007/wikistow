import { accessPlaces as placesOf, type AccessPlace } from '@wikistow/client/plugin-manage';
import { i18n } from '../i18n';
import { unreadableFolder } from '../lib/folder-paths';

/** A space or folder a plugin can be given, as the Page access picker lists it. */
export type { AccessPlace };

/**
 * Every place in `spaces`, in their order, as the client library lists
 * them (`accessPlaces`), in the language shown: the whole space when this
 * person holds it (`top` is its name), then each folder by its path.
 */
export const accessPlaces = (spaces: Parameters<typeof placesOf>[0]): AccessPlace[] =>
  placesOf(spaces, {
    wholeSpace: (name) => i18n.t('pageAccess.wholeSpace', { ns: 'plugins', name }),
    unreadable: unreadableFolder,
  });
