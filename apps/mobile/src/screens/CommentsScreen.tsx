import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { titled } from '../trust-checked';
import type { IdentityId, SpaceId, commentOperations } from '@wikistow/client';
import { useMemo, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { authorName, commentMessage, NEW_COMMENTS } from '../comments';
import { isolated, openedName, shown, type Tree } from '../pages';
import { space, themed, useColors } from '../theme';
import { filled, type Words } from '../words';
import { commentTime } from './CommentsSheet';
import { titleTrust, type PagesParams, type PagesTools } from './PagesTab';

type Row = commentOperations.NewComment;

/** What New comments reads: the session's tools, whether the server is there, and a space's tree. */
type Reading = {
  tools: PagesTools;
  live: () => boolean;
  /** The space's tree, as the Pages tab loads it, whose titles and regions the rows go by. */
  treeOf: (spaceId: SpaceId) => Promise<Tree>;
};

/**
 * New comments (decision 8), as the web's sidebar entry and Comments page
 * read them: threads with a comment this person hasn't seen, from
 * someone else, that concern them. Each page's title and region come from
 * its space's tree as the Pages tab loads it.
 */
export function useNewComments({ tools, live, treeOf }: Reading) {
  const { ctx, library, connection } = tools;
  const online = useSyncExternalStore(connection.subscribe, live);
  return useQuery({
    queryKey: NEW_COMMENTS,
    // Its pages' titles, the tree's, only while the phone trusts what it did as it was read (#1463).
    ...titled(
      () => tools.ctx.trust,
      () => library.comments.newComments(ctx, treeOf),
      (rows) => rows.map((row) => ({ ...row, title: '' })),
    ),
    enabled: online,
    retry: false,
  });
}

/** A comment's first line, as its row shows it. */
function firstLine(comment: Row['latest'], words: Words): string {
  const { state } = comment;
  if (state.kind === 'opened') return shown(state.payload.text.trim().split(/\r\n?|\n/)[0] ?? '');
  if (state.kind === 'newer-format') return words.comments.newerFormat;
  if (state.kind === 'unreadable') return words.comments.unreadableComment;
  return words.comments.deleted;
}

/**
 * New comments' row atop the Pages tab, as the web's rail has its
 * Comments: how many threads have something new, which opens the list.
 */
export function NewCommentsRow({ onPress, ...reading }: Reading & { onPress: () => void }) {
  const colors = useColors();
  const styles = useStyles();
  const { words } = reading.tools;
  const { data: rows } = useNewComments(reading);
  const count = rows?.length ?? 0;
  return (
    <Pressable
      testID="new-comments"
      accessibilityRole="button"
      accessibilityLabel={
        count > 0
          ? filled(words.comments.buttonNew, { label: `${words.comments.newTitle} ${count}` })
          : words.comments.newTitle
      }
      onPress={onPress}
      style={({ pressed }) => [styles.entry, pressed && styles.pressed]}
    >
      <Ionicons name="chatbubbles-outline" size={22} color={colors.primary} />
      <Text style={styles.entryName}>{words.comments.newTitle}</Text>
      {count > 0 && (
        <Text style={styles.badge} testID="new-comments-count">
          {count}
        </Text>
      )}
      <Ionicons name="chevron-forward" size={18} color={colors.muted} />
    </Pressable>
  );
}

/**
 * New comments, grouped by space, newest first, as the web's Comments
 * page lists them. Each row opens the page with its thread, in the view of
 * the thread's audience; opening it marks the page's comments seen.
 */
export function CommentsScreen({
  navigation,
  tools,
  live,
  treeOf,
}: NativeStackScreenProps<PagesParams, 'Comments'> & Reading) {
  const colors = useColors();
  const styles = useStyles();
  const { ctx, library, words, connection } = tools;
  const said = words.comments;
  const online = useSyncExternalStore(connection.subscribe, live);
  const query = useNewComments({ tools, live, treeOf });
  const rows = query.data;
  const bySpace = useMemo(() => {
    const groups = new Map<SpaceId, Row[]>();
    for (const row of rows ?? [])
      groups.set(row.spaceId, [...(groups.get(row.spaceId) ?? []), row]);
    return [...groups];
  }, [rows]);
  const authors = useMemo(
    () =>
      [
        ...new Set(
          (rows ?? [])
            .map((row) => library.comments.rules.shownAuthor(row.latest))
            .filter((id): id is IdentityId => id !== null),
        ),
      ].sort(),
    [rows, library],
  );
  const people = useQuery({
    queryKey: ['comment-people', ...authors],
    queryFn: async () =>
      new Map(
        (await library.comments.lookupPeople(ctx, authors)).map((entry) => [
          entry.identity.id,
          entry,
        ]),
      ),
    enabled: authors.length > 0,
  });
  const agents = useQuery({
    queryKey: ['comment-agents', ...authors],
    queryFn: () => library.comments.agentAuthors(ctx, authors),
    enabled: authors.length > 0,
  });
  const nameOf = (id: IdentityId | null) =>
    id === null
      ? said.someone
      : authorName(ctx, id, {
          people: people.data,
          agents: agents.data,
          words,
          naming: library.comments.naming,
          isolated: (name) => isolated(shown(name)),
        });
  const queries = useQueryClient();
  return (
    <ScrollView testID="new-comments-list" contentContainerStyle={styles.list}>
      <Text style={styles.description}>{said.newDescription}</Text>
      {!online && <Text style={styles.note}>{said.needsConnection}</Text>}
      {online && query.isPending && <ActivityIndicator color={colors.primary} />}
      {query.error && <Text style={styles.problem}>{commentMessage(words, query.error)}</Text>}
      {rows?.length === 0 && <Text style={styles.note}>{said.newEmpty}</Text>}
      {bySpace.map(([spaceId, inSpace]) => {
        // A space shared only in part has no name this person can open: its tree's, if any.
        const tree = queries.getQueryData<Tree>(['tree', spaceId]);
        const name = (tree?.space && openedName(tree.space.metadata)) || said.sharedWithYou;
        return (
          <View key={spaceId} style={styles.space}>
            <Text style={styles.spaceName} accessibilityRole="header" numberOfLines={1}>
              {isolated(shown(name))}
            </Text>
            {inSpace.map((row) => (
              <Pressable
                key={row.thread}
                testID={`new-comment-${row.thread}`}
                accessibilityRole="button"
                onPress={() =>
                  navigation.push('Page', {
                    spaceId: row.spaceId,
                    pageId: row.pageId,
                    title: row.title,
                    emoji: null,
                    ...titleTrust(query.data),
                    ...(row.audience === 'draft' && { view: 'draft' as const }),
                    thread: row.thread,
                  })
                }
                style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              >
                <Ionicons name="chatbubble-outline" size={18} color={colors.primary} />
                <View style={styles.grow}>
                  <View style={styles.titleLine}>
                    <Text style={styles.title} numberOfLines={1}>
                      {shown(row.title.trim() || words.pages.untitled)}
                    </Text>
                    {row.count > 1 && (
                      <Text style={styles.small}>
                        {filled(said.newCount, { count: String(row.count) })}
                      </Text>
                    )}
                  </View>
                  <Text style={styles.small} numberOfLines={1}>
                    {nameOf(library.comments.rules.shownAuthor(row.latest))} ·{' '}
                    {commentTime(row.latest.createdAt)}
                    {row.audience === 'draft' && ` · ${said.editors}`}
                  </Text>
                  <Text style={styles.line} numberOfLines={1}>
                    {firstLine(row.latest, words)}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        );
      })}
    </ScrollView>
  );
}

const useStyles = themed((colors) => ({
  list: { padding: space.medium, gap: space.medium },
  description: { fontSize: 15, lineHeight: 21, color: colors.muted },
  note: { fontSize: 15, color: colors.muted },
  problem: { fontSize: 14, color: colors.problem },
  space: { gap: space.small },
  spaceName: { fontSize: 18, fontWeight: '800', color: colors.foreground },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  pressed: { backgroundColor: colors.background },
  grow: { flex: 1, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  title: { flex: 1, fontSize: 16, fontWeight: '700', color: colors.foreground },
  small: { fontSize: 13, color: colors.muted },
  line: { fontSize: 14, color: colors.muted },
  entry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    minHeight: 52,
    paddingHorizontal: space.medium,
    marginBottom: space.small,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  entryName: { flex: 1, fontSize: 16, fontWeight: '600', color: colors.foreground },
  badge: {
    minWidth: 24,
    textAlign: 'center',
    fontSize: 13,
    fontWeight: '700',
    color: colors.onPrimary,
    backgroundColor: colors.primary,
    borderRadius: 12,
    overflow: 'hidden',
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
}));
