// The person's favourites (#1733), as the phone's menus star and unstar a
// page or folder: in its page's "…", its row's menu, and the lists of them
// (`ListedSections`). They follow the account (`synced-settings.ts`), and
// can be changed offline.
import type { AccountSettingsChange, Favourite } from '@wikistow/client';
import { FavouritesFull, MAX_FAVOURITES } from '@wikistow/client/account-settings';
import { noAnswer } from '@wikistow/client/api';
import { useSyncedSettings } from '../synced-settings';
import { filled } from '../words';
import type { Acting } from './node-actions';
import type { ExtraItem } from './NodeSheet';
import { showNotice } from './Notice';
// Types only: PagesTab reads this module.
import type { PagesTools } from './PagesTab';

/** The favourite a row's or page's star is for. */
export const starred = ({ kind, id, spaceId }: Pick<Acting, 'kind' | 'id' | 'spaceId'>) =>
  ({ kind, id, spaceId }) as Favourite;

export function useFavourites(tools: PagesTools) {
  const { ctx, library, words } = tools;
  const { favourites } = useSyncedSettings(tools);
  /** Make `change`; whether it was made. A failure is said in the notice. */
  const change = async (wanted: AccountSettingsChange): Promise<boolean> => {
    try {
      await library.accountSettings(ctx).change(wanted);
      return true;
    } catch (error) {
      const message =
        error instanceof FavouritesFull
          ? filled(words.favourites.full, { count: String(MAX_FAVOURITES) })
          : noAnswer(error)
            ? filled(words.pages.unreachable, { server: tools.server })
            : words.trash.failed;
      showNotice({ ctx, message, failed: true });
      return false;
    }
  };
  /** Add to favourites, or Remove from favourites, for `node`: whichever it isn't. */
  const starOf = (node: Favourite): ExtraItem => {
    const on = favourites.some(({ id }) => id === node.id);
    return {
      key: on ? 'unstar' : 'star',
      label: on ? words.favourites.remove : words.favourites.add,
      held: null,
      first: true,
      onPress: () =>
        void change(
          on
            ? { kind: 'favourite-remove', id: node.id }
            : { kind: 'favourite-add', favourite: node },
        ),
    };
  };
  return { favourites, change, starOf };
}
