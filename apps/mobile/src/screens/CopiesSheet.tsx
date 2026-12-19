import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { Located } from '@wikistow/client/copy-places';
import type { ClientContext } from '@wikistow/client';
import type { PageId, SpaceId } from '@wikistow/contracts';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { isolated, shown as shownName, type PagesLibrary } from '../pages';
import {
  copiesRefused,
  endMessage,
  holdingsOf,
  listedCopies,
  placesOf,
  readsAs,
  type ListedCopy,
} from '../publish-elsewhere';
import { space, themed } from '../theme';
import { filled, type Words } from '../words';
import { Problem } from './parts';
import { copiesKey } from './PublishElsewhereSheet';
import { Sheet, useSheetStyles, SmallButton, useMounted, type SheetProps } from './sheet-parts';

type Page = { spaceId: SpaceId; pageId: PageId };

/**
 * The page's copies in other spaces (`publishedCopies`), for someone who can
 * publish it, without the pending ones nobody sees. It opens every
 * destination's tree, so it loads when the page or a sheet showing it
 * opens, or this person publishes elsewhere or ends a copy, and not when
 * the app comes back to the front.
 */
export const copiesQuery = (ctx: ClientContext, library: PagesLibrary, page: Page) => ({
  queryKey: copiesKey(page),
  queryFn: async () => listedCopies(await library.publication.publishedCopies(ctx, page)),
  retry: false,
  refetchOnWindowFocus: false,
});

/**
 * Where each copy is (`placesOf`), or null until it can be said. Only a
 * space whose name the person can't read needs their spaces and shared
 * folders, so only then are those loaded. Should either fail, the places
 * are named without it.
 */
