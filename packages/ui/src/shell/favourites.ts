import {
  FavouritesFull,
  MAX_FAVOURITES,
  type ClientContext,
  type Favourite,
} from '@wikistow/client';
import { useMemo } from 'react';
import { z } from 'zod';
import { runCommand, type Command, type CommandEnv } from '../commands/command';
import { requirementsHere } from '../commands/ui-commands';
import type { PaletteEntry } from '../commands/palette';
import { changeAccountSettings, useAccountSettings } from '../data/account-settings';
import { errorMessage } from '../errors';
import { useT } from '../i18n';
import { shellEnglish } from '../lib/shell-text';
import { showNotice } from '../page/undo-notice';
import { useClient } from '../vault/store';

type Change = Parameters<typeof changeAccountSettings>[1];

const NoInput = z.object({});

/** Star a page or folder, or take its star away: whichever it isn't. */
export const starNode: Command<typeof NoInput, CommandEnv & { toggle: () => Promise<void> }> = {
  id: 'node.star',
  input: NoInput,
  requires: ['unlocked-vault'],
  run: async (_input, { toggle }) => toggle(),
};

/** `favourite-move`'s `after`: which favourite `id` goes right after to be before `before`, or last for null. */
export function placeBefore(
  favourites: readonly Pick<Favourite, 'id'>[],
  id: string,
  before: string | null,
): Favourite['id'] | null {
  // Among all of them, those not shown now too, which keep their places.
  const others = favourites.filter((other) => other.id !== id);
  const at = before === null ? others.length : others.findIndex((other) => other.id === before);
  return others[(at === -1 ? others.length : at) - 1]?.id ?? null;
}

/** The person's favourites, and changes to them. One that fails says so in the notice. */
export function useFavourites() {
  const ctx = useClient();
  const { t } = useT('shell');
  const { favourites } = useAccountSettings(ctx);
  const starred = useMemo(() => new Set<string>(favourites.map(({ id }) => id)), [favourites]);
  const change = async (wanted: Change): Promise<boolean> => {
    try {
      await changeAccountSettings(ctx, wanted);
      return true;
    } catch (error) {
      const message =
        error instanceof FavouritesFull
          ? t('favourites.full', { count: MAX_FAVOURITES })
          : errorMessage(error);
      showNotice({ ctx, message, failed: true });
      return false;
    }
  };
  /** The menu item that stars `node`, or takes its star away. */
  const action = (node: Favourite) => {
    const on = starred.has(node.id);
    const title = on ? ('favourites.remove' as const) : ('favourites.add' as const);
    return {
      label: t(title),
      english: shellEnglish(title),
      toggle: async () => {
        await change(
          on
            ? { kind: 'favourite-remove', id: node.id }
            : { kind: 'favourite-add', favourite: node },
        );
      },
    };
  };
  return { favourites, change, action };
}

/** `useFavourites().action` for the palette, where the page or folder in view offers it. */
export function starEntry({
  label,
  english,
  toggle,
}: ReturnType<ReturnType<typeof useFavourites>['action']>): PaletteEntry {
  const satisfies = requirementsHere();
  return {
    command: starNode,
    satisfies,
    title: label,
    english,
    run: () => void runCommand(starNode, {}, { satisfies, toggle }),
  };
}

/** A favourite follows its page or folder to the space it moved to. One that can't for now is tried again. */
export const followFavourite =
  (ctx: ClientContext) =>
  (from: Favourite, to: Favourite): void =>
    void changeAccountSettings(ctx, { kind: 'favourite-replace', id: from.id, with: to }).catch(
      () => {},
    );
