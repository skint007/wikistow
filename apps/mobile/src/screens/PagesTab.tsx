import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { ClientContext } from '@wikistow/client';
import { ApiError, noAnswer } from '@wikistow/client/api';
import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import { createContext, use, useEffect, useMemo, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  type RefreshControlProps,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  nodeRows,
  pageAddress,
  placeName,
  sharedRows,
  spaceRows,
  type NodeRow,
  type PagesLibrary,
  type PlaceRow,
  type Unnamed,
} from '../pages';
import { colors, space } from '../theme';
import { filled, type Words } from '../words';
import { Button, Problem } from './parts';

/** What every screen of the tab reads: the open session, and how to reach the server and the browser. */
export type PagesTools = {
  ctx: ClientContext;
  library: PagesLibrary;
  words: Words;
  server: string;
  openInBrowser: (url: string) => Promise<void>;
  /** The server no longer knows the session. */
  signedOut: () => void;
};

const Tools = createContext<PagesTools | null>(null);

function useTools(): PagesTools {
  const tools = use(Tools);
  if (!tools) throw new Error('The Pages tab is drawn outside its tools');
  return tools;
}

export type PagesParams = {
  Places: undefined;
  Tree: { spaceId: SpaceId; folderId: FolderId | null; title: string };
  Page: { spaceId: SpaceId; pageId: PageId; title: string; emoji: string | null };
};

const Stack = createNativeStackNavigator<PagesParams>();

/** The Pages tab: the spaces and what's shared, then a space's or folder's tree, then a page. */
export function PagesTab({ tools }: { tools: PagesTools }) {
  return (
    <Tools value={tools}>
      <Stack.Navigator
        screenOptions={{
          headerTintColor: colors.primary,
          headerTitleStyle: { color: colors.foreground },
          headerStyle: { backgroundColor: colors.background },
          contentStyle: { backgroundColor: colors.background },
          headerShadowVisible: false,
        }}
      >
        <Stack.Screen
          name="Places"
          component={PlacesScreen}
          options={{ title: tools.words.pages.tab }}
        />
        <Stack.Screen
          name="Tree"
          component={TreeScreen}
          options={({ route }) => ({ title: route.params.title })}
        />
        <Stack.Screen
          name="Page"
          component={PageScreen}
          options={({ route }) => ({ title: route.params.title })}
        />
      </Stack.Navigator>
    </Tools>
  );
}

/** Why a list didn't load: the server can't be reached, or something else failed. */
type Failure = 'unreachable' | 'failed';

function failureOf(error: unknown): Failure | 'signedOut' {
  if (error instanceof ApiError && error.code === 'unauthenticated') return 'signedOut';
  if (noAnswer(error)) return 'unreachable';
  // A request this app gave up on, past its deadline (`SESSION_WAIT_MS`).
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    return 'unreachable';
  return 'failed';
}

/**
 * A list's loading, its failure with Try again, or the list itself. A
 * signed-out answer ends the session, as anywhere in the app.
 */
