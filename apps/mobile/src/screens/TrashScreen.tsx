import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, noAnswer } from '@wikistow/client/api';
import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { isolated } from '../pages';
import { colors, space } from '../theme';
import { doneText, restoreProblem, trashRows, type TrashRow } from '../trash';
import { filled } from '../words';
import { Button, Problem } from './parts';
import {
  live,
  Loaded,
  OfflineNote,
  Refresh,
  useAskingFirst,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { useConfirm } from './WaitingChanges';

type Props = NativeStackScreenProps<PagesParams, 'Trash'> & { tools: PagesTools };

/** What `working` names while the whole trash is being emptied. */
const EMPTY = 'empty';

/** A day as the phone writes one. */
function dayOf(at: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(at);
  } catch {
    return new Date(at).toLocaleDateString();
  }
}

/** The trash this person can read: theirs, online only, as the server keeps it. */
export const trashQuery = (tools: PagesTools) => ({
  queryKey: ['trash'],
  queryFn: () => {
    // Offline the server isn't asked, and nothing is kept: said as unreachable.
    if (!live(tools)) throw new tools.library.NotKept();
    return tools.library.trash.load(tools.ctx);
  },
});

/**
 * A space's trash, from its tree (#1242), as the web's Trash shows it for
 * each space the person owns (protocol section 10): each item with who
 * deleted it and when, and until when it is kept, with **Restore** and
 * **Delete for good**, and **Empty trash** for the whole space. Deleting
 * for good and emptying ask first, in the web's words. Online only, as on
 * the web: offline it says the server can't be reached.
 */
export function TrashScreen({ route, tools }: Props) {
  const { ctx, library, words, server } = tools;
  const { spaceId, title } = route.params;
  const queries = useQueryClient();
  const query = useQuery(trashQuery(tools));
  const [asking, ask] = useAskingFirst(tools.connection);
  const [confirm, confirmed] = useConfirm(words);
  // One action at a time, as the web's buttons wait for each: the item's, or the whole trash's.
  const [working, setWorking] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const rows = useMemo(
    () =>
      query.data
        ? trashRows(query.data, spaceId, words, { days: library.trash.days, day: dayOf })
        : [],
    [query.data, spaceId, words, library],
  );

  const act = async (
    which: string,
    work: () => Promise<string>,
    problemOf: (error: unknown) => string | null = () => null,
  ) => {
    setWorking(which);
    setDone(null);
    setProblem(null);
    try {
      setDone(await work());
    } catch (error) {
      if (error instanceof ApiError && error.code === 'unauthenticated') {
        // The session ended: the phone signs out, and nothing more is asked.
        tools.signedOut();
        return;
      }
      setProblem(
        problemOf(error) ??
          (noAnswer(error) ? filled(words.pages.unreachable, { server }) : words.trash.failed),
      );
    } finally {
      setWorking(null);
    }
    // What it changed, or may have, its answer lost: the trash, and the tree
    // a restore puts it back in, which the phone keeps afresh.
    await Promise.all([
      queries.invalidateQueries({ queryKey: ['trash'] }),
      queries.invalidateQueries({ queryKey: ['tree', spaceId] }),
    ]);
    tools.keepSpace(spaceId);
  };

  const restore = (row: TrashRow) =>
    void act(
      row.trashId,
      async () => {
        await library.trash.restore(ctx, row.trashId);
        return doneText(words, 'restored', row);
      },
      (error) => restoreProblem(error, query.data ?? [], words),
    );

  const purge = async (row: TrashRow) => {
    const title = row.named
      ? filled(words.trash.purgeTitle, { name: isolated(row.name) })
      : words.trash.purgeTitleUntitled;
    if (!(await confirmed(title, words.trash.purgeBody, words.trash.deleteForGood))) return;
    await act(row.trashId, async () => {
      await library.trash.purge(ctx, row.trashId);
      return doneText(words, 'purged', row);
    });
  };

  const empty = async () => {
    const question = filled(words.trash.emptySpaceTitle, { name: isolated(title) });
    if (!(await confirmed(question, words.trash.emptyBody, words.trash.deleteForGood))) return;
    await act(EMPTY, async () => {
      await library.trash.empty(ctx, spaceId);
      return words.trash.emptied;
    });
  };

  return (
    <>
      {confirm}
      <Loaded query={query}>
        {() => (
          <ScrollView
            testID="trash"
            contentInsetAdjustmentBehavior="automatic"
            contentContainerStyle={styles.list}
            refreshControl={
              <Refresh
                refreshing={query.isRefetching || asking}
                refresh={() => void ask(() => void query.refetch())}
              />
            }
          >
            <OfflineNote />
            <Text style={styles.description}>
              {filled(words.trash.kept, { days: String(library.trash.days) })}
            </Text>
            {problem && <Problem>{problem}</Problem>}
            {done && (
              <Text testID="trash-done" style={styles.done} accessibilityLiveRegion="polite">
                {done}
              </Text>
            )}
            {rows.length === 0 ? (
              <Text style={styles.empty}>{words.trash.isEmpty}</Text>
            ) : (
              <Button
                testID="trash-empty"
                quiet
                busy={working === EMPTY}
                disabled={working !== null}
                label={words.trash.empty}
                onPress={() => void empty()}
              />
            )}
            {rows.map((row) => (
              <View key={row.trashId} style={styles.row} testID={`trash-${row.trashId}`}>
                <View style={styles.head}>
                  <View style={styles.icon}>
                    {row.emoji ? (
                      <Text style={styles.emoji}>{row.emoji}</Text>
                    ) : (
                      <Ionicons
                        name={row.kind === 'folder' ? 'folder-outline' : 'document-text-outline'}
                        size={20}
                        color={colors.muted}
                      />
                    )}
                  </View>
                  <View style={styles.grow}>
                    <Text style={styles.name} numberOfLines={2}>
                      {row.name}
                    </Text>
                    <Text style={styles.detail}>{row.detail}</Text>
                  </View>
                </View>
                <View style={styles.actions}>
                  <Button
                    testID={`trash-restore-${row.trashId}`}
                    quiet
                    disabled={working !== null}
                    label={words.trash.restore}
                    onPress={() => restore(row)}
                  />
                  <Button
                    testID={`trash-purge-${row.trashId}`}
                    quiet
                    busy={working === row.trashId}
                    disabled={working !== null}
                    label={words.trash.deleteForGood}
                    onPress={() => void purge(row)}
                  />
                </View>
              </View>
            ))}
          </ScrollView>
        )}
      </Loaded>
    </>
  );
}

const styles = StyleSheet.create({
  list: { padding: space.medium, gap: space.small },
  description: { fontSize: 15, lineHeight: 21, color: colors.muted, marginBottom: space.small },
  done: { fontSize: 15, color: colors.foreground },
  empty: { fontSize: 15, color: colors.muted, textAlign: 'center', padding: space.large },
  row: {
    gap: space.small,
    padding: space.medium,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.medium },
  icon: { width: 28, alignItems: 'center' },
  emoji: { fontSize: 20 },
  grow: { flex: 1 },
  name: { fontSize: 16, fontWeight: '600', color: colors.foreground },
  detail: { fontSize: 13, color: colors.muted },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
});
