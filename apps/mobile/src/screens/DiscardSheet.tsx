import { useQuery } from '@tanstack/react-query';
import { useId, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { doneOn, onRunning, runningChanges, runningOn, startOn } from '../page-running';
import { isolated, shown as shownName } from '../pages';
import { byOthers, discardChanges, discardMessage } from '../restoring';
import { filled } from '../words';
import { Button, Problem } from './parts';
import { Sheet, useSheetStyles, useMounted, type SheetProps } from './sheet-parts';

/**
 * **Discard changes** (#945), as the web's dialog (`discard-dialog.tsx`):
 * a sheet that opens at once, bound to its page (`usePageSheet`), and
 * describes inside itself which version comes back and whose changes go,
 * others named, and that History can't bring them back. Discard makes the
 * publication described the draft again, refused if the page changed
 * since, or anyone else is in its live session (`discardChanges`).
 */
export function DiscardSheet({ tools, page, opened, live, onClose, reload }: SheetProps) {
  const sheetStyles = useSheetStyles();
  const { ctx, library, words } = tools;
  const said = words.pageDiscard;
  const restoring = library.restoring;
  // Described afresh for each sheet, and let go once it closes: what it
  // says is what Discard goes by. Once described, never again while it is
  // open, as when the app comes back and every query loads again: a newer
  // draft is refused as changed meanwhile, never discarded unseen.
  const id = useId();
  const described = useQuery({
    queryKey: ['discard', page.spaceId, page.pageId, id],
    queryFn: () => restoring.describeDiscard(ctx, page),
    enabled: (query) => query.state.data === undefined,
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const shown = described.data;
  const others = shown
    ? byOthers(words, shown, (who) => {
        const name = restoring.contactName(ctx, who);
        return name ? isolated(shownName(name)) : null;
      })
    : null;
  // Why it can't go now, as the web's hint says (`availability('restore')`).
  const waits = !live()
    ? words.pagePublish.needsConnection
    : opened?.waiting
      ? words.pagePublish.sendsFirst
      : null;
  useSyncExternalStore(onRunning, runningChanges);
  const running = runningOn(ctx, page.pageId);
  const mounted = useMounted();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const discard = () => {
    if (!shown || shown.newerFormat) return;
    // One action at a time on the page, across its screens (`page-running.ts`).
    if (!startOn(ctx, page.pageId, 'discard')) return;
    setBusy(true);
    setError(null);
    void discardChanges(
      ctx,
      restoring,
      page,
      shown,
      {
        connection: tools.connection,
        live,
        // Read strictly: one that can't be read for now stops it.
        waiting: async () =>
          ((await ctx.keptContent?.queue.waitingNow(page.pageId)) ?? []).length > 0,
        stillOpen: () => {
          if (!mounted.current) throw new restoring.RestoreStopped('Discard closed');
        },
      },
      words,
    )
      .then(() => {
        if (mounted.current) onClose();
      })
      .catch((caught: unknown) => {
        if (mounted.current) setError(discardMessage(words, restoring, caught));
      })
      .finally(() => {
        doneOn(ctx, page.pageId);
        reload();
        if (mounted.current) setBusy(false);
      });
  };

  const ready = !!shown && !shown.newerFormat;
  return (
    <Sheet
      title={said.title}
      onClose={onClose}
      held={busy}
      testID="discard-sheet"
      footer={
        <>
          {/* Above the choices, so a failure shows however long the sheet's text. */}
          {error && (
            <View style={styles.outcome}>
              <Problem>{error}</Problem>
            </View>
          )}
          <Button
            testID="discard-cancel"
            label={said.cancel}
            quiet
            disabled={busy}
            onPress={onClose}
          />
          <Button
            testID="discard-confirm"
            label={busy ? said.discarding : said.button}
            busy={busy}
            disabled={!ready || waits !== null || (running !== null && running !== 'discard')}
            onPress={discard}
          />
        </>
      }
    >
      <Text style={sheetStyles.text} testID="discard-description">
        {shown ? filled(said.description, { n: String(shown.version) }) : said.checking}
      </Text>
      {described.isError && <Problem>{discardMessage(words, restoring, described.error)}</Problem>}
      {described.isSuccess && shown === null && (
        <Text style={sheetStyles.note}>{said.nothing}</Text>
      )}
      {others && <Text style={sheetStyles.strong}>{others}</Text>}
      {shown?.newerFormat && <Text style={sheetStyles.strong}>{said.newerFormat}</Text>}
      {shown && !shown.writers.complete && (
        <Text style={sheetStyles.text}>{said.unknownWriters}</Text>
      )}
      {waits && <Text style={sheetStyles.strong}>{waits}</Text>}
      {shown && (
        <Text style={sheetStyles.boxed} accessibilityRole="text">
          {said.noWayBack}
        </Text>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({ outcome: { width: '100%' } });