function Loaded<T>({
  query,
  children,
}: {
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}) {
  const { words, server, signedOut } = useTools();
  const failure = query.error ? failureOf(query.error) : null;
  useEffect(() => {
    if (failure === 'signedOut') signedOut();
  }, [failure, signedOut]);
  // A failed refresh keeps what was shown, as the pull-down's own spinner said it tried.
  if (query.data !== undefined) return children(query.data);
  if (query.isPending || failure === 'signedOut') {
    return (
      <View
        style={styles.middle}
        accessibilityLabel={words.pages.loading}
        accessibilityRole="progressbar"
      >
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  return (
    <ScrollView contentContainerStyle={styles.middle}>
      <Problem>
        {failure === 'unreachable'
          ? filled(words.pages.unreachable, { server })
          : words.pages.failed}
      </Problem>
      <Button
        testID="pages-retry"
        quiet
        label={words.account.retry}
        onPress={() => void query.refetch()}
      />
    </ScrollView>
  );
}

const unnamedIn = (words: Words): Unnamed => ({
  space: words.pages.space,
  folder: words.pages.unreadableFolder,
  page: words.pages.untitled,
});

function PlacesScreen({ navigation }: NativeStackScreenProps<PagesParams, 'Places'>) {
  const { ctx, library, words } = useTools();
  const query = useQuery({
    queryKey: ['places'],
    queryFn: async () => {
      const [spaces, shared] = await Promise.all([
        library.loadSpaces(ctx),
        library.sharedWithMe(ctx),
      ]);
      return { spaces, shared };
    },
  });
  const sections = useMemo(() => {
    if (!query.data) return [];
    const unnamed = unnamedIn(words);
    const shared = sharedRows(query.data.shared, unnamed, words.pages);
    return [
      { key: 'spaces', title: words.pages.spaces, data: spaceRows(query.data.spaces, unnamed) },
      ...(shared.length > 0 ? [{ key: 'shared', title: words.pages.shared, data: shared }] : []),
    ];
  }, [query.data, words]);
  return (
    <Loaded query={query}>
      {() => (
        <ScrollView
          testID="places"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.list}
          refreshControl={<Refresh query={query} />}
        >
          {sections.map((section, index) => (
            <View key={section.key}>
              <Text
                style={[styles.section, index === 0 && styles.first]}
                accessibilityRole="header"
              >
                {section.title}
              </Text>
              {section.data.length === 0 && (
                <Text style={styles.empty}>{words.pages.noSpaces}</Text>
              )}
              {section.data.map((row) => (
                <PlaceItem
                  key={row.key}
                  row={row}
                  onPress={() =>
                    navigation.push('Tree', {
                      spaceId: row.spaceId,
                      folderId: row.folderId,
                      title: row.name,
                    })
                  }
                />
              ))}
            </View>
          ))}
        </ScrollView>
      )}
    </Loaded>
  );
}

function TreeScreen({ route, navigation }: NativeStackScreenProps<PagesParams, 'Tree'>) {
  const { ctx, library, words } = useTools();
  const { spaceId, folderId } = route.params;
  // One load a space, which its folders' screens share.
  const query = useQuery({
    queryKey: ['tree', spaceId],
    queryFn: () => library.loadTree(ctx, spaceId),
  });
  const rows = useMemo(
    () => (query.data ? nodeRows(query.data, folderId, library, unnamedIn(words)) : []),
    [query.data, folderId, library, words],
  );
  // The name as the tree now has it, which may have changed since the row was tapped.
  const name = query.data ? placeName(query.data, folderId, unnamedIn(words)) : null;
  useEffect(() => {
    if (name !== null && name !== route.params.title) navigation.setOptions({ title: name });
  }, [name, route.params.title, navigation]);
  return (
    <Loaded query={query}>
      {() => (
        <ScrollView
          testID="tree"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.list}
          refreshControl={<Refresh query={query} />}
        >
          {rows.length === 0 && (
            <Text style={styles.empty}>
              {folderId === null ? words.pages.noPages : words.pages.emptyFolder}
            </Text>
          )}
          <View style={rows.length > 0 && styles.group}>
            {rows.map((row, index) => (
              <NodeItem
                key={row.id}
                row={row}
                last={index === rows.length - 1}
                onPress={() =>
                  row.kind === 'folder'
                    ? navigation.push('Tree', { spaceId, folderId: row.id, title: row.name })
                    : navigation.push('Page', {
                        spaceId,
                        pageId: row.id,
                        title: row.name,
                        emoji: row.emoji,
                      })
                }
              />
            ))}
          </View>
        </ScrollView>
      )}
    </Loaded>
  );
}

