import type { queueOperations } from '@wikistow/client';
import { useEffect, useState } from 'react';
import { Alert, Share, StyleSheet, Text, View } from 'react-native';
import { shown } from '../pages';
import { colors, space } from '../theme';
import type { Words } from '../words';
import { Button } from './parts';
import type { PagesTools } from './PagesTab';

type QueueFailure = queueOperations.QueueFailure;
type QueuedPage = queueOperations.QueuedPage;

/** Why a change waiting on this phone stopped, in the person's words. */
export const failureText = (words: Words, failure: QueueFailure | null): string =>
  failure?.kind === 'conflict'
    ? words.edit.changedWhileAway
    : failure?.kind === 'gone'
      ? words.edit.goneWhileAway
      : `${words.edit.notSent} ${failure?.kind === 'refused' ? failure.message : ''}`.trim();

/**
 * The changes made on this phone that wait to be sent, under You, as the
 * web's offline note lists them: each page's title, and why it stopped if
 * it did, with **Copy text**; one that stopped also has **Discard**, and
 * **Try again** unless someone else saved first (refused, or gone, as a page
 * restored since). One still waiting may be on its way, so it isn't dropped.
 * Reached whatever became of the page, as when it was deleted or this
 * person lost access to it while offline: the phone holds the only copy,
 * and only here can it be kept or dropped. Shown only while one waits.
 */
export function WaitingChanges({ tools }: { tools: PagesTools }) {
  const { ctx, words, library } = tools;
  const queue = ctx.keptContent?.queue ?? null;
  const [entries, setEntries] = useState<QueuedPage[]>([]);
  useEffect(() => {
    if (!queue) return;
    let gone = false;
    const load = () =>
      void queue
        .entries()
        .then((all) => {
          if (gone) return;
          setEntries(all.filter((entry): entry is QueuedPage => entry.kind === 'page'));
        })
        .catch(() => {});
    load();
    const stop = queue.subscribe(load);
    return () => {
      gone = true;
      stop();
    };
  }, [queue]);
  if (!queue || entries.length === 0) return null;
  const discard = (entry: QueuedPage) =>
    Alert.alert(words.edit.discard, failureText(words, entry.failure), [
      { text: words.edit.cancel, style: 'cancel' },
      {
        text: words.edit.discard,
        style: 'destructive',
        // Only the version shown: one saved into since stays, to be looked at again.
        onPress: () =>
          void queue
            .discard({ kind: 'page', id: entry.id }, { version: entry.version })
            .catch(() => Alert.alert(words.edit.notSaved)),
      },
    ]);
  return (
    <View style={styles.card} testID="changes-here">
      <Text style={styles.label}>{words.edit.changesHere}</Text>
      {entries.map((entry) => (
        <View key={entry.id} style={styles.change} testID={`change-${entry.id}`}>
          <Text style={styles.title}>{shown(entry.payload.title) || words.pages.untitled}</Text>
          <Text style={entry.failure ? styles.stopped : styles.detail}>
            {entry.failure ? failureText(words, entry.failure) : words.edit.notSentYet}
          </Text>
          <View style={styles.actions}>
            {/* Tried again where it may go now: refused, or gone, as a page restored since. */}
            {(entry.failure?.kind === 'refused' || entry.failure?.kind === 'gone') && (
              <Button
                label={words.edit.tryAgain}
                quiet
                onPress={() => void queue.retry({ kind: 'page', id: entry.id }).catch(() => {})}
              />
            )}
            <Button
              label={words.edit.copyText}
              quiet
              onPress={() =>
                void Share.share({ message: library.changeText(entry.payload) }).catch(() => {})
              }
            />
            {/* Only one that stopped, which nothing is sending: one that waits may be on its way. */}
            {entry.failure && (
              <Button label={words.edit.discard} quiet onPress={() => discard(entry)} />
            )}
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.medium,
    gap: space.medium,
  },
  label: { fontSize: 13, fontWeight: '600', color: colors.muted },
  change: { gap: 2 },
  title: { fontSize: 15, fontWeight: '600', color: colors.foreground },
  detail: { fontSize: 13, color: colors.muted },
  stopped: { fontSize: 13, color: colors.problem },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
});
