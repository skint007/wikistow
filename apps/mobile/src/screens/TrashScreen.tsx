import { ownerWorkChanged } from './PendingOwnerWork';
import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ClientContext } from '@wikistow/client';
import { ApiError, noAnswer } from '@wikistow/client/api';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { isolated, placeName, type Tree } from '../pages';
import { space, themed, useColors } from '../theme';
import { doneText, refusalText, trashRows, type TrashRow } from '../trash';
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
import { useTrustNow } from './trust-now';
import { titled } from '../trust-checked';

type Props = NativeStackScreenProps<PagesParams, 'Trash'> & { tools: PagesTools };

/** What runs: an item's Restore or Delete for good, or Empty trash. */
type Working =
  | { action: 'restore' | 'purge'; trashId: string }
  | { action: 'empty'; spaceId: string };

/**
 * What runs in each session's trash, whichever screen began it: one at a
 * time, so a screen opened again while a restore still goes can't empty
 * the trash under it, nor start another.
 */
const running = new WeakMap<ClientContext, Working>();
const heard = new Set<() => void>();
const hear = (listener: () => void) => {
  heard.add(listener);
  return () => void heard.delete(listener);
};
/**
 * Run `work` in the session's trash as its one action now, as an Undo of
 * a delete does (#1241), so Empty never runs under a restore still going.
 * False, without running it, while another runs.
 */
export async function inTrash(ctx: ClientContext, work: () => Promise<void>): Promise<boolean> {
  if (running.has(ctx)) return false;
  setRunning(ctx, { action: 'restore', trashId: '' });
  try {
    await work();
    return true;
  } finally {
    setRunning(ctx, null);
  }
}

const setRunning = (ctx: ClientContext, working: Working | null) => {
  if (working) running.set(ctx, working);
  else running.delete(ctx);
  for (const listener of heard) listener();
};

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
  // Its pages' titles only while the phone trusts what it did as it was read (#1463).
  ...titled(
    () => tools.ctx.trust,
    async () => {
      // Offline the server isn't asked, and nothing is kept: said as unreachable.
      if (!live(tools)) throw new tools.library.NotKept();
      return tools.library.trash.load(tools.ctx);
    },
    (entries) =>
      entries.map((entry) =>
        entry.kind === 'page' ? { ...entry, title: null, emoji: null } : entry,
      ),
  ),
});

/**
 * A space's trash, from its tree (#1242), as the web's Trash shows it for
 * each space the person owns (protocol section 10): each item with who
 * deleted it and when, and until when it is kept, with **Restore** and
 * **Delete for good**, and **Empty trash** for the whole space. Deleting
 * for good and emptying ask first, in the web's words. Online only, as on
 * the web: offline it says the server can't be reached. It loads again
 * when the space's tree changes, as when another owner deletes something.
 */
