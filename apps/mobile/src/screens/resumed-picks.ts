// Going on with a photo or file picked before the vault locked (#1378):
// the screen that asked opens again for it (`ResumePicks`), and takes it
// once it is ready to use it.
import {
  type NavigationContainerRefWithCurrent,
  type NavigatorScreenParams,
} from '@react-navigation/native';
import { useEffect, useRef } from 'react';
import { picks, type PickPlace } from '../held-picks';
import { editorOpen } from '../unsaved';
import type { PagesParams } from './PagesTab';
import type { TabParams } from './SignedInTabs';

/**
 * The pick `resumed` names, handed to `use` once the screen is `ready`, if
 * it is still kept and was made for a screen of this `kind`. Let go of if
 * the screen goes first.
 */
export function useResumedPick<T extends { release(): void }>(
  resumed: string | undefined,
  kind: PickPlace['kind'],
  ready: boolean,
  use: (taken: { place: PickPlace; value: T }) => void,
): void {
  const taken = useRef(false);
  const useNow = useRef(use);
  useNow.current = use;
  useEffect(() => {
    if (!resumed || taken.current || !ready) return;
    taken.current = true;
    const got = picks.take<T>(resumed);
    if (!got) return;
    if (got.place.kind !== kind) return got.value.release();
    useNow.current(got);
  }, [resumed, ready, kind]);
  useEffect(
    () => () => {
      if (resumed && !taken.current) picks.drop(resumed);
    },
    [resumed],
  );
}

/**
 * The Pages tab's screens to open, in turn, for the screen a pick was made
 * on, over the tab's first: an editor over its page, as it opens from there.
 */
function routesOf(place: PickPlace, resumed: string): NavigatorScreenParams<PagesParams>[] {
  switch (place.kind) {
    case 'cover': {
      const { spaceId, pageId } = place;
      return [
        // No title: none stays across a lock, and the page says its own once read.
        { screen: 'Page', params: { spaceId, pageId, title: '', emoji: null }, initial: false },
        { screen: 'Edit', params: { spaceId, pageId, resumed }, initial: false },
      ];
    }
    case 'folderLook':
      return [
        {
          screen: 'FolderLook',
          params: { spaceId: place.spaceId, folderId: place.folderId, resumed },
          initial: false,
        },
      ];
    case 'spaceLook':
      return [
        {
          screen: 'SpaceLook',
          params: { spaceId: place.spaceId, resumed },
          initial: false,
        },
      ];
    case 'import':
      // No name: none stays across a lock, and the screen says Import.
      return [
        {
          screen: 'Import',
          params: { spaceId: place.spaceId, folderId: place.folderId, name: null, resumed },
          initial: false,
        },
      ];
  }
}

/**
 * Once the vault is open, a pick kept for this account opens the screen
 * that asked again, over the Pages tab's first, which goes on with it. An
 * editor open meanwhile, as one a rotation's landing left, stays: the pick
 * goes.
 */
export function useResumePicks(navigation: NavigationContainerRefWithCurrent<TabParams>): void {
  useEffect(() => {
    let opened: string | null = null;
    const look = () => {
      const waiting = picks.waiting();
      if (!waiting || waiting.id === opened || !navigation.isReady()) return;
      opened = waiting.id;
      if (waiting.place.kind === 'cover' && editorOpen()) return picks.drop(waiting.id);
      for (const route of routesOf(waiting.place, waiting.id)) navigation.navigate('Pages', route);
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