export function usePlaces(
  ctx: ClientContext,
  library: PagesLibrary,
  words: Words,
  copies: readonly ListedCopy[],
): Map<SpaceId, Located> | null {
  const needed = copies.some((published) => published.spaceName === null);
  const spaces = useQuery({
    queryKey: ['copy-places-spaces'],
    queryFn: () => library.loadSpaces(ctx),
    enabled: needed,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const shared = useQuery({
    queryKey: ['copy-places-shared'],
    queryFn: () => library.sharedWithMe(ctx),
    enabled: needed,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (spaces.isLoading || shared.isLoading) return null;
  return placesOf(words, copies, holdingsOf(spaces.data, shared.data));
}

/** Drop the copy in `spaceId` from the listed copies at once, answering how many are left. */
const dropListed = (queries: QueryClient, page: Page, spaceId: SpaceId): number =>
  queries.setQueryData<ListedCopy[]>(copiesKey(page), (listed) =>
    listed?.filter((other) => other.spaceId !== spaceId),
  )?.length ?? 0;

/**
 * **Published in other spaces**, as the web's dialog (`published-copies.tsx`,
 * protocol section 13): where the page is published, each with Open it
 * there for a copy the person can publish at, and End this copy…, which
 * asks first: the copy stays there as a page of its own, which this page no
 * longer updates. The list loads again as the sheet opens, since ending goes
 * by space, whatever copy is there by then, and a copy is ended only once
 * it has. It needs the server.
 */
export function CopiesSheet({ tools, navigation, page, live, onClose, reload, title }: SheetProps) {
  const sheetStyles = useSheetStyles();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const said = words.pageCopies;
  const queries = useQueryClient();
  const query = copiesQuery(ctx, library, page);
  const listed = useQuery(query);
  // Loaded again as it opens, and only then.
  const [opening] = useState(() => query.queryKey);
  useEffect(() => {
    void queries.invalidateQueries({ queryKey: opening });
  }, [queries, opening]);
  const refused = listed.isError && copiesRefused(listed.error);
  const unknown = listed.isError && !refused;
  const checking = listed.isFetching;
  const copies = listed.data ?? [];
  const places = usePlaces(ctx, library, words, copies);
  const [told, setSaid] = useState<string | null>(null);
  const [ending, setEnding] = useState<SpaceId | null>(null);
  // Refused, this person can no longer publish the page: the page loads again.
  useEffect(() => {
    if (refused) reload();
  }, [refused, reload]);

  const endedText = (where: string, ended: boolean, left: number) =>
    `${filled(ended ? said.ended : said.alreadyEnded, { where })} ${
      left === 0 ? said.noneLeft : filled(said.othersLeft, { n: String(left) })
    }`;

  return (
    <Sheet
      title={filled(said.copiesTitle, { name: isolated(shownName(title || words.pages.untitled)) })}
      close={words.pageLinks.close}
      onClose={onClose}
      held={ending !== null}
      testID="copies-sheet"
    >
      <Text style={sheetStyles.note}>{said.copiesDescription}</Text>
      {(told || refused) && (
        <Text style={sheetStyles.strong} accessibilityLiveRegion="polite" testID="copies-said">
          {refused ? said.copiesRefused : told}
        </Text>
      )}
      {unknown && (
        <View style={styles.row}>
          <Problem>{said.unknown}</Problem>
          <SmallButton
            testID="copies-retry"
            label={said.tryAgain}
            onPress={() =>
              void listed.refetch().then((result) => {
                if (result.isSuccess) setSaid(said.checkedAgain);
                else if (!copiesRefused(result.error)) setSaid(said.stillFailed);
              })
            }
          />
        </View>
      )}
      {checking && !unknown && places !== null && copies.length > 0 && (
        <Text style={sheetStyles.note}>{said.checking}</Text>
      )}
      {refused ? null : places === null || (listed.isPending && !listed.isError) ? (
        <Text style={sheetStyles.note}>{said.loading}</Text>
      ) : copies.length === 0 ? (
        !unknown && <Text style={sheetStyles.note}>{said.none}</Text>
      ) : (
        copies.map((published) => {
          const place = places.get(published.spaceId) ?? { steps: [], inSentence: '' };
          return (
            <CopyItem
              key={published.spaceId}
              tools={tools}
              page={page}
              published={published}
              place={place}
              canEnd={!unknown}
              // Not while an End runs here, whose outcome must be seen.
              canOpen={ending === null}
              // One End at a time, each on the list as it is now.
              current={!unknown && !checking && ending === null && live()}
              onEnding={(going) => setEnding(going ? published.spaceId : null)}
              onOpen={() => {
                if (published.copy.state !== 'live') return;
                onClose();
                navigation.push('Page', {
                  spaceId: published.spaceId,
                  pageId: published.copy.pageId,
                  title: '',
                  emoji: null,
                });
              }}
              onEnded={(ended) => {
                const left = dropListed(queries, page, published.spaceId);
                setSaid(endedText(place.inSentence, ended, left));
              }}
              // The page and its copies (`PageSheets`'s `reload`), once.
              onSettled={reload}
            />
          );
        })
      )}
    </Sheet>
  );
}

function CopyItem({
  tools,
  page,
  published,
  place,
  canEnd,
  canOpen,
  current,
  onEnding,
  onOpen,
  onEnded,
  onSettled,
}: Pick<SheetProps, 'tools' | 'page'> & {
  published: ListedCopy;
  place: Located;
  /** Whether End is offered: not while the list couldn't load. */
  canEnd: boolean;
  canOpen: boolean;
  /** Whether the list is as it is now, so End may go ahead. */
  current: boolean;
  onEnding: (going: boolean) => void;
  onOpen: () => void;
  /** After End, whether there was a copy there to end. */
  onEnded: (ended: boolean) => void;
  onSettled: () => void;
}) {
  const sheetStyles = useSheetStyles();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const said = words.pageCopies;
  const mounted = useMounted();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const where = place.inSentence;
  const end = () => {
    if (busy || !current) return;
    setBusy(true);
    setError(null);
    onEnding(true);
    void library.publication
      .endPublication(ctx, { source: page, spaceId: published.spaceId })
      // Gone at once, even if the list doesn't load again.
      .then((ended) => onEnded(ended))
      .catch((caught: unknown) => {
        if (mounted.current) setError(endMessage(words, caught));
      })
      .finally(() => {
        onEnding(false);
        // Listed as it is now, whether or not it went through.
        onSettled();
        if (mounted.current) setBusy(false);
      });
  };
  return (
    <View style={styles.item} testID={`copy-${published.spaceId}`}>
      <Text style={sheetStyles.strong}>{readsAs(place.steps)}</Text>
      <Text style={sheetStyles.note}>
        {published.copy.state === 'live' ? said.aboutLive : said.aboutBlocked}
      </Text>
      {confirming && <Text style={sheetStyles.text}>{said.confirmEnd}</Text>}
      {error && <Problem>{error}</Problem>}
      <View style={styles.row}>
        {confirming ? (
          <>
            <SmallButton
              testID={`copy-end-it-${published.spaceId}`}
              label={busy ? said.ending : said.endIt}
              disabled={busy || !current}
              onPress={end}
            />
            <SmallButton
              testID={`copy-keep-${published.spaceId}`}
              label={said.keepIt}
              disabled={busy}
              onPress={() => setConfirming(false)}
            />
          </>
        ) : (
          <>
            {published.copy.state === 'live' && canOpen && (
              <SmallButton
                testID={`copy-open-${published.spaceId}`}
                label={said.open}
                accessibilityLabel={filled(said.openLabel, { where })}
                onPress={onOpen}
              />
            )}
            {canEnd && (
              <SmallButton
                testID={`copy-end-${published.spaceId}`}
                label={said.end}
                accessibilityLabel={filled(said.endLabel, { where })}
                onPress={() => setConfirming(true)}
              />
            )}
          </>
        )}
      </View>
    </View>
  );
}

const useStyles = themed((colors) => ({
  item: {
    gap: space.small,
    padding: space.small + 4,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space.small },
}));
