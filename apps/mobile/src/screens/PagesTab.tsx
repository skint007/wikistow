import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { ClientContext } from '@wikistow/client';
import { ApiError, noAnswer } from '@wikistow/client/api';
import type { FolderId, PageId, SpaceId } from '@wikistow/contracts';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  type RefreshControlProps,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { Connection } from '../connection';
import {
  isolated,
  keptAsOf,
  shown,
  nodeRows,
  orKept,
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
import { WebView, type WebViewProps } from 'react-native-webview';
import { noWord } from '../connection';
import { pageDocument, pageLink, readPage, type Listed, type ReadPage } from '../reader';

/** What every screen of the tab reads: the open session, and how to reach the server and the browser. */
export type PagesTools = {
  ctx: ClientContext;
  library: PagesLibrary;
  words: Words;
  server: string;
  openInBrowser: (url: string) => Promise<void>;
  /** The server no longer knows the session. */
  signedOut: () => void;
  /** Whether the server answers: offline, the tab shows what the phone kept. */
  connection: Connection;
  /**
   * False while a session opened offline waits for the server
   * (`confirmSession`): until then the tab reads what the phone kept, as
   * the server's answers would be judged by what opening skipped.
   */
  confirmed: boolean;
};

/** Whether the tab reads from the server now, rather than what the phone kept. */
const live = ({ connection, ctx }: PagesTools) => connection.get().online && !ctx.unconfirmed;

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

/**
 * Try again: offline, the server is asked first, so a list with nothing
 * kept loads from it once it answers, rather than reading nothing again.
 */
async function askingFirst(connection: Connection, load: () => void) {
  if (!connection.get().online) await connection.check();
  load();
}

/**
 * Says the connection was lost, as it stood when the read began: a read
 * from before the app came back online says nothing of the server now.
 */
const lostSince = (connection: Connection) => {
  const since = connection.now();
  return () => connection.lost(since);
};

/** `askingFirst`, and whether it is asking: a pull's spinner stays while the server is asked. */
function useAskingFirst(connection: Connection) {
  const [asking, setAsking] = useState(false);
  const ask = useCallback(
    async (load: () => void) => {
      setAsking(true);
      try {
        await askingFirst(connection, load);
      } finally {
        setAsking(false);
      }
    },
    [connection],
  );
  return [asking, ask] as const;
}

/** Why a list didn't load: the server can't be reached, or something else failed. */
type Failure = 'unreachable' | 'failed';

function failureOf(error: unknown): Failure | 'signedOut' {
  if (error instanceof ApiError && error.code === 'unauthenticated') return 'signedOut';
  // Offline, with nothing kept for it.
  if (error instanceof Error && error.name === 'NotKept') return 'unreachable';
  if (noAnswer(error)) return 'unreachable';
  // A request this app gave up on, past its deadline (`SESSION_WAIT_MS`).
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    return 'unreachable';
  return 'failed';
}

/** Ends the session when `query` was refused for being signed out, as anywhere in the app. */
function useSignedOutBy(query: UseQueryResult<unknown>) {
  const { signedOut } = useTools();
  const failure = query.error ? failureOf(query.error) : null;
  useEffect(() => {
    if (failure === 'signedOut') signedOut();
  }, [failure, signedOut]);
  return failure;
}

/**
 * What a query shows: what it loaded, unless a read of what's kept found
 * nothing (`NotKept`). Then what it loaded before came from the server,
 * and isn't kept: it would show offline what the phone doesn't have.
 */
function shownData<T>(query: UseQueryResult<T>): T | undefined {
  const notKept = query.error instanceof Error && query.error.name === 'NotKept';
  return notKept ? undefined : query.data;
}

/** What went wrong, with Try again. */
function Failed({ failure, retry }: { failure: Failure; retry: () => void }) {
  const { words, server } = useTools();
  return (
    <View style={styles.failed}>
      <Problem>
        {failure === 'unreachable'
          ? filled(words.pages.unreachable, { server })
          : words.pages.failed}
      </Problem>
      <Button testID="pages-retry" quiet label={words.account.retry} onPress={retry} />
    </View>
  );
}

/** When `at` was, as the phone writes a day and time. */
function whenOf(at: Date): string {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(
      at,
    );
  } catch {
    return at.toLocaleString();
  }
}

