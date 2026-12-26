// What the Pages tab's list of spaces (`SpacesScreen`) and a place's own
// screen (`SpaceHome`) share (#1630): the two lists of places, what is new
// or waits for the person across them, and what the tab keeps of them while
// the vault is open.
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import type { SpaceId } from '@wikistow/contracts';
import { createContext, use, useCallback, useMemo, useState, type ReactNode } from 'react';
import type { PlaceList } from '../current-place';
import { sharedRows, spaceRows, type PlaceRow } from '../pages';
import type { Words } from '../words';
import { useNewComments } from './CommentsScreen';
import type { ExtraItem } from './NodeSheet';
import {
  newComments,
  sharedOptions,
  shownData,
  spacesOptions,
  unnamedIn,
  useSignedOutWith,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { useOwnerWork } from './PendingOwnerWork';
import { placeSections } from './place-menu';

/** What the tab keeps of its places, for as long as it is there. */
type PlacesHeld = {
  /** Each place's open folders and filter, so that opening it again finds them as left. */
  asLeft: Map<string, { open: ReadonlySet<string>; filter: string }>;
  /**
   * Spaces deleted here, for good: left out of both lists whatever is read
   * later, as an answer from before the deletion, or what the phone kept.
   */
  deleted: ReadonlySet<SpaceId>;
  spaceDeleted: (spaceId: SpaceId) => void;
  /** Waiting for you was dismissed: it stays so until it is asked for in a "…". */
  workDismissed: boolean;
  dismissWork: () => void;
  /** How many times it was asked for: the list goes to it each time. */
  workAsked: number;
  askForWork: () => void;
};

const PlacesHeldContext = createContext<PlacesHeld | null>(null);

/** Around the Pages tab: holds that while the tab is there. */
export function HoldsPlaces({ children }: { children: ReactNode }) {
  const [asLeft] = useState<PlacesHeld['asLeft']>(() => new Map());
  const [deleted, setDeleted] = useState<ReadonlySet<SpaceId>>(() => new Set());
  const [work, setWork] = useState({ dismissed: false, asked: 0 });
  const held = useMemo<PlacesHeld>(
    () => ({
      asLeft,
      deleted,
      spaceDeleted: (spaceId) => setDeleted((before) => new Set(before).add(spaceId)),
      workDismissed: work.dismissed,
      dismissWork: () => setWork((now) => ({ ...now, dismissed: true })),
      workAsked: work.asked,
      askForWork: () => setWork((now) => ({ dismissed: false, asked: now.asked + 1 })),
    }),
    [asLeft, deleted, work],
  );
  return <PlacesHeldContext value={held}>{children}</PlacesHeldContext>;
}

export function usePlacesHeld(): PlacesHeld {
  const held = use(PlacesHeldContext);
  if (!held) throw new Error('The places are drawn outside the Pages tab');
  return held;
}

const listOf = <T, Row>(query: UseQueryResult<T>, rows: Row[] | undefined) => ({
  rows,
  loading: query.isFetching || query.isPending,
  failed: query.isError,
});

/**
 * The spaces and what is shared with the person, apart, so that either
 * failing never hides what the other loaded. Offline, or with no answer,
 * from what the phone kept.
 */
export function usePlaceLists(tools: PagesTools) {
  const { words } = tools;
  const queries = useQueryClient();
  const spaces = useQuery(spacesOptions(tools, queries));
  const shared = useQuery(sharedOptions(tools));
  const spacesFailure = useSignedOutWith(spaces, tools.signedOut);
  const sharedFailure = useSignedOutWith(shared, tools.signedOut);
  const spacesShown = shownData(spaces);
  const sharedShown = shownData(shared);
  const { deleted } = usePlacesHeld();
  const there = useCallback((row: PlaceRow) => !deleted.has(row.spaceId), [deleted]);
  const spaceList = useMemo(
    () => spacesShown && spaceRows(spacesShown, unnamedIn(words)).filter(there),
    [spacesShown, words, there],
  );
  const sharedList = useMemo(
    () => sharedShown && sharedRows(sharedShown, unnamedIn(words), words.pages).filter(there),
    [sharedShown, words, there],
  );
  const refreshing = spaces.isFetching || shared.isFetching;
  const signedOut = spacesFailure === 'signedOut' || sharedFailure === 'signedOut';
  return {
    spaces: listOf(spaces, spaceList) satisfies PlaceList,
    shared: listOf(shared, sharedList) satisfies PlaceList,
    refreshing,
    /** Why one couldn't be loaded, said once for both, while neither is being loaded again. */
    failure:
      refreshing || spacesFailure === 'signedOut' || sharedFailure === 'signedOut'
        ? null
        : (spacesFailure ?? sharedFailure),
    /** Nothing loaded shows, and nothing opens, while the phone forgets the session. */
    signedOut,
    reload: () => {
      void spaces.refetch();
      void shared.refetch();
    },
  };
}

/**
 * What is new or waits for the person, in any space: the entries the "…"
 * of the list and of each place has for it, and whether it shows a dot.
 */
export function usePlaceNews(
  tools: PagesTools,
  navigation: Pick<NativeStackNavigationProp<PagesParams>, 'push' | 'popTo'>,
) {
  const { words } = tools;
  const held = usePlacesHeld();
  const count = useNewComments(newComments(tools, useQueryClient())).data?.length ?? 0;
  const work = useOwnerWork(tools);
  const items: ExtraItem[] = [
    {
      key: 'new-comments',
      label: count > 0 ? `${words.comments.newTitle} (${count})` : words.comments.newTitle,
      held: null,
      first: true,
      onPress: () => navigation.push('Comments'),
    },
    ...(work.waits
      ? [
          {
            key: 'waiting',
            label: words.ownerWork.waitingTitle,
            held: null,
            first: true,
            // The card is at the top of the spaces, dismissed before or not.
            onPress: () => {
              held.askForWork();
              navigation.popTo('Places');
            },
          },
        ]
      : []),
  ];
  /** What the "…" is called, saying which of the two its dot is for. */
  const labelled = (label: string) =>
    [
      label,
      ...(count > 0 ? [words.comments.newTitle] : []),
      ...(work.waits ? [words.ownerWork.waitingTitle] : []),
    ].join(', ');
  return { items, fresh: count > 0 || work.waits, labelled, work };
}

/** Those entries as iOS's header menu takes them, where there is nothing else in it. */
export const newsSections = (words: Words, items: readonly ExtraItem[]) =>
  placeSections({ words, extra: items, offered: [], kind: 'folder', choose: () => {} });