/** A page, until the phone has a reader of its own (step 5): its name, and the browser. */
function PageScreen({ route }: NativeStackScreenProps<PagesParams, 'Page'>) {
  const { words, server, openInBrowser } = useTools();
  const { spaceId, pageId, title, emoji } = route.params;
  return (
    <ScrollView contentContainerStyle={styles.page} contentInsetAdjustmentBehavior="automatic">
      <Text testID="page-title" style={styles.pageTitle} accessibilityRole="header">
        {emoji ? `${emoji} ${title}` : title}
      </Text>
      <Text style={styles.hint}>{words.pages.pageSoon}</Text>
      <Button
        testID="page-in-browser"
        label={words.unlock.openBrowser}
        onPress={() => void openInBrowser(pageAddress(server, spaceId, pageId)).catch(() => {})}
      />
    </ScrollView>
  );
}

/**
 * Pull down to load again. What the scroll view gives it is passed on: on
 * Android the scroll view puts itself inside its refresh control, as the
 * control's child, and a control that dropped it would show no list at all.
 */
function Refresh<T>({
  query,
  ...given
}: { query: UseQueryResult<T> } & Omit<RefreshControlProps, 'refreshing' | 'onRefresh'>) {
  return (
    <RefreshControl
      {...given}
      refreshing={query.isRefetching}
      onRefresh={() => void query.refetch()}
      tintColor={colors.primary}
      colors={[colors.primary]}
    />
  );
}

function PlaceItem({ row, onPress }: { row: PlaceRow; onPress: () => void }) {
  return (
    <Pressable
      testID={`place-${row.key}`}
      accessibilityRole="button"
      accessibilityLabel={row.detail ? `${row.name}, ${row.detail}` : row.name}
      onPress={onPress}
      style={({ pressed }) => [styles.place, pressed && styles.pressed]}
    >
      <View style={styles.tile}>
        <Text style={styles.tileText} numberOfLines={1}>
          {row.badge}
        </Text>
      </View>
      <View style={styles.grow}>
        <Text style={styles.name} numberOfLines={1}>
          {row.name}
        </Text>
        {row.detail && (
          <Text style={styles.detail} numberOfLines={1}>
            {row.detail}
          </Text>
        )}
      </View>
      <Ionicons name="chevron-forward" size={18} color={colors.muted} />
    </Pressable>
  );
}

function NodeItem({ row, last, onPress }: { row: NodeRow; last: boolean; onPress: () => void }) {
  return (
    <Pressable
      testID={`${row.kind}-${row.id}`}
      accessibilityRole="button"
      accessibilityLabel={row.name}
      onPress={onPress}
      style={({ pressed }) => [styles.node, !last && styles.divided, pressed && styles.pressed]}
    >
      <View style={styles.icon}>
        {row.emoji ? (
          <Text style={styles.emoji}>{row.emoji}</Text>
        ) : (
          <Ionicons name="document-text-outline" size={20} color={colors.muted} />
        )}
      </View>
      <Text style={[styles.name, styles.grow]} numberOfLines={2}>
        {row.name}
      </Text>
      {row.kind === 'folder' && <Ionicons name="chevron-forward" size={18} color={colors.muted} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  middle: { flexGrow: 1, justifyContent: 'center', padding: space.edge, gap: space.medium },
  list: { padding: space.medium, gap: space.small },
  section: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.muted,
    textTransform: 'uppercase',
    marginTop: space.medium,
    marginBottom: space.small,
    marginHorizontal: space.small,
  },
  first: { marginTop: 0 },
  place: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    minHeight: 60,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
    marginBottom: space.small,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  tile: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileText: { fontSize: 20, fontWeight: '700', color: colors.foreground },
  group: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  node: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.medium,
    minHeight: 52,
    paddingHorizontal: space.medium,
    paddingVertical: space.small,
  },
  divided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  icon: { width: 28, alignItems: 'center' },
  emoji: { fontSize: 20 },
  pressed: { backgroundColor: colors.background },
  grow: { flex: 1 },
  name: { fontSize: 16, fontWeight: '600', color: colors.foreground },
  detail: { fontSize: 13, color: colors.muted },
  empty: { fontSize: 15, color: colors.muted, textAlign: 'center', padding: space.large },
  page: { padding: space.edge, gap: space.medium },
  pageTitle: { fontSize: 26, fontWeight: '800', color: colors.foreground },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted },
});