export function TrashScreen({ route, tools }: Props) {
  const colors = useColors();
  const styles = useStyles();
  const { ctx, library, words, server } = tools;
  const { spaceId, title } = route.params;
  const queries = useQueryClient();
  const query = useQuery(trashQuery(tools));
  const unnamed = {
    space: words.pages.space,
    folder: words.pages.unreadableFolder,
    page: words.pages.untitled,
  };
  const [asking, ask] = useAskingFirst(tools.connection);
  const [confirm, confirmed, unasked] = useConfirm(words);
  // One action at a time in the session, as the web's buttons wait for each.
  const working = useSyncExternalStore(hear, () => running.get(ctx) ?? null);
  const [done, setDone] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // As whom the phone trusts narrows, the trash loses its pages' titles
  // till it loads again (`titled`), and what names an item by a title
  // checked before goes: an open question, and what was done (#1463).
  const trustNow = useTrustNow(ctx);
  useEffect(() => {
    unasked();
    setDone(null);
  }, [trustNow, unasked]);
  const rowsOf = (entries: Parameters<typeof trashRows>[0]) =>
    trashRows(entries, spaceId, words, { days: library.trash.days, day: dayOf });
  const rows = useMemo(
    () =>
      query.data
        ? trashRows(query.data, spaceId, words, { days: library.trash.days, day: dayOf })
        : [],
    [query.data, spaceId, words, library],
  );

  const act = async (which: Working, work: () => Promise<string>) => {
    // Another still runs, begun here or on a screen since left.
    if (running.has(ctx)) return;
    setDone(null);
    // Offline since the question was asked: nothing is sent, as the screen
    // says the server can't be reached.
    if (!live(tools)) {
      setProblem(filled(words.pages.unreachable, { server }));
      return;
    }
    setRunning(ctx, which);
    setProblem(null);
    const trustAt = ctx.trust.narrowed;
    try {
      const said = await work();
      // Not by a title checked before a narrowing meanwhile.
      setDone(ctx.trust.narrowed === trustAt ? said : null);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'unauthenticated') {
        // The session ended: the phone signs out, and nothing more is asked.
        tools.signedOut();
        return;
      }
      setProblem(
        refusalText(error, query.data ?? [], words) ??
          (noAnswer(error) ? filled(words.pages.unreachable, { server }) : words.trash.failed),
      );
    } finally {
      setRunning(ctx, null);
    }
    // What it changed, or may have, its answer lost: the trash, and the tree
    // a restore puts it back in, which the phone keeps afresh.
    await Promise.all([
      queries.invalidateQueries({ queryKey: ['trash'] }),
      queries.invalidateQueries({ queryKey: ['tree', spaceId] }),
      // A folder put back can be one left to finish, or to give access in (#1262).
      ownerWorkChanged(queries),
    ]);
    tools.keepSpace(spaceId);
  };

  const restore = (row: TrashRow) =>
    void act({ action: 'restore', trashId: row.trashId }, async () => {
      await library.trash.restore(ctx, row.trashId);
      return doneText(words, 'restored', row);
    });

  const purge = async (row: TrashRow) => {
    const title = row.named
      ? filled(words.trash.purgeTitle, { name: isolated(row.name) })
      : words.trash.purgeTitleUntitled;
    if (!(await confirmed(title, words.trash.purgeBody, words.trash.deleteForGood))) return;
    await act({ action: 'purge', trashId: row.trashId }, async () => {
      await library.trash.purge(ctx, row.trashId);
      return doneText(words, 'purged', row);
    });
  };

  const empty = async () => {
    // What the list shows as it asks, however it loads again meanwhile:
    // nothing deleted since goes with it (#1288).
    const trashIds = rows.map((row) => row.trashId);
    // The space as its tree names it now, as another owner may have renamed it.
    const tree = queries.getQueryData<Tree>(['tree', spaceId]);
    const name = (tree && placeName(tree, null, unnamed)) ?? title;
    const question = filled(words.trash.emptySpaceTitle, { name: isolated(name) });
    if (!(await confirmed(question, words.trash.emptyBody, words.trash.deleteForGood))) return;
    await act({ action: 'empty', spaceId }, async () => {
      const removed = await library.trash.empty(ctx, trashIds);
      // None, as when another owner restored them meanwhile.
      return removed === 0 ? words.trash.notFound : words.trash.emptied;
    });
  };
  const busy = (action: Working['action'], trashId?: string) =>
    working?.action === action &&
    (working.action === 'empty'
      ? working.spaceId === spaceId
      : trashId !== undefined && working.trashId === trashId);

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
                busy={busy('empty')}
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
                    busy={busy('restore', row.trashId)}
                    disabled={working !== null}
                    label={words.trash.restore}
                    onPress={() => restore(row)}
                  />
                  <Button
                    testID={`trash-purge-${row.trashId}`}
                    quiet
                    busy={busy('purge', row.trashId)}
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

const useStyles = themed((colors) => ({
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
}));