/**
 * Offline: that what's shown is what the phone kept, as of when the server
 * last answered, or the phone last kept it, and Try again.
 */
function OfflineNote({ retry = true }: { retry?: boolean }) {
  const { ctx, words, connection, confirmed } = useTools();
  const state = useSyncExternalStore(connection.subscribe, connection.get);
  if (state.online && confirmed) return null;
  const heardAt = state.online ? null : state.heardAt;
  const asOf = heardAt ?? keptAsOf(ctx);
  return (
    <View testID="offline" style={styles.offline}>
      <Text style={styles.offlineText}>
        {asOf ? filled(words.pages.offline, { when: whenOf(asOf) }) : words.pages.offlineNoTime}
      </Text>
      {/* Online and waiting to be confirmed, there is nothing to ask again. */}
      {retry && !state.online && (
        <Button
          testID="offline-retry"
          quiet
          label={words.account.retry}
          onPress={() => void connection.check()}
        />
      )}
    </View>
  );
}

/** A list being loaded. */
function Loading() {
  const { words } = useTools();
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

/**
 * A list's loading, its failure with Try again, or the list itself. A
 * refresh that fails keeps the list, and says so above it. A signed-out
 * answer ends the session, and nothing loaded is shown meanwhile.
 */
function Loaded<T>({
  query,
  children,
}: {
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}) {
  const failure = useSignedOutBy(query);
  const { connection } = useTools();
  const retry = () => void askingFirst(connection, () => void query.refetch());
  const data = shownData(query);
  if (failure !== 'signedOut' && data !== undefined) {
    return (
      <View style={styles.grow}>
        {failure && !query.isFetching && <Failed failure={failure} retry={retry} />}
        {children(data)}
      </View>
    );
  }
  if (query.isPending || failure === 'signedOut') return <Loading />;
  return (
    <ScrollView contentContainerStyle={styles.middle}>
      <OfflineNote retry={false} />
      <Failed failure={failure ?? 'failed'} retry={retry} />
    </ScrollView>
  );
}

const unnamedIn = (words: Words): Unnamed => ({
  space: words.pages.space,
  folder: words.pages.unreadableFolder,
  page: words.pages.untitled,
});

function PlacesScreen({ navigation }: NativeStackScreenProps<PagesParams, 'Places'>) {
  const tools = useTools();
  const { ctx, library, words } = tools;
  // Apart, so that either failing never hides what the other loaded.
  // Offline, or with no answer, from what the phone kept.
  const spaces = useQuery({
    queryKey: ['spaces'],
    queryFn: () =>
      orKept(
        live(tools),
        () => library.loadSpaces(ctx),
        () => library.keptSpaceList(ctx).spaces,
        library,
        lostSince(tools.connection),
      ),
  });
  const shared = useQuery({
    queryKey: ['shared'],
    queryFn: () =>
      orKept(
        live(tools),
        () => library.sharedWithMe(ctx),
        () => library.keptSpaceList(ctx).shared,
        library,
        lostSince(tools.connection),
      ),
  });
  const spacesFailure = useSignedOutBy(spaces);
  const sharedFailure = useSignedOutBy(shared);
  const spacesShown = shownData(spaces);
  const sharedShown = shownData(shared);
  const spaceList = useMemo(
    () => (spacesShown ? spaceRows(spacesShown, unnamedIn(words)) : null),
    [spacesShown, words],
  );
  const sharedList = useMemo(
    () => (sharedShown ? sharedRows(sharedShown, unnamedIn(words), words.pages) : []),
    [sharedShown, words],
  );
  const [asking, ask] = useAskingFirst(tools.connection);
  const both = () =>
    void ask(() => {
      void spaces.refetch();
      void shared.refetch();
    });
  const open = (row: PlaceRow) =>
    navigation.push('Tree', { spaceId: row.spaceId, folderId: row.folderId, title: row.name });
  // Said once, for both, while neither is being loaded again.
  const problem =
    spaces.isFetching || shared.isFetching
      ? null
      : spacesFailure && spacesFailure !== 'signedOut'
        ? spacesFailure
        : sharedFailure && sharedFailure !== 'signedOut'
          ? sharedFailure
          : null;

  // Signed out by either: nothing loaded is shown while the phone forgets the session.
  const signedOut = spacesFailure === 'signedOut' || sharedFailure === 'signedOut';
  const nothingYet = spacesShown === undefined && sharedShown === undefined;
  if (signedOut || (nothingYet && (spaces.isPending || shared.isPending))) {
    return <Loading />;
  }
  if (nothingYet) {
    return (
      <ScrollView contentContainerStyle={styles.middle}>
        <OfflineNote retry={false} />
        <Failed failure={problem ?? 'failed'} retry={both} />
      </ScrollView>
    );
  }
  return (
    <ScrollView
      testID="places"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.list}
      refreshControl={
        <Refresh refreshing={spaces.isRefetching || shared.isRefetching || asking} refresh={both} />
      }
    >
      <OfflineNote />
      {problem && <Failed failure={problem} retry={both} />}
      <Text style={[styles.section, !problem && styles.first]} accessibilityRole="header">
        {words.pages.spaces}
      </Text>
      {spaceList === null && spaces.isFetching && <Loading />}
      {spaceList?.length === 0 && <Text style={styles.empty}>{words.pages.noSpaces}</Text>}
      {spaceList?.map((row) => (
        <PlaceItem key={row.key} row={row} onPress={() => open(row)} />
      ))}
      {sharedList.length > 0 && (
        <Text style={styles.section} accessibilityRole="header">
          {words.pages.shared}
        </Text>
      )}
      {sharedList.map((row) => (
        <PlaceItem key={row.key} row={row} onPress={() => open(row)} />
      ))}
    </ScrollView>
  );
}

