import type { SpaceId } from '@wikistow/client';
import {
  placesOf as placesIn,
  readsAs as readsIn,
  type Holdings,
  type Located,
  type Step,
} from '@wikistow/client/copy-places';
import type { TFunction } from 'i18next';
import { plainText } from '../components/name';
import type { ListedCopy } from '../data/queries';

export type { Holdings, Located, Step };

/**
 * Where each copy is (`placesOf` in `@wikistow/client/copy-places`, which
 * the phone shares), in the `page` catalog's `places.*` words.
 */
export const placesOf = (
  copies: readonly ListedCopy[],
  held: Holdings,
  t: TFunction<'page'>,
): Map<SpaceId, Located> => {
  // One key of `places.*` by its parts: every one is in the catalog, which
  // its types can't follow through a key worked out at run time.
  const say = t as unknown as (key: string, values?: Record<string, string>) => string;
  return placesIn(copies, held, {
    say: (form, key, values) => say(`places.${form}.${key}`, values),
    separator: t('places.separator'),
    plain: plainText,
  });
};

/** What a place reads as on screen (`plainText` for each name), and in labels. */
export const readsAs = (place: Step[]) => readsIn(place, plainText);
