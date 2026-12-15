import { useQuery } from '@tanstack/react-query';
import type { RevisionId } from '@wikistow/contracts';
import { useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { doneOn, onRunning, runningChanges, runningOn, startOn } from '../page-running';
import { isolated, shown as shownName } from '../pages';
import { readsAs } from '../publish-elsewhere';
import { NeedsConnection, PublishFirst, unpublishMessage } from '../publishing';
import { themed } from '../theme';
import { filled } from '../words';
import { copiesQuery, usePlaces } from './CopiesSheet';
import { Button, Problem } from './parts';
import { Sheet, useSheetStyles, useMounted, type SheetProps } from './sheet-parts';

const NONE: never[] = [];

/**
 * **Unpublish…** (protocol section 11), as the web's dialog
 * (`unpublish-dialog.tsx`), for someone who can publish the page: readers
 * lose it and its history, but not what they already have. Its copies in
 * other spaces are other pages, which stay as they are (section 13), and
 * the sheet lists them. The publication seen as the sheet opened is the
 * one unpublished: one published or unpublished since, or a change of who
 * can read it, is refused. It needs the server, and waits for a Publish of
 * this phone's still to go, which would publish the page again after it.
 */
export function UnpublishSheet({ tools, page, opened, live, onClose, reload, title }: SheetProps) {
  const sheetStyles = useSheetStyles();
  const styles = useStyles();
  const { ctx, library, words } = tools;
  const said = words.pagePublish;
  const copiesSaid = words.pageCopies;
  // What was seen as the sheet opened: anything newer is refused.
  const [seen] = useState(() =>
    opened?.heads.publishedHead
      ? {
          // The server's head, which is its revision ID.
          publishedHead: opened.heads.publishedHead as RevisionId,
          permissionVersion: opened.info.permissionVersion,
          // A copy of another page has no draft here (section 13).
          copy: opened.info.heads.draftHead === null,
        }
      : null,
  );
  // Who can unpublish a page can learn where it is published.
  // Checked afresh as the sheet opens, never the menu's list from before:
  // a copy made elsewhere since would go unmentioned.
  const listed = useQuery({ ...copiesQuery(ctx, library, page), refetchOnMount: 'always' });
  const copies = listed.isError ? null : listed.data;
  const places = usePlaces(ctx, library, words, copies ?? NONE);
  useSyncExternalStore(onRunning, runningChanges);
  const running = runningOn(ctx, page.pageId);
  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unpublish = () => {
    if (busy || !seen) return;
    // One action at a time on the page, across its screens (`page-running.ts`).
    if (!startOn(ctx, page.pageId, 'unpublish')) return;
    setBusy(true);
    setError(null);
    void (async () => {
      if (!live()) throw new NeedsConnection();
      // A Publish gone into the queue meanwhile would publish it again after.
      const queued = (await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? [];
      if (queued.some((entry) => entry.kind === 'publish' && entry.failure === null))
        throw new PublishFirst();
      await library.unpublishPage(ctx, page, {
        publishedHead: seen.publishedHead,
        permissionVersion: seen.permissionVersion,
      });
      if (mounted.current) onClose();
    })()
      .catch((caught: unknown) => {
        if (mounted.current) setError(unpublishMessage(words, caught));
      })
      .finally(() => {
        doneOn(ctx, page.pageId);
        reload();
        if (mounted.current) setBusy(false);
      });
  };

  return (
    <Sheet
      title={filled(said.unpublishTitle, {
        name: isolated(shownName(title || words.pages.untitled)),
      })}
      onClose={onClose}
      held={busy}
      testID="unpublish-sheet"
      footer={
        <>
          {error && (
            <View style={styles.outcome}>
              <Problem>{error}</Problem>
            </View>
          )}
          <Button
            testID="unpublish-cancel"
            label={said.unpublishCancel}
            quiet
            disabled={busy}
            onPress={onClose}
          />
          <Button
            testID="unpublish-confirm"
            label={said.unpublishButton}
            busy={busy}
            disabled={!seen || (running !== null && running !== 'unpublish')}
            onPress={unpublish}
          />
        </>
      }
    >
      <Text style={sheetStyles.text}>{said.unpublishDescription}</Text>
      <Text style={sheetStyles.boxed}>{said.unpublishNoRecall}</Text>
      {listed.isFetching || (places === null && copies !== null) ? (
        <Text style={sheetStyles.note}>{copiesSaid.unpublishChecking}</Text>
      ) : (
        copies === null && <Text style={sheetStyles.note}>{copiesSaid.unpublishCheckFailed}</Text>
      )}
      {copies && places && copies.length > 0 && (
        <View style={styles.copies} testID="unpublish-copies">
          <Text style={sheetStyles.strong}>{copiesSaid.unpublishPublishedIn}</Text>
          {copies.map((published) => {
            const place = readsAs(places.get(published.spaceId)?.steps ?? []);
            return (
              <Text key={published.spaceId} style={sheetStyles.text}>
                {`• ${
                  published.copy.state === 'blocked'
                    ? filled(copiesSaid.unpublishBlocked, { place })
                    : place
                }`}
              </Text>
            );
          })}
          <Text style={styles.small}>{copiesSaid.unpublishCopiesNote}</Text>
        </View>
      )}
      <Text style={sheetStyles.note}>
        {seen?.copy ? said.unpublishKeepCopy : said.unpublishKeepPage}
      </Text>
    </Sheet>
  );
}

const useStyles = themed((colors) => ({
  outcome: { width: '100%' },
  copies: { gap: 6 },
  small: { fontSize: 13, color: colors.muted },
}));