/**
 * A space's tree: one load a space, which its folders' screens and its
 * pages' share. Offline, the space's kept pages only.
 */
const treeOptions = (tools: PagesTools, spaceId: SpaceId) => ({
  queryKey: ['tree', spaceId],
  queryFn: () =>
    orKept(
      live(tools),
      () => tools.library.loadTree(tools.ctx, spaceId),
      () => tools.library.keptTree(tools.ctx, spaceId),
      tools.library,
      lostSince(tools.connection),
    ),
});

function TreeScreen({ route, navigation }: NativeStackScreenProps<PagesParams, 'Tree'>) {
  const tools = useTools();
  const { library, words } = tools;
  const { spaceId, folderId } = route.params;
  const [asking, ask] = useAskingFirst(tools.connection);
  const query = useQuery(treeOptions(tools, spaceId));
  const rows = useMemo(
    () => (query.data ? nodeRows(query.data, folderId, library, unnamedIn(words)) : []),
    [query.data, folderId, library, words],
  );
  // The name as the tree now has it, which may have changed since the row was tapped.
  const name = query.data ? placeName(query.data, folderId, unnamedIn(words)) : null;
  useEffect(() => {
    navigation.setOptions({ title: name ?? route.params.title });
  }, [name, route.params.title, navigation]);
  return (
    <Loaded query={query}>
      {() => (
        <ScrollView
          testID="tree"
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

/** What opening a page came to: the page read, or why there is nothing to read. */
type Opened =
  | {
      kind: 'page';
      spaceId: SpaceId;
      title: string;
      read: ReadPage;
      images: Map<string, string>;
      attachments: Listed[];
    }
  /** Nothing published yet, for someone who reads only the publication. */
  | { kind: 'empty' }
  /** Saved by a newer version of WikiStow. */
  | { kind: 'newer' };

/** The largest image shown in the page, by its size: a phone's memory is the WebView's too. */
const IMAGE_LIMIT = 8 * 1024 * 1024;

const base64 = (bytes: Uint8Array): string => {
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
};

/**
 * Open the page as the web does: its info (`loadPage`), then its shown
 * version, the draft for someone who has one, else the publication,
 * from what's kept first (`openRevisionOf`). Offline, both from what's
 * kept. Its images are read too, kept ones from the phone.
 */
async function openPage(tools: PagesTools, pageId: PageId): Promise<Opened> {
  const { ctx, library } = tools;
  const info = await orKept(
    live(tools),
    () => library.loadPage(ctx, pageId),
    () => library.keptPageInfo(ctx, pageId),
    library,
    lostSince(tools.connection),
  );
  const draft = info.heads.draftHead;
  const audience = draft ? 'draft' : 'published';
  const revisionId = draft ?? info.heads.publishedHead;
  if (!revisionId) return { kind: 'empty' };
  const ref = { spaceId: info.spaceId, pageId };
  let revision;
  try {
    revision = await library.openRevisionOf(ctx, ref, audience, revisionId);
  } catch (error) {
    // Offline, a version the phone didn't keep is not kept, rather than unreachable.
    if (!live(tools) && noWord(error)) throw new library.NotKept();
    throw error;
  }
  if (revision.opened.kind !== 'current') return { kind: 'newer' };
  const { payload } = revision.opened;
  const attachments = payload.attachments.map(({ id, name, mediaType }) => ({
    id,
    name,
    mediaType,
  }));
  const read = readPage(payload.markdown, attachments, library.reader);
  const images = new Map<string, string>();
  for (const id of read.images) {
    const attachment = payload.attachments.find((each) => each.id === id);
    if (!attachment || attachment.size > IMAGE_LIMIT) continue;
    try {
      const bytes = await library.readAttachment(ctx, ref, audience, attachment);
      images.set(id, `data:${attachment.mediaType};base64,${base64(bytes)}`);
    } catch {
      // Shown as not loaded, as the web shows an image it can't open.
    }
  }
  return { kind: 'page', spaceId: info.spaceId, title: payload.title, read, images, attachments };
}

/**
 * A page, as the reader shows it (`reader.ts`), in a WebView with no script.
 * A link to another page opens it here; any other link opens in the
 * browser, and the WebView loads nothing else.
 */
function PageScreen({ route, navigation }: NativeStackScreenProps<PagesParams, 'Page'>) {
  const tools = useTools();
  const { library, words, server, openInBrowser } = tools;
  const { spaceId, pageId, title, emoji } = route.params;
  const query = useQuery({ queryKey: ['page', pageId], queryFn: () => openPage(tools, pageId) });
  const opened = query.data;
  const pageSpace = opened?.kind === 'page' ? opened.spaceId : spaceId;
  // The space's pages by title, for its wikilinks: the tree the Pages tab loads.
  const tree = useQuery(treeOptions(tools, pageSpace));
  const titles = useMemo(() => {
    const found = new Map<string, string>();
    for (const page of tree.data?.pages ?? []) {
      if (page.title) found.set(library.reader.foldTitle(page.title), page.id);
    }
    return found;
  }, [tree.data, library]);
  const shownTitle = opened?.kind === 'page' ? opened.title.trim() || words.pages.untitled : title;
  const shownEmoji = emoji ?? tree.data?.pages.find((page) => page.id === pageId)?.emoji ?? null;
  const html = useMemo(
    () =>
      opened?.kind === 'page'
        ? pageDocument(
            opened.read,
            {
              spaceId: opened.spaceId,
              title: shown(shownTitle),
              emoji: shownEmoji ? shown(shownEmoji) : null,
              pageOf: (key) => titles.get(key) ?? null,
              images: opened.images,
              attachments: opened.attachments,
              words: {
                imageNotLoaded: words.pages.imageNotLoaded,
                properties: words.pages.properties,
              },
            },
            library.reader,
          )
        : null,
    [opened, shownTitle, shownEmoji, titles, words, library],
  );
  const inBrowser = useCallback(
    () => void openInBrowser(pageAddress(server, pageSpace, pageId)).catch(() => {}),
    [openInBrowser, server, pageSpace, pageId],
  );
  useEffect(() => {
    navigation.setOptions({
      title: shown(shownTitle),
      headerRight: () => (
        <Pressable
          testID="page-in-browser"
          accessibilityRole="button"
          accessibilityLabel={words.unlock.openBrowser}
          onPress={inBrowser}
          hitSlop={12}
        >
          <Ionicons name="open-outline" size={22} color={colors.primary} />
        </Pressable>
      ),
    });
  }, [navigation, shownTitle, words, inBrowser]);

  /** Where a tap in the page goes: only the page itself loads in the WebView. */
  const follow = (
    request: Parameters<NonNullable<WebViewProps['onShouldStartLoadWithRequest']>>[0],
  ): boolean => {
    const { url } = request;
    if (url === 'about:blank' || url.startsWith('about:blank#') || url.startsWith('data:')) {
      return true;
    }
    const link = pageLink(url);
    if (link) {
      navigation.push('Page', {
        spaceId: link.spaceId as SpaceId,
        pageId: link.pageId as PageId,
        title: '',
        emoji: null,
      });
      return false;
    }
    if (/^(https?|mailto):/i.test(url)) void openInBrowser(url).catch(() => {});
    return false;
  };

  return (
    <Loaded query={query}>
      {(page) => (
        <View style={styles.grow}>
          <OfflineNote />
          {page.kind === 'page' && html !== null ? (
            <WebView
              testID="page-body"
              style={styles.reader}
              source={{ html }}
              // Every address goes through `follow`: the WebView opens one
              // outside this list itself, before asking.
              originWhitelist={['*']}
              javaScriptEnabled={false}
              onShouldStartLoadWithRequest={follow}
              setSupportMultipleWindows={false}
              // iOS's own: Android's renderer refuses props it doesn't have.
              {...(Platform.OS === 'ios' && {
                allowsLinkPreview: false,
                dataDetectorTypes: 'none' as const,
              })}
            />
          ) : (
            <ScrollView contentContainerStyle={styles.page}>
              <Text testID="page-title" style={styles.pageTitle} accessibilityRole="header">
                {shownEmoji ? `${shownEmoji} ${shownTitle}` : shownTitle}
              </Text>
              <Text style={styles.hint}>
                {page.kind === 'newer' ? words.pages.newerFormat : words.pages.notPublished}
              </Text>
              <Button
                testID="page-open-browser"
                label={words.unlock.openBrowser}
                onPress={inBrowser}
              />
            </ScrollView>
          )}
        </View>
      )}
    </Loaded>
  );
}

/**
 * Pull down to load again. What the scroll view gives it is passed on: on
 * Android the scroll view puts itself inside its refresh control, as the
 * control's child, and a control that dropped it would show no list at all.
 */
function Refresh({
  refreshing,
  refresh,
  ...given
}: { refreshing: boolean; refresh: () => void } & Omit<
  RefreshControlProps,
  'refreshing' | 'onRefresh'
>) {
  return (
    <RefreshControl
      {...given}
      refreshing={refreshing}
      onRefresh={refresh}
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
      accessibilityLabel={row.detail ? `${isolated(row.name)}, ${row.detail}` : row.name}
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
  failed: { gap: space.small, padding: space.medium },
  offline: {
    gap: space.small,
    padding: space.medium,
    marginBottom: space.small,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
  },
  offlineText: { fontSize: 15, lineHeight: 21, color: colors.foreground },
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
  reader: { flex: 1, backgroundColor: colors.background },
  pageTitle: { fontSize: 26, fontWeight: '800', color: colors.foreground },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted },
});
