// Going on with a photo or file picked before the vault locked (#1378):
// the screen that asked opens again for it (`ResumePicks`), and takes it
// once it is ready to use it.
import type { NavigationContainerRefWithCurrent } from '@react-navigation/native';
import { useEffect, useRef } from 'react';
import { picks, type PickPlace } from '../held-picks';
import { editorOpen } from '../unsaved';
import type { TabParams } from './SignedInTabs';

type Kind = PickPlace['kind'];

/**
 * The pick `resumed` names, handed to `use` once the screen is `ready`, if
 * it is still kept and was made for a screen of this `kind`, or one of
 * these (the same array at each render); `none` if it
 * isn't. Let go of if the screen goes first (`left`), but not as the vault
 * locks again: it then waits for the next unlock.
 */
export function useResumedPick<T extends { release(): void }>(
  resumed: string | undefined,
  kind: Kind | readonly Kind[],
  ready: boolean,
  use: (taken: { place: PickPlace; value: T }) => void,
  none?: () => void,
  left?: (place: PickPlace) => void,
): void {
  const taken = useRef(false);
  const useNow = useRef(use);
  useNow.current = use;
  const noneNow = useRef(none);
  noneNow.current = none;
  const leftNow = useRef(left);
  leftNow.current = left;
  useEffect(() => {
    // Locked again just now: the pick waits for the next unlock, not gone.
    if (!resumed || taken.current || !ready || !picks.isOpen) return;
    taken.current = true;
    const got = picks.take<T>(resumed);
    if (!got) return noneNow.current?.();
    if (![kind].flat().includes(got.place.kind)) {
      got.value.release();
      return noneNow.current?.();
    }
    useNow.current(got);
  }, [resumed, ready, kind]);
  useEffect(
    () => () => {
      const place = resumed && !taken.current && picks.drop(resumed);
      if (place) leftNow.current?.(place);
    },
    [resumed],
  );
}

/**
 * The Pages tab's screens to open for the screen a pick was made on, over
 * what the tab shows: an editor over its page's draft, as it opens from there.
 */
export function resumedRoutes(place: PickPlace, resumed: string): unknown[] {
  switch (place.kind) {
    case 'cover':
    case 'files': {
      const { spaceId, pageId } = place;
      return [
        // No title: none stays across a lock, and the page says its own once read.
        { name: 'Page', params: { spaceId, pageId, title: '', emoji: null, view: 'draft' } },
        { name: 'Edit', params: { spaceId, pageId, resumed } },
      ];
    }
    case 'import':
      // No name: none stays across a lock, and the screen says Import.
      return [
        {
          name: 'Import',
          params: { spaceId: place.spaceId, folderId: place.folderId, name: null, resumed },
        },
      ];
    case 'folder-look':
      return [
        {
          name: 'FolderLook',
          params: { spaceId: place.spaceId, folderId: place.folderId, resumed },
        },
      ];
    case 'space-look':
      return [{ name: 'SpaceLook', params: { spaceId: place.spaceId, resumed } }];
  }
}

/**
 * Once the vault is open, a pick kept for this account opens the screen
 * that asked again, over the Pages tab's first, which goes on with it. An
 * editor open meanwhile, as one a rotation's landing left, stays: the pick
 * goes, and `notAdded` says so of files for a page.
 */
export function useResumePicks(
  navigation: NavigationContainerRefWithCurrent<TabParams>,
  notAdded: () => void,
): void {
  const notAddedNow = useRef(notAdded);
  notAddedNow.current = notAdded;
  useEffect(() => {
    let opened: string | null = null;
    const look = () => {
      const waiting = picks.waiting();
      if (!waiting || waiting.id === opened || !navigation.isReady()) return;
      opened = waiting.id;
      const { kind } = waiting.place;
      if ((kind === 'cover' || kind === 'files') && editorOpen()) {
        picks.drop(waiting.id);
        if (kind === 'files') notAddedNow.current();
        return;
      }
      const before = navigation.getState()?.routes.find((route) => route.name === 'Pages')
        ?.state?.routes;
      const under = before && before.length > 0 ? [...before] : [{ name: 'Places' }];
      const routes = [...under, ...resumedRoutes(waiting.place, waiting.id)];
      navigation.navigate('Pages', { state: { routes, index: routes.length - 1 } } as never);
    };
    look();
    const stopReady = navigation.addListener('ready', look);
    const stop = picks.subscribe(look);
    return () => {
      stop();
      stopReady();
    };
  }, [navigation]);
}
