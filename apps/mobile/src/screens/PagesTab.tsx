import { Ionicons } from '@expo/vector-icons';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useHeaderHeight } from '@react-navigation/elements';
import {
  hashKey,
  skipToken,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import type {
  AttachmentRef,
  ClientContext,
  queueOperations,
  Region,
  ShownCover,
} from '@wikistow/client';
import { coverImages, coverShown } from '../cover';
import { shownImages } from '../page-images';
import { FolderLookScreen } from './LookScreens';
import { AssistantScreen } from './AssistantScreen';
import { AddAssistantScreen } from './AddAssistantScreen';
import { isUnpublishedCopy, type View as PageViewName } from '@wikistow/client/page-view';
import { ApiError, noAnswer } from '@wikistow/client/api';
import { hearsSignOut } from '../hears-sign-out';
import { symbolWords } from '@wikistow/client/symbols';
import type {
  FolderId,
  GroupId,
  IdentityId,
  PageId,
  RevisionId,
  SpaceId,
} from '@wikistow/contracts';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  type RefreshControlProps,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { Connection } from '../connection';
import {
  isolated,
  keptAsOf,
  openedName,
  shown,
  orKept,
  pageAddress,
  placeName,
  sharedRows,
  spaceRows,
  type PagesLibrary,
  type PlaceRow,
  type Tree,
  type Unnamed,
} from '../pages';
import { space, themed, themeStyle, tokensCss, useColors } from '../theme';
import { treeRows, type TreeRow } from '../tree-rows';
import { noteActivity } from '../activity';
import { filled, useShownLanguage, type Words } from '../words';
import { FolderCellSheet, FolderTable, LayoutSwitch, useFolderView } from './FolderTable';
import { Button, Problem } from './parts';
import { WebView, type WebViewProps } from 'react-native-webview';
import { noWord } from '../connection';
import { EditScreen } from './EditScreen';
import { VersionScreen } from './VersionScreen';
import { onRefusals, refusalsOf, type Refusals } from '../own-refusals';
import {
  askedUnder,
  checkedList,
  checkedNow,
  checkedUnder,
  titled,
  titleTrust,
  untitledTree,
} from '../trust-checked';
import { useTrustNow } from './trust-now';
import { carryAsked, noteAsked, noteSpaceRefused } from '../space-refusals';
import { PageBar } from './PageBar';
import { Picture, symbolMarkup } from './Picture';
import { usePageIcon } from './page-icon';
import { PageNotices } from './PageNotices';
import { pageHeaderOptions } from './PageHeader';
import { StatePills } from './StatePills';
import { statePills } from '../state-pills';
import { placePath } from '../page-place';
import { useConfirm } from './WaitingChanges';
import { useQueuedPublish } from './queued-publish';
import { pageNotes } from '../page-notes';
import { usePageActions } from './PageActions';
import { linksKey } from './PublicLinkSheet';
import { PublicMarker, usePublicPages } from './public-marker';
import { PageSheets, usePageSheet } from './PageSheets';
import { TrashScreen } from './TrashScreen';
import { MoveScreen } from './MoveScreen';
import { RenamePageScreen } from './RenamePageScreen';
import { ManageSheet, useManage, type Target } from './ManageSheet';
import { NoticeBar } from './Notice';
import { replaceOwn } from './own-route';
import { useMovedPlaces } from './moved-places';
import type * as act from './node-actions';
import { noAnswer as noServerAnswer } from '@wikistow/client/api';
import { ShareScreen, ShareTreeButton, shareTitle } from './ShareScreen';
import { MembersScreen } from './MembersScreen';
import { ExportScreen } from './ExportScreen';
import { ImportScreen } from './ImportScreen';
import { GroupScreen, GroupsScreen } from './GroupsScreen';
import { GiveAccessScreen } from './GiveAccess';
import { FinishRotationScreen } from './FinishRotation';
import { SpaceMoveScreen } from './SpaceMoveScreen';
import { OwnerConfirm } from './OwnerConfirm';
import { PendingOwnerWork } from './PendingOwnerWork';
import { useOwnerStanding } from './sharing-parts';
import {
  DeleteSpaceScreen,
  NewSpaceScreen,
  SpaceLookScreen,
  SpaceOrderSheet,
  spacesMakingPersonal,
  useSpaceMenu,
} from './SpaceScreens';
import { accessOfPage, accessRestored, keepAccess, tick } from '../access';
import {
  newerBasis,
  stateGone,
  stateOn,
  type PageBasis,
  type PageInfo,
  type PageState,
} from '../page-state';
import { accessNow, onWithdrawn, takenAway, withdraw, withdrawnCount } from '../withdrawals';
import {
  linkedPages,
  noteLink,
  stateScript,
  outsideLink,
  ownLink,
  pageDocument,
  pageLink,
  readPage,
  THEME_ID,
  TOKENS_ID,
  type Listed,
  type ReadPage,
} from '../reader';
import type { PhoneIndex } from './page-index';
import type { Diagrams } from '../diagrams';
import type { PhonePlugins } from '../plugins';
import { usePartsIn, useReaderParts, useReaderScript } from './reader-parts';
import { useReaderPlugins, type ReaderShown } from './reader-plugins';
import { leavePage } from './plugin-pages';
import { PluginViewScreen } from './PluginViewScreen';
import { ContentsSheet, FindBar, type Found } from './PageFind';
import { ORDER } from '../page-actions';
import { useFileSheet } from './FileSheet';
import { followReaderLink } from './reader-links';
import { useReaderHeading } from './reader-heading';
import { shownWithTicks, tickedPublishOf, ticksWaiting, undoOffered } from '../reading-ticks';
import { useReadingTicks } from './reading-ticks-hook';
import { useShowProperties } from './ShowPropertiesCard';
import { useReaderComments } from './PageComments';
import { CommentsScreen, NewCommentsRow } from './CommentsScreen';
import { AgentActivityCard } from './AgentActivityCard';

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
  /** Keep what the phone keeps of a space current now (`keeper`), as after access changed. */
  keepSpace: (spaceId: SpaceId) => void;
  /**
   * False while a session opened offline waits for the server
   * (`confirmSession`): until then the tab reads what the phone kept, as
   * the server's answers would be judged by what opening skipped.
   */
  confirmed: boolean;
  /** Tells `listener` after each pass of the keeper (`keeper`'s `kept`), as Search checks again. */
  onKept?: (listener: () => void) => () => void;
  /**
   * The session's own `fetch`, which the AI conversation streams through
   * (#1274), as every request: with its cookie, given up at a lock.
   */
  fetch?: typeof fetch;
  /** A page was opened here: kept, where the phone keeps only the pages opened on it. */
  pageOpened?: (page: { spaceId: SpaceId; pageId: PageId }) => void;
  /** The session's search index (`PhoneIndex`): Search's, and what a page's queries and references read. */
  index: PhoneIndex;
  /** The session's diagram frame (`Diagrams`), which the reader and the editor draw in. */
  diagrams: Diagrams;
  /** The session's plugins (`PhonePlugins`, #1270), which the reader and the editor run. */
  plugins?: PhonePlugins;
  /** The signed-in person's name, as a template's `{{me}}` fills in (#1240). */
  accountName: string;
};

/** Online, and the session confirmed: what reads and writes the server go by. */
export const live = ({ connection, ctx }: PagesTools) =>
  connection.get().online && !ctx.unconfirmed;

const Tools = createContext<PagesTools | null>(null);

/** The tools as the Pages tab gives them, for a screen drawn outside it that loads lists as it does (`Loaded`). */
export const PagesToolsContext = Tools;

function useTools(): PagesTools {
  const tools = use(Tools);
  if (!tools) throw new Error('The Pages tab is drawn outside its tools');
  return tools;
}

export type PagesParams = {
  Places: undefined;
  Tree: {
    spaceId: SpaceId;
    folderId: FolderId | null;
    title: string;
    /** A folder shared with this person, opened from the places list: the top of what they see of the space. */
    top?: true;
  };
  Page: {
    spaceId: SpaceId;
    pageId: PageId;
    title: string;
    emoji: string | null;
    /**
     * What the phone trusted as `title` was read (`TrustStore.narrowed`),
     * where a list gave it (`titled`): it shows only while the phone still
     * does (#1463). Without it, while it trusts what it did as the screen opened.
     */
    trustAt?: number;
    /** The draft or the publication, as the web's `?view=`; as the web opens it when not given (`pageView`). */
    view?: PageViewName;
    /** Opened at an address a move took it from, which the page says (`useArrivedMoved`). */
    moved?: boolean;
    /** A thread to show in the page's comments, as New comments opens one (#1259). */
    thread?: string | undefined;
    /** The heading a link named (`#dates`), which it opens at, as the web's page does (#1322). */
    heading?: string;
  };
  /**
   * One older version of the page, read-only, as History's View opens it
   * (#1336), the web's `?rev=`; `seq` is its number, as History says it.
   */
  Version: { spaceId: SpaceId; pageId: PageId; revisionId: RevisionId; seq: number };
  /** New comments (#1259), as the web's Comments page lists them. */
  Comments: undefined;
  /** A plugin's own page (`app.view`, #1270), as `host.app.navigate` opens one. */
  PluginView: { pluginId: string; viewId: string };
  /** A page's editor; `resumed`, a photo picked for its cover before a lock, to go on with (#1378). */
  Edit: { spaceId: SpaceId; pageId: PageId; resumed?: string };
  /** A space's trash, for its owner (#1242); `title` is the space's name. */
  Trash: { spaceId: SpaceId; title: string };
  /** Move to…, or Copy to… with `copy`, for a page or folder (#1241), from its sheet in the tree or a page's menu. */
  Move: act.Acting & { copy?: boolean };
  /**
   * A page's Rename… (#1241), from its menu; `title` is the page's as
   * shown, checked at `trustAt`, which it shows only while the phone still
   * trusts as then (#1479).
   */
  Rename: { spaceId: SpaceId; pageId: PageId; title: string; trustAt?: number };
  /** Share… for a folder, or the whole space for a null root, for its owners (#1260). */
  Share: { spaceId: SpaceId; rootId: FolderId | null; title: string };
  /**
   * Members and owners of a space, for its owners (#1261); `start` opens it
   * at one owner task, as the owner work card does (#1262).
   */
  Members: {
    spaceId: SpaceId;
    start?: { kind: 'add-again'; ownerId: IdentityId } | undefined;
    /**
     * Opened from outside the Pages tab, as from a declined key's warnings
     * (#1379): a new route's ID, so it never takes over a Members screen
     * already open, with its unfinished work, but opens over it.
     */
    opened?: string;
  };
  /**
   * Export… (#1273): the space, a folder of it, or a page, as a zip for the
   * share sheet; `name` is what is exported, as shown.
   */
  Export: {
    spaceId: SpaceId;
    folderId?: FolderId;
    pageId?: PageId;
    name: string;
    /** What the phone trusted as a page's `name` was checked (#1479): it shows only while it still does. */
    trustAt?: number;
  };
  /**
   * Import… (#1273) into the top of the space (`folderId` null) or a folder;
   * `name` is its name, or null where it isn't known, as for `resumed`, a
   * file picked before a lock, to go on with (#1378).
   */
  Import: { spaceId: SpaceId; folderId: FolderId | null; name: string | null; resumed?: string };
  /** A space's groups, for its owners (#1261). */
  Groups: { spaceId: SpaceId };
  /** One of a space's groups, for its owners (#1261). */
  Group: { spaceId: SpaceId; groupId: GroupId };
  /** Give access to who waits in a space, or to one person there (#1262). */
  GiveAccess: { spaceId: SpaceId; personId?: string };
  /** Finish replacing your keys: new keys for every share left (#1262). */
  FinishRotation: undefined;
  /** New space, from the spaces list (#1243). */
  NewSpace: undefined;
  /** Name and look… of a space, for its owners (#1243). */
  /** `resumed`, a photo picked for its image before a lock, to go on with (#1466). */
  SpaceLook: { spaceId: SpaceId; resumed?: string };
  /** Delete space… for its owners (#1243). */
  DeleteSpace: { spaceId: SpaceId };
  /**
   * Move space into…, or Copy space into… with `copy`, for its owners
   * (#1368); with `alone`, a copy of a space owned alone into a new space,
   * after replacing keys.
   */
  MoveSpace: { spaceId: SpaceId; copy?: boolean; alone?: boolean };
  /** A folder's Emoji and colour… (#1244). */
  /** `resumed`, a photo picked for its image before a lock, to go on with (#1466). */
  FolderLook: { spaceId: SpaceId; folderId: FolderId; resumed?: string };
  /** The assistant (#1274), from a page, which it offers to include. */
  Assistant: {
    /** The page, its title as checked at `trustAt`: shown and sent only while the phone trusts as then (#1479). */
    page?: { spaceId: SpaceId; pageId: PageId; title: string; trustAt?: number };
  };
  /** Add a chat assistant this app runs (#1274). */
  AddAssistant: undefined;
};

const Stack = createNativeStackNavigator<PagesParams>();

/** What New comments reads (#1259): the server, and each space's tree as the tab loads it. */
const newComments = (tools: PagesTools, queries: QueryClient) => ({
  tools,
  live: () => live(tools),
  // Fetched again once the space's tree changed (invalidated), as a new page's comment needs it.
  // Its titles only as checked under what the phone trusts now (#1463).
  treeOf: (spaceId: SpaceId) =>
    checkedList(
      () => tools.ctx.trust,
      () =>
        queries.fetchQuery({ ...treeOptions(tools, spaceId), staleTime: Number.POSITIVE_INFINITY }),
    ),
});

/** The Pages tab: the spaces and what's shared, then a space's or folder's tree, then a page. */
export function PagesTab({ tools }: { tools: PagesTools }) {
  const colors = useColors();
  const queries = useQueryClient();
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
          // Not a title read before whom the phone trusts narrowed (#1463).
          options={({ route }) => ({
            title:
              route.params.trustAt === undefined ||
              checkedUnder(route.params.trustAt, tools.ctx.trust.narrowed)
                ? route.params.title
                : '',
          })}
        />
        <Stack.Screen
          name="Version"
          options={({ route }) => ({
            title: filled(tools.words.pageHistory.version, { n: String(route.params.seq) }),
          })}
        >
          {(props) => <VersionScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="Edit">
          {(props) => <EditScreen {...props} tools={tools} pageInfo={pageInfo} />}
        </Stack.Screen>
        <Stack.Screen name="PluginView" options={{ title: '' }}>
          {(props) => <PluginViewScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="Comments" options={{ title: tools.words.comments.newTitle }}>
          {(props) => <CommentsScreen {...props} {...newComments(tools, queries)} />}
        </Stack.Screen>
        <Stack.Screen name="Trash" options={{ title: tools.words.trash.title }}>
          {(props) => <TrashScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="Move">
          {(props) => <MoveScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="Rename">
          {(props) => <RenamePageScreen {...props} tools={tools} pageInfo={pageInfo} />}
        </Stack.Screen>
        <Stack.Screen name="Share" options={({ route }) => ({ title: route.params.title })}>
          {(props) => <ShareScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="Export">
          {(props) => <ExportScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="Import">
          {(props) => <ImportScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen
          name="Members"
          options={{ title: tools.words.sharing.membersTitle }}
          // Only a route opened with `opened` has an ID: a fresh one each time.
          getId={({ params }) => params.opened}
        >
          {(props) => <MembersScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="Groups" options={{ title: tools.words.sharing.groupsTitle }}>
          {(props) => <GroupsScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="Group" options={{ title: tools.words.sharing.groupTitle }}>
          {(props) => <GroupScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="GiveAccess" options={{ title: tools.words.ownerWork.give }}>
          {(props) => <GiveAccessScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="FinishRotation" options={{ title: tools.words.ownerWork.finishTitle }}>
          {(props) => <FinishRotationScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="NewSpace" options={{ title: tools.words.spaces.newTitle }}>
          {(props) => <NewSpaceScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="SpaceLook" options={{ title: tools.words.spaces.lookTitle }}>
          {(props) => <SpaceLookScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="DeleteSpace" options={{ title: tools.words.spaces.deleteTitle }}>
          {(props) => <DeleteSpaceScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="MoveSpace" options={{ title: '' }}>
          {(props) => <SpaceMoveScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="FolderLook" options={{ title: tools.words.looks.folderTitleUnnamed }}>
          {(props) => <FolderLookScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="Assistant" options={{ title: tools.words.assistant.title }}>
          {(props) => <AssistantScreen {...props} tools={tools} />}
        </Stack.Screen>
        <Stack.Screen name="AddAssistant" options={{ title: tools.words.assistant.inAppTitle }}>
          {() => <AddAssistantScreen />}
        </Stack.Screen>
      </Stack.Navigator>
      <NoticeBar ctx={tools.ctx} words={tools.words} />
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
export function useAskingFirst(connection: Connection) {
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
  return useSignedOutWith(query, useTools().signedOut);
}

/** As `useSignedOutBy`, outside the Pages tab's tools, with its `signedOut`. */
export function useSignedOutWith(query: UseQueryResult<unknown>, signedOut: () => void) {
  const failure = query.error ? failureOf(query.error) : null;
  useEffect(() => {
    if (failure === 'signedOut') signedOut();
  }, [failure, signedOut]);
  return failure;
}

/**
 * What a query shows: what it loaded, unless a read of what's kept found
 * nothing (`NotKept`), as what it loaded before came from the server and
 * would show offline what the phone doesn't have; or unless the server
 * said it is gone or closed to this person, as after a share ended.
 */
/**
 * The server's own refusal: gone, or closed to this person. Not a page a
 * proxy between answered with, which WikiStow's error body doesn't come in.
 */
export const refusal = (error: unknown): error is ApiError =>
  error instanceof ApiError &&
  [403, 404, 410].includes(error.status) &&
  error.code !== 'unreadable-response';

export function shownData<T>(query: UseQueryResult<T>): T | undefined {
  const notKept = query.error instanceof Error && query.error.name === 'NotKept';
  // Gone, or closed to this person: what was loaded before isn't theirs to read now.
  const refused = refusal(query.error);
  return notKept || refused ? undefined : query.data;
}

/** What went wrong, with Try again. */
function Failed({ failure, retry }: { failure: Failure; retry: () => void }) {
  const styles = useStyles();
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
export function OfflineNote({ retry = true }: { retry?: boolean }) {
  const styles = useStyles();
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
  const colors = useColors();
  const styles = useStyles();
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
export function Loaded<T>({
  query,
  children,
  hidden = false,
  unchecked = false,
}: {
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
  /** What it loaded is no longer to be shown, as a draft the server took away. */
  hidden?: boolean;
  /**
   * What it loaded was checked before whom the phone trusts narrowed
   * (#1348, `trust-checked.ts`): not shown, and loading while it is
   * checked again, until that fails.
   */
  unchecked?: boolean;
}) {
  const styles = useStyles();
  const failure = useSignedOutBy(query);
  const { connection } = useTools();
  const retry = () => void askingFirst(connection, () => void query.refetch());
  const data = hidden || unchecked ? undefined : shownData(query);
  if (failure !== 'signedOut' && data !== undefined) {
    return (
      <View style={styles.grow}>
        {failure && !query.isFetching && <Failed failure={failure} retry={retry} />}
        {children(data)}
      </View>
    );
  }
  if (
    query.isPending ||
    failure === 'signedOut' ||
    (unchecked && (query.isFetching || failure === null))
  )
    return <Loading />;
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
  const styles = useStyles();
  const colors = useColors();
  const tools = useTools();
  const { words } = tools;
  const queries = useQueryClient();
  // Apart, so that either failing never hides what the other loaded.
  // Offline, or with no answer, from what the phone kept.
  const spaces = useQuery(spacesOptions(tools, queries));
  const shared = useQuery(sharedOptions(tools));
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
  // The space whose Move up and Move down are open, from a long press on its row.
  const [ordering, setOrdering] = useState<PlaceRow | null>(null);
  useEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <Pressable
          testID="places-new-space"
          accessibilityRole="button"
          accessibilityLabel={words.spaces.newSpace}
          onPress={() => navigation.push('NewSpace')}
          hitSlop={12}
        >
          <Ionicons name="add" size={26} color={colors.primary} />
        </Pressable>
      ),
    });
  }, [navigation, words, colors]);
  const both = () =>
    void ask(() => {
      void spaces.refetch();
      void shared.refetch();
    });
  const open = (row: PlaceRow) =>
    navigation.push('Tree', {
      spaceId: row.spaceId,
      folderId: row.folderId,
      title: row.name,
      ...(row.folderId !== null && { top: true as const }),
    });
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
      {/* What the spaces this person owns wait on from them (#1262). */}
      <PendingOwnerWork tools={tools} navigation={navigation} />
      <NewCommentsRow
        {...newComments(tools, queries)}
        onPress={() => navigation.push('Comments')}
      />
      <Text style={styles.section} accessibilityRole="header">
        {words.pages.spaces}
      </Text>
      {spaceList === null && spaces.isFetching && <Loading />}
      {spaceList?.length === 0 && <Text style={styles.empty}>{words.pages.noSpaces}</Text>}
      {spaceList?.map((row) => (
        <PlaceItem
          key={row.key}
          row={row}
          onPress={() => open(row)}
          onLongPress={() => setOrdering(row)}
          actionsLabel={filled(words.manage.actionsFor, { name: isolated(row.name) })}
        />
      ))}
      {sharedList.length > 0 && (
        <Text style={styles.section} accessibilityRole="header">
          {words.pages.shared}
        </Text>
      )}
      {sharedList.map((row) => (
        <PlaceItem key={row.key} row={row} onPress={() => open(row)} />
      ))}
      {ordering && (
        <SpaceOrderSheet
          tools={tools}
          spaceId={ordering.spaceId}
          title={ordering.name}
          close={() => setOrdering(null)}
        />
      )}
    </ScrollView>
  );
}

/** The person's spaces, from the server, or offline, or with no answer, from what the phone kept. */
export const spacesOptions = (tools: PagesTools, queries: QueryClient) => ({
  queryKey: ['spaces'],
  queryFn: () =>
    orKept(
      live(tools),
      // Personal made first where there is no space, as the web's home does (#1243).
      () => spacesMakingPersonal(tools, queries),
      () => tools.library.keptSpaceList(tools.ctx).spaces,
      tools.library,
      lostSince(tools.connection),
    ),
});

/** What is shared with the person, from the server or what the phone kept, as `spacesOptions`. */
export const sharedOptions = (tools: PagesTools) => ({
  queryKey: ['shared'],
  queryFn: () =>
    orKept(
      live(tools),
      () => tools.library.sharedWithMe(tools.ctx),
      () => tools.library.keptSpaceList(tools.ctx).shared,
      tools.library,
      lostSince(tools.connection),
    ),
});

/**
 * A space's tree: one load a space, which its folders' screens and its
 * pages' share. Offline, the space's kept pages only. With the changes
 * waiting on this phone, as the web's tree shows them (`withQueued`): what
 * was renamed, moved, put in order or deleted here and isn't sent yet.
 */
export const treeOptions = (tools: PagesTools, spaceId: SpaceId) => ({
  queryKey: ['tree', spaceId],
  // The server's word that the session ended signs the account out from the read itself,
  // heard so whichever screen asked, the assistant's links included, and after it went (#1422).
  // Its pages' titles only while the phone trusts what it did as it was read (#1463).
  ...titledTree(tools, spaceId),
});

function titledTree(tools: PagesTools, spaceId: SpaceId) {
  const options = titled(
    () => tools.ctx.trust,
    hearsSignOut(tools.signedOut, async () => {
      // Noted with when it was asked, if the server answered, so the space's
      // refusals follow this tree (#1354, `followTrees`).
      const read: ServedTree = { asked: 0, served: false };
      try {
        const tree = await spaceTree(
          tools,
          spaceId,
          live(tools),
          lostSince(tools.connection),
          read,
        );
        if (read.served) noteAsked(tree, read.asked);
        return tree;
      } catch (error) {
        // Marked as it comes, even from a load given up since (#1354).
        if (read.asked && refusal(error)) noteSpaceRefused(tools.ctx, spaceId, read.asked);
        throw error;
      }
    }),
    untitledTree,
  );
  return {
    ...options,
    // What React Query keeps for a tree is noted with when the server last gave it (`noteAsked`).
    structuralSharing: (before: unknown, next: unknown) => {
      const kept = options.structuralSharing(before, next);
      carryAsked(next, kept);
      return kept;
    },
  };
}

/** Whether, and when, a tree's read asked the server itself. */
type ServedTree = { asked: number; served: boolean };

/**
 * A space's tree as the server has it, without the changes waiting on this
 * phone: from the server, or offline as kept. Under the tree's key, so what
 * reloads the tree (`treeChanged`, the tree-change stream) reloads it too.
 * For "theirs" in a rename someone else changed meanwhile (#1407), which a
 * change waiting behind it, such as a delete, mustn't hide or change.
 */
export const servedTreeOptions = (tools: PagesTools, spaceId: SpaceId) => ({
  queryKey: ['tree', spaceId, 'served'],
  // Its pages' titles only while the phone trusts what it did as it was read (#1463).
  ...titled(
    () => tools.ctx.trust,
    () => servedTree(tools, spaceId),
    (served) => ({ ...served, tree: untitledTree(served.tree) }),
  ),
});

async function servedTree(
  tools: PagesTools,
  spaceId: SpaceId,
): Promise<{ tree: Tree; fromServer: boolean }> {
  // Whether the server gave it, this time, not what the phone kept, which
  // may be older than a refusal since.
  let fromServer = false;
  const tree = await orKept(
    live(tools),
    async () => {
      const loaded = await tools.library.loadTree(tools.ctx, spaceId);
      fromServer = true;
      return loaded;
    },
    () => tools.library.keptTree(tools.ctx, spaceId),
    tools.library,
    lostSince(tools.connection),
  );
  return { tree, fromServer };
}

/**
 * A space's tree as the phone shows it: from the server (`fromServer`), or
 * what's kept, with the changes waiting on this phone (`withQueued`), as the
 * web's `treeQuery` shows them, folders and pages made here and not sent
 * yet included (#1240). A space the phone never kept the tree of, with
 * something made in it here, is a tree of its own with that in it
 * (`bareTree`). The Pages tab's tree and the editor's links both read it so.
 */
export async function spaceTree(
  tools: PagesTools,
  spaceId: SpaceId,
  fromServer: boolean,
  lost: () => void = () => {},
  /** Told when the server was asked, and whether it answered. */
  read?: ServedTree,
): Promise<Tree> {
  const { ctx, library } = tools;
  // A queue that can't be read shows the tree as the server has it.
  const entries = (await ctx.keptContent?.queue.entries().catch(() => [])) ?? [];
  const tree = await orKept(
    fromServer,
    async () => {
      if (read) read.asked = tick();
      const loaded = await library.loadTree(ctx, spaceId);
      if (read) read.served = true;
      return loaded;
    },
    async () => {
      try {
        return await library.keptTree(ctx, spaceId);
      } catch (error) {
        // Not kept yet, as a space listed just before the phone went
        // offline: what was made in it here still shows, in a tree of its own.
        const bare = error instanceof library.NotKept ? bareTree(tools, spaceId, entries) : null;
        if (bare) return bare;
        throw error;
      }
    },
    library,
    lost,
  );
  return library.withQueued(tree, spaceId, entries);
}

/**
 * A space's tree with nothing in it but the space, as the kept space list
 * has it, for one whose tree the phone never kept: only where something was
 * made in it on this phone, which the queue then puts in it. Null otherwise.
 */
function bareTree(
  tools: PagesTools,
  spaceId: SpaceId,
  entries: readonly { kind: string; spaceId: string; newPage?: unknown }[],
): Tree | null {
  const made = entries.some(
    (entry) =>
      entry.spaceId === spaceId &&
      (entry.kind === 'folder' || (entry.kind === 'page' && entry.newPage)),
  );
  if (!made) return null;
  let space;
  try {
    space = tools.library.keptSpaceList(tools.ctx).spaces.find((each) => each.id === spaceId);
  } catch {
    return null;
  }
  if (!space) return null;
  const { id, role, canPublish, permissionVersion, metadata } = space;
  return {
    space: { id, role, canPublish, permissionVersion, metadata },
    shares: [],
    folders: [],
    pages: [],
    agentActivity: null,
  };
}

/**
 * Load a space's tree again after something changed it here. A first load
 * still running is given up first: invalidating alone would take its
 * answer, read before the change, as fresh.
 */
export const treeChanged = (queries: QueryClient, spaceId: string): Promise<void> =>
  reloaded(queries, ['tree', spaceId]);

/** `queryKey` loaded again after a change, as `treeChanged`: a first load still running is given up first. */
export async function reloaded(queries: QueryClient, queryKey: readonly unknown[]): Promise<void> {
  if (queries.getQueryData(queryKey) === undefined) await queries.cancelQueries({ queryKey });
  else {
    // Under it, a first load of its own still running, as a space's tree as
    // served beside its tree (#1407): given up too.
    const first = queries
      .getQueryCache()
      .findAll({ queryKey })
      .filter((query) => query.state.data === undefined);
    await Promise.all(
      first.map((query) => queries.cancelQueries({ queryKey: query.queryKey, exact: true })),
    );
  }
  await queries.invalidateQueries({ queryKey });
}

/** The changes waiting on this phone (its queue), as the sheet in the tree reads them. */
export const queueQuery = (tools: PagesTools) => ({
  queryKey: ['queue'],
  queryFn: async () => (await tools.ctx.keptContent?.queue.entries()) ?? [],
});

/**
 * Whether this person acts as an owner of the space, deleting and moving
 * anywhere in it, as the web's `mayDelete` and `movesAsOwner`: an owner who
 * has confirmed who added them (protocol section 6.5), or one offline while
 * that waits for the server. Asked of owners only.
 */
export function useOwnerActs(tools: PagesTools, spaceId: SpaceId, owner: boolean): boolean {
  const check = useQuery({
    queryKey: ['adder-to-confirm', spaceId],
    queryFn: () => tools.library.manage.adderToConfirm(tools.ctx, spaceId),
    enabled: owner && live(tools),
  });
  // Refused for want of a session: the phone signs out, as anywhere.
  useSignedOutBy(check);
  if (!owner) return false;
  if (check.data !== undefined && !check.isError) return !check.data;
  // Checking, or no answer from the server: offline, a delete waits on this
  // phone and goes to the trash, where an owner can restore it (#330).
  const checking = check.isPending || (check.isError && noServerAnswer(check.error));
  return checking && !live(tools);
}

function TreeScreen({ route, navigation }: NativeStackScreenProps<PagesParams, 'Tree'>) {
  const colors = useColors();
  const styles = useStyles();
  const tools = useTools();
  const { library, words } = tools;
  const { spaceId, folderId } = route.params;
  const [asking, ask] = useAskingFirst(tools.connection);
  const query = useQuery(treeOptions(tools, spaceId));
  // The pages with a public link, marked on their rows as the web's tree marks them (#1356).
  const publicPages = usePublicPages(tools, spaceId);
  // The page or folder whose sheet is open, from a long press on its row
  // (#1241), or the folder shown here, or the top, from the header's "…" (#1300).
  const [target, setTarget] = useState<Target | null>(null);
  const closeSheet = useCallback(() => setTarget(null), []);
  const manage = useManage(tools, spaceId);
  // Who may manage the space's members and groups (#1261), as the web's space menu.
  const standing = useOwnerStanding(tools, spaceId, shownData(query));
  // The folder shown here, or the top of the space, as its "…" acts on it.
  const shownFolder = shownData(query)?.folders.find((each) => each.id === folderId);
  const headerTarget: Target | null =
    folderId === null
      ? { kind: 'top', spaceId }
      : shownFolder
        ? {
            kind: 'node',
            acting: {
              spaceId,
              id: folderId,
              kind: 'folder',
              name: route.params.title,
              parentId: shownFolder.parentId,
            },
          }
        : null;
  const headerOffers = headerTarget ? manage.offersFor(headerTarget).length > 0 : false;
  // **Filter pages**, and the marks on rows, as the web's sidebar has them (#1245).
  const [filter, setFilter] = useState('');
  const queue = useQuery(queueQuery(tools));
  // A folder's pages as a list or a table, as the web's folder view (#1246).
  const view = useFolderView(tools, spaceId, folderId);
  const table = view?.layout === 'table' && folderId !== null;
  // The filter narrows the list only: the table lists all of the folder's pages.
  const filtering = table ? '' : filter;
  const rows = useMemo(
    () =>
      query.data
        ? treeRows(query.data, folderId, filtering, library, unnamedIn(words), queue.data ?? [])
        : [],
    [query.data, folderId, filtering, library, words, queue.data],
  );
  const pageOrder = useMemo(
    () => rows.filter((row) => row.kind === 'page').map((row) => row.id),
    [rows],
  );
  // In the table, the folder's own folders still list above it.
  const listed = table ? rows.filter((row) => row.kind === 'folder') : rows;
  // The name as the tree now has it, which may have changed since the row was tapped.
  const name = query.data ? placeName(query.data, folderId, unnamedIn(words)) : null;
  // The space's trash, at its top, for its owner, who alone has one (#1242).
  const owner = folderId === null && shownData(query)?.space?.role === 'owner';
  const headerNow = useRef(headerTarget);
  headerNow.current = headerTarget;
  // Name and look… and Delete space…, in the top's "…", as the web's space menu (#1243).
  const spaceItems = useSpaceMenu({
    tools,
    spaceId,
    tree: shownData(query),
    owner: folderId === null && standing === 'owner',
    onPick: (action) =>
      action === 'moveInto' || action === 'copyInto'
        ? navigation.push('MoveSpace', { spaceId, ...(action === 'copyInto' && { copy: true }) })
        : navigation.push(action === 'look' ? 'SpaceLook' : 'DeleteSpace', { spaceId }),
  });
  const actionsShown = headerOffers || spaceItems.length > 0;
  useEffect(() => {
    const title = name ?? route.params.title;
    navigation.setOptions({
      title,
      headerRight: () => (
        <View style={styles.headerButtons}>
          {/* Share… for this folder, or the space at its top (#1260). */}
          <ShareTreeButton
            tools={tools}
            spaceId={spaceId}
            folderId={folderId}
            onShare={(rootId, shareTitle) =>
              navigation.push('Share', { spaceId, rootId, title: shareTitle })
            }
          />
          {/* Members and owners, at the space's top, as the web's space menu (#1261). */}
          {folderId === null && standing === 'owner' && (
            <Pressable
              testID="tree-members"
              accessibilityRole="button"
              accessibilityLabel={words.sharing.membersButton}
              onPress={() => navigation.push('Members', { spaceId })}
              hitSlop={12}
            >
              <Ionicons name="people-outline" size={22} color={colors.primary} />
            </Pressable>
          )}
          {owner && (
            <Pressable
              testID="tree-trash"
              accessibilityRole="button"
              accessibilityLabel={words.trash.title}
              onPress={() => navigation.push('Trash', { spaceId, title })}
              hitSlop={12}
            >
              <Ionicons name="trash-outline" size={22} color={colors.primary} />
            </Pressable>
          )}
          {/* The folder shown here, or the top, and what may be done to it (#1300, #1243). */}
          {actionsShown && (
            <Pressable
              testID="tree-actions"
              accessibilityRole="button"
              accessibilityLabel={filled(words.manage.actionsFor, {
                name: isolated(shown(title)),
              })}
              onPress={() => setTarget(headerNow.current)}
              hitSlop={12}
            >
              <Ionicons name="ellipsis-horizontal" size={22} color={colors.primary} />
            </Pressable>
          )}
        </View>
      ),
    });
  }, [
    name,
    route.params.title,
    navigation,
    owner,
    actionsShown,
    spaceId,
    folderId,
    words,
    tools,
    standing,
  ]);
  const list = (
    <Loaded query={query}>
      {() => (
        <ScrollView
          testID="tree"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <Refresh
              refreshing={query.isRefetching || asking}
              refresh={() => void ask(() => void query.refetch())}
            />
          }
        >
          <OfflineNote />
          {/* Who added you as an owner, asked at the space's top (#1262). */}
          {folderId === null && (
            <OwnerConfirm tools={tools} spaceId={spaceId} tree={shownData(query)} atTop />
          )}
          {view && <LayoutSwitch tools={tools} view={view} />}
          {/* The filter narrows the tree's list; the table lists the folder's pages. */}
          {!table && (
            <TextInput
              testID="tree-filter"
              style={styles.filter}
              value={filter}
              onChangeText={(text) => {
                noteActivity();
                setFilter(text);
              }}
              placeholder={words.treeExtras.filter}
              placeholderTextColor={colors.muted}
              accessibilityLabel={words.treeExtras.filter}
              autoCapitalize="none"
              autoCorrect={false}
              clearButtonMode="while-editing"
              returnKeyType="search"
            />
          )}
          {rows.length === 0 && !table && (
            <Text style={styles.empty}>
              {filtering.trim() !== ''
                ? words.treeExtras.noMatch
                : folderId === null
                  ? words.pages.noPages
                  : words.pages.emptyFolder}
            </Text>
          )}
          <View style={listed.length > 0 && styles.group}>
            {listed.map((row, index) => (
              <NodeItem
                key={row.id}
                row={row}
                spaceId={spaceId}
                marks={words.treeExtras}
                publicLink={row.kind === 'page' && !!publicPages?.has(row.id)}
                publicLabel={words.pageLinks.marker}
                last={index === listed.length - 1}
                actionsLabel={filled(words.manage.actionsFor, { name: isolated(row.name) })}
                onLongPress={() =>
                  setTarget({
                    kind: 'node',
                    acting: {
                      spaceId,
                      id: row.id,
                      kind: row.kind,
                      name: row.name,
                      parentId: row.parentId,
                    },
                  })
                }
                onPress={() =>
                  row.kind === 'folder'
                    ? navigation.push('Tree', { spaceId, folderId: row.id, title: row.name })
                    : navigation.push('Page', {
                        spaceId,
                        pageId: row.id,
                        title: row.name,
                        emoji: row.emoji,
                        ...titleTrust(query.data),
                      })
                }
              />
            ))}
          </View>
          {table && query.data && (
            <FolderTable
              tools={tools}
              spaceId={spaceId}
              folderId={folderId}
              tree={query.data}
              order={pageOrder}
              view={view}
              openPage={({ pageId, title, draft }) =>
                navigation.push('Page', {
                  spaceId,
                  pageId,
                  title,
                  emoji: null,
                  ...(draft && { view: 'draft' as const }),
                })
              }
            />
          )}
          {/* The space's latest agent edit, at the top of what this person sees of
              it, as the web's sidebar has it (#1266): the space's top, or a folder
              shared with them, opened from the places list. */}
          {(folderId === null || route.params.top === true) && (
            <AgentActivityCard
              tools={tools}
              tree={shownData(query)}
              onOpen={(page) =>
                navigation.push('Page', {
                  spaceId,
                  pageId: page.pageId,
                  title: page.title,
                  emoji: null,
                  ...titleTrust(query.data),
                  ...(page.draftOnly && { view: 'draft' as const }),
                })
              }
            />
          )}
        </ScrollView>
      )}
    </Loaded>
  );
  const sheet = target ? (
    <ManageSheet
      tools={tools}
      target={target}
      extra={spaceItems}
      close={closeSheet}
      // A row's sheet while the filter hides the rows around it; not the header's.
      filtered={filtering.trim() !== '' && target.kind === 'node' && target.acting.id !== folderId}
      moveTo={(acting, copy) => navigation.push('Move', { ...acting, ...(copy && { copy }) })}
      restyle={(acting) =>
        navigation.push('FolderLook', { spaceId, folderId: acting.id as FolderId })
      }
      share={(acting) =>
        navigation.push('Share', {
          spaceId,
          rootId: acting.id as FolderId,
          title: shareTitle(words, acting.name),
        })
      }
      // Export… and Import… for a folder, or the space at its top (#1273).
      transfer={(action, acting, top) => {
        const folder = top ? {} : { folderId: acting.id as FolderId };
        if (action === 'export')
          navigation.push('Export', { spaceId, ...folder, name: acting.name });
        else
          navigation.push('Import', {
            spaceId,
            folderId: top ? null : (acting.id as FolderId),
            name: acting.name,
          });
      }}
      // The folder shown here deleted from its own "…": back to where it was.
      done={(action) => {
        if (action === 'delete' && target.kind === 'node' && target.acting.id === folderId) {
          // Only this folder's screen, wherever the stack is now: one opened
          // meanwhile stays where it is.
          const state = navigation.getState();
          const routes = state.routes.filter((each) => each.key !== route.key);
          if (routes.length < state.routes.length) {
            navigation.reset({ ...state, routes, index: routes.length - 1 });
          }
        }
      }}
    />
  ) : null;
  return (
    <>
      {list}
      {sheet}
      {/* A table cell's sheet, kept whatever the tree does meanwhile (#1246). */}
      {view && folderId !== null && (
        <FolderCellSheet
          tools={tools}
          spaceId={spaceId}
          folderId={folderId}
          view={view}
          tree={shownData(query)}
          openPage={({ pageId, title, draft, trustAt }) =>
            navigation.push('Page', {
              spaceId,
              pageId,
              title,
              ...(trustAt !== undefined && { trustAt }),
              emoji: null,
              ...(draft && { view: 'draft' as const }),
            })
          }
        />
      )}
    </>
  );
}

/** What opening a page came to: the page read, or why there is nothing to read. */
/** A page as the screen shows it, to its actions too (`PageActions`). */
export type OpenedPage = Extract<Opened, { kind: 'page' }>;

/** The page's state as it opened (`PageState`), whether its version opened or not; null for none. */
function stateOf(opened: Opened | undefined): PageState | null {
  if (opened?.kind === 'page') return opened;
  if (opened?.kind === 'newer') return opened.state;
  return null;
}

type Opened =
  | (PageState & {
      kind: 'page';
      /** When it was asked for (`tick`): shown only if after what the server took away since. */
      asked: number;
      title: string;
      read: ReadPage;
      /** What `read` was read from: the text, and the files as the reader takes them. */
      source: { markdown: string; files: string };
      /**
       * Whether `read` is an older text's, kept as the text differs from it
       * only in its tasks' boxes, which the reader's script shows as they
       * are now (`wikistowTasks`), so a tick's publication doesn't draw the
       * page again.
       */
      boxesOnly: boolean;
      /** The version shown (`pageView`): the publication's, for ticks. */
      revision: string;
      /** What was ticked offline, shown over the publication it was ticked on (`ticksWaiting`). */
      ticked: { version: number } | null;
      /** The page's own ID, whose texts its ticks showed (`shownWithTicks`). */
      pageId: string;
      /** Anything of the page's waits in this phone's queue, which holds a tick (`ticksOnly`). */
      waitingAny: boolean;
      images: Map<string, string>;
      /** Its banner and image icon (`coverOf`), their images in `images` where fetched. */
      cover: ShownCover;
      attachments: Listed[];
      /** The version's files, as the sheet that opens one reads them (`useFileSheet`). */
      files: AttachmentRef[];
      /** The version's extensions, whose link table resolves its wikilinks. */
      extensions: Record<string, unknown>;
      /** Shown from this person's change waiting on this phone, not yet sent. */
      onDevice: boolean;
      /** The version shown, and the region it opened in, which its comments go by. */
      version: { revisionId: RevisionId; region: Region | null };
      /**
       * What the phone trusted as it opened (`TrustStore.narrowed`): once
       * that narrows, as after a decline, the text isn't shown until a load
       * checks it against the keys trusted now (#1348).
       */
      trustAt: number;
    })
  /** Nothing published yet, for someone who reads only the publication. */
  | { kind: 'empty'; asked: number }
  /** The version asked for was saved by a newer version of WikiStow; its switch stays. */
  | { kind: 'newer'; asked: number; state: PageState }
  /** Moved to another space, where this person can open it. */
  | { kind: 'moved'; spaceId: SpaceId; pageId: PageId };

/**
 * For each session, the pages the server refused since they were kept, as
 * after a share ended, with the refusal: offline, what's kept of them isn't
 * shown, until the server opens them again.
 */
const denials = new WeakMap<ClientContext, Map<string, ApiError>>();
const deniedIn = (ctx: ClientContext) => {
  let found = denials.get(ctx);
  if (!found) denials.set(ctx, (found = new Map()));
  return found;
};

/** For each session, when the newest answer taken of each page was asked for. */
const newestAsked = new WeakMap<ClientContext, Map<string, number>>();
/**
 * Whether the server's answer to a request made at `asked` is the newest
 * asked for, and not given up: a load cancelled, or overtaken by a later
 * one, mustn't undo what that one found.
 */
function newestAnswer(
  ctx: ClientContext,
  pageId: string,
  asked: number,
  signal: AbortSignal | undefined,
): boolean {
  if (signal?.aborted) return false;
  let found = newestAsked.get(ctx);
  if (!found) newestAsked.set(ctx, (found = new Map()));
  if ((found.get(pageId) ?? 0) > asked) return false;
  found.set(pageId, asked);
  return true;
}

/**
 * Open the page as the web does: its info (`loadPage`), then its shown
 * version, the draft for someone who has one, else the publication, or for
 * an editor of a copy unpublished here its last publication (as the web's
 * `isUnpublishedCopy`); each from what's kept first (`openRevisionOf`).
 * Offline, both from what's kept. Its images are read too, kept ones from
 * the phone, and offline only those: one not kept shows as not loaded at
 * once, rather than after a request that can't be answered.
 */
/**
 * The page's info, from the server, or offline from what's kept; and what
 * the server answered of access to it, followed at once (`withdraw`,
 * `keepAccess`): a refusal, a downgrade to reader, access given back. Or
 * where the page moved, for someone who can open it there.
 */
/** `pageInfo`, as the Edit screen is given it. */
export type PageInfoOf = typeof pageInfo;
export type { PageInfo, PageState };

export async function pageInfo(
  tools: PagesTools,
  spaceId: SpaceId,
  pageId: PageId,
  signal?: AbortSignal,
): Promise<
  | {
      kind: 'info';
      info: ReturnType<PagesLibrary['keptPageInfo']>;
      served: boolean;
      asked: number;
      /** Made on this phone and not sent yet: its info is its change's (`queuedPageInfo`). */
      made: boolean;
    }
  | { kind: 'moved'; spaceId: SpaceId; pageId: PageId }
> {
  const { ctx, library } = tools;
  // Made on this phone, offline or with no answer, and not made on the
  // server yet: what it is comes from its change, as the web's page reads it.
  const entry = await ctx.keptContent?.queue.entry(pageId).catch(() => null);
  const made = entry?.kind === 'page' ? library.queuedPageInfo(entry) : null;
  if (made) return { kind: 'info', info: made, served: false, asked: tick(), made: true };
  const online = live(tools);
  const denied = deniedIn(ctx);
  let info;
  // Whether the server gave the page's info, rather than what's kept stood in.
  let served = false;
  // What the server answered, if it refused: not a refusal noted before,
  // which what's kept stands in with.
  let answeredWith: unknown = null;
  // When it was asked for, and when the server answered (`tick`).
  const asked = tick();
  let at = asked;
  try {
    info = await orKept(
      online,
      async () => {
        try {
          // With whether a discard left the draft as the publication, as the web asks (#945).
          const answer = await library.loadPage(ctx, pageId, { restored: true });
          served = true;
          return answer;
        } catch (error) {
          answeredWith = error;
          throw error;
        }
      },
      () => {
        // Refused by the server since it was kept, and not listed by it
        // since: not shown from what's kept either.
        const refusal = denied.get(pageId);
        if (refusal && accessOfPage(ctx, pageId)?.refused) throw refusal;
        return library.keptPageInfo(ctx, pageId);
      },
      library,
      lostSince(tools.connection),
    );
    at = tick();
  } catch (error) {
    at = tick();
    if (!online || !refusal(error) || error !== answeredWith) throw error;
    // Taken only as the newest answer; where the page went is asked either
    // way, so a load whose refusal a newer one took still follows a move.
    if (newestAnswer(ctx, pageId, asked, signal)) {
      // Noted first, and off the screen at once: the old copy isn't shown,
      // from what's kept either, wherever the page went.
      denied.set(pageId, error);
      withdraw(ctx, pageId, true, { refused: true, at, asked });
      // What's kept follows at once, for a later session offline too, then
      // the space kept afresh.
      // In the space it's kept in, which a link may not name, as one from
      // before the page moved.
      // Or, kept no more after a refusal before, where that one held it.
      let keptIn = accessOfPage(ctx, pageId)?.spaceId ?? spaceId;
      try {
        keptIn = library.keptPageInfo(ctx, pageId).spaceId;
      } catch {
        // Not kept: as held.
      }
      await keepAccess(ctx, keptIn, pageId, { refused: true }, at).catch(() => {});
      tools.keepSpace(keptIn);
      if (keptIn !== spaceId) tools.keepSpace(spaceId);
    }
    // Moved to another space, where this person can open it: there instead.
    const place =
      error.status === 404
        ? await library.movedTo(ctx, { spaceId, nodeId: pageId }).catch(() => null)
        : null;
    if (place?.kind === 'page')
      return { kind: 'moved', spaceId: place.spaceId, pageId: place.nodeId };
    throw error;
  }
  // An answer given up, or older than one already taken, changes nothing:
  // it may be from before a share changed.
  if (served && newestAnswer(ctx, pageId, asked, signal)) {
    denied.delete(pageId);
    // Another role than what's kept says, as a share changed: what's kept
    // follows at once, so a later session offline doesn't show what was.
    let keptRole: string | null = null;
    try {
      keptRole = library.keptPageInfo(ctx, pageId).role;
    } catch {
      keptRole = null;
    }
    // A draft shown before goes at once, while the publication opens.
    withdraw(ctx, pageId, info.role === 'reader', { at, asked });
    const held = accessOfPage(ctx, pageId);
    let changed = keptRole !== null && keptRole !== info.role;
    if (info.role === 'reader') {
      // Held for every reader, a page the keeper is keeping for the first
      // time too; written only where what's kept shows otherwise.
      if (held?.refused || (held && held.spaceId !== info.spaceId)) changed = true;
      await keepAccess(
        ctx,
        info.spaceId,
        pageId,
        { refused: false, publishedHead: info.heads.publishedHead },
        at,
      ).catch(() => {});
    } else if (accessRestored(ctx, pageId, at)) {
      changed = true;
    }
    if (changed) tools.keepSpace(info.spaceId);
  }
  return { kind: 'info', info, served, asked, made: false };
}

/**
 * Ask the server at once about a page being loaded, as when its space
 * changed: access taken away is followed without waiting on the load's
 * images, whose result, asked for before, isn't shown after it.
 */
export function checkOpenPage(tools: PagesTools, spaceId: SpaceId, pageId: PageId): void {
  if (live(tools)) void pageInfo(tools, spaceId, pageId).catch(() => {});
}

/**
 * `extensions` with the pages picked for links (`picks`, by key) in its
 * link table, over its own entries, as the save that sends them writes
 * them (`linkChoices`).
 */
function withPicks(
  extensions: Record<string, unknown>,
  picks: Record<string, string>,
  /** Its table as the client reads it (`linkTableOf`): empty for none, or one it can't. */
  table: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const keys = Object.keys(picks);
  if (keys.length === 0) return extensions;
  // A table this app can't read (another format, or malformed) is left as
  // it is; an empty one of its own takes the picks.
  const raw = extensions[LINKS] as { format?: unknown; links?: unknown } | null | undefined;
  const readable = raw === undefined || (raw?.format === 1 && Array.isArray(raw.links));
  if (!readable || (table.size === 0 && Array.isArray(raw?.links) && raw.links.length > 0)) {
    return extensions;
  }
  const kept = [...table].filter(([key]) => !keys.includes(key));
  return {
    ...extensions,
    [LINKS]: {
      format: 1,
      links: [
        ...kept.map(([key, pageId]) => ({ key, pageId })),
        ...keys.map((key) => ({ key, pageId: picks[key] })),
      ],
    },
  };
}
const LINKS = 'wikistow.links';

/**
 * `markdown` read for the reader, or the read `before` took, the page as
 * the screen shows it now, where that was read from the same text and
 * files: its mark (`ReadPage.mark`) stays with it, so the document drawn
 * from it is the same, and the page isn't drawn again, its place lost,
 * when it loads again unchanged, as after another page's save. Kept no
 * longer than the screen's own copy of the page.
 */
function readAgain(
  before: Opened | undefined,
  markdown: string,
  attachments: Listed[],
  library: PagesLibrary,
): { read: ReadPage; source: { markdown: string; files: string }; boxesOnly: boolean } {
  const files = JSON.stringify(attachments);
  if (
    before?.kind === 'page' &&
    before.source.markdown === markdown &&
    before.source.files === files
  ) {
    return { read: before.read, source: before.source, boxesOnly: before.boxesOnly };
  }
  // A text this phone's own ticks showed, as their publication: the same
  // read, its boxes shown as they are now by the reader's script. Any other
  // text is read afresh, one that differs only in its boxes too, as two
  // same-named sections someone swapped, whose boxes a tap mustn't name.
  if (
    before?.kind === 'page' &&
    before.source.files === files &&
    shownWithTicks(before.pageId, markdown) &&
    library.reading.onlyBoxesDiffer(before.source.markdown, markdown)
  ) {
    return { read: before.read, source: { markdown, files }, boxesOnly: true };
  }
  return {
    read: readPage(markdown, attachments, library.reader),
    source: { markdown, files },
    boxesOnly: false,
  };
}

async function openPage(
  tools: PagesTools,
  spaceId: SpaceId,
  pageId: PageId,
  /** The view asked for, as the web's `?view=`. */
  view: PageViewName | undefined,
  signal?: AbortSignal,
  /** The page as the screen shows it now, whose read the same text keeps (`readAgain`). */
  before?: Opened,
  /** Told what the load found of the page before its version opens (`PageBasis`). */
  told?: (basis: PageBasis) => void,
  /** What the phone trusted as the load began (`checkedNow`, #1348). */
  trustAt = tools.ctx.trust.narrowed,
): Promise<Opened> {
  const { ctx, library } = tools;
  const online = live(tools);
  const found = await pageInfo(tools, spaceId, pageId, signal);
  if (found.kind === 'moved') return found;
  const { info, served, asked, made } = found;
  // In another space than the link named, as one from before the page
  // moved: opened there, before its version loads, so the screen follows
  // that space's changes.
  if (info.spaceId !== spaceId) return { kind: 'moved', spaceId: info.spaceId, pageId };
  // Offline, a page the server last gave this person to read, and nothing
  // the keeper listed since says otherwise (`access.ts`), reads the
  // publication the server named, whatever the kept tree says: not a
  // draft, nor a publication withdrawn since.
  const holding = served ? undefined : accessOfPage(ctx, pageId);
  const reading = holding && !holding.refused ? holding : null;
  const ref = { spaceId: info.spaceId, pageId };
  const { heads } = info;
  const draft = reading ? null : heads.draftHead;
  // This person's change kept on this phone, not yet sent, is the draft
  // here, as the web's draft view shows it (ADR 0009, decision 7): its
  // text, and its files, which wait in the queue with it.
  // Only where this person sees the draft: one moved to reader since
  // (their kept draft head cleared) reads the publication, and finds the
  // change under You.
  const waiting =
    reading || info.role === 'reader' || !draft
      ? null
      : await (ctx.keptContent?.queue.entryNow(pageId).catch(() => null) ?? null);
  // As the web opens it (`pageView`): the draft when asked for, or for an
  // editor of a page not published; an unpublished copy's last publication
  // for its editors; else the publication. A page held to what the server
  // last gave this person to read opens as a reader's.
  const viewer = { role: reading ? ('reader' as const) : info.role, canPublish: info.canPublish };
  // A change of this person's waiting here is the draft's change, as the
  // web's info for a page with one says, whatever the heads kept say.
  const shownHeads = reading
    ? { ...heads, draftHead: null, publishedHead: reading.publishedHead, draftChanges: false }
    : waiting
      ? { ...heads, draftChanges: true, draftRestored: false }
      : heads;
  // What this load found, before the version opens (#1298).
  const foundHere: Omit<PageBasis, 'lastPublished'> = {
    asked,
    spaceId: info.spaceId,
    // As the server said just now, or, offline, as what's kept says: the
    // draft is edited from what's kept, and saved into the queue.
    // A page made on this phone is this person's to edit until it is sent.
    editable: (served || !online || made) && info.role !== 'reader' && draft !== null,
    waiting: waiting !== null,
    info,
    served,
    viewer,
    heads: shownHeads,
  };
  /** Refused: the page's state this load found stands no longer, until a newer load finds it. */
  const refused = (error: unknown) => {
    if (refusal(error) && !signal?.aborted)
      told?.({ ...foundHere, lastPublished: null, refused: true });
  };
  let lastPublished: string | null = null;
  try {
    lastPublished =
      online && isUnpublishedCopy(viewer, shownHeads)
        ? ((await library.loadHistory(ctx, ref))[0]?.revisionId ?? null)
        : null;
  } catch (error) {
    refused(error);
    throw error;
  }
  const basis: PageBasis = { ...foundHere, lastPublished };
  // Told before the version opens, so a version that fails to keeps the
  // page's switch, notes and actions (#1298); not by a load given up.
  // Not for a page made on this phone, whose state is its change's: one
  // discarded leaves nothing to switch to.
  if (!signal?.aborted && !made) told?.(basis);
  const shown = stateOn(basis, view);
  if (!shown) return { kind: 'empty', asked };
  const { state, revision: shownRevision } = shown;
  const { audience } = state;
  // The draft here is the change waiting, if one does (ADR 0009, decision 7).
  const onDevice = audience === 'draft' && waiting !== null;
  let payload;
  // The version shown and its region, which its comments are checked
  // against (`CommentsPage`): the change's base, for a change waiting here.
  let version: OpenedPage['version'];
  if (onDevice && waiting) {
    payload = waiting.payload;
    version = {
      revisionId: (waiting.basedOn ?? shownRevision) as RevisionId,
      region: waiting.region ?? null,
    };
  } else {
    let revision;
    try {
      revision = await library.openRevisionOf(ctx, ref, audience, shownRevision as RevisionId);
    } catch (error) {
      // Offline, a version the phone didn't keep is not kept, rather than unreachable.
      if (!online && noWord(error)) throw new library.NotKept();
      refused(error);
      throw error;
    }
    if (revision.opened.kind !== 'current') return { kind: 'newer', asked, state };
    payload = revision.opened.payload;
    version = { revisionId: shownRevision as RevisionId, region: revision.region };
  }
  const attachments = payload.attachments.map(({ id, name, mediaType }) => ({
    id,
    name,
    mediaType,
  }));
  // What was ticked offline, waiting as the page's draft with its publish,
  // shows over the publication it was ticked on, as the web's page shows it.
  const ticked =
    audience === 'published' && !onDevice && waiting !== null && viewer.role !== 'reader'
      ? await ticksWaiting(ctx, ref, library, library.reading).catch(() => null)
      : null;
  const markdown = ticked?.markdown ?? payload.markdown;
  const waitingAny =
    viewer.role !== 'reader' &&
    ((await ctx.keptContent?.queue.waiting(pageId).catch(() => null))?.length ?? 0) > 0;
  const { read, source, boxesOnly } = readAgain(before, markdown, attachments, library);
  // A waiting change's own files wait in the queue with it, read from there.
  // Which it holds is told by their names, nothing read (`held`).
  const queued = new Set<string>();
  if (onDevice && !online) {
    const held = await ctx.keptContent?.queue.held(payload.attachments).catch(() => []);
    for (const ref of held ?? []) queued.add(ref.blobHash);
  }
  // The cover's images too, its banner's and its icon's (#1244).
  const cover = library.reader.coverOf(payload);
  const images = await shownImages({
    attachments: payload.attachments,
    shown: read.images,
    cover,
    // Offline, only those kept or queued: one not kept shows as not loaded at once.
    here: online
      ? undefined
      : (attachment) =>
          !!ctx.keptContent?.hasBlob(attachment.blobHash) || queued.has(attachment.blobHash),
    read: (attachment) => library.readAttachment(ctx, ref, audience, attachment),
    signal,
  });
  return {
    ...state,
    kind: 'page',
    asked,
    title: payload.title,
    read,
    source,
    boxesOnly,
    revision: shownRevision,
    ticked: ticked && { version: ticked.version },
    pageId,
    waitingAny,
    images,
    cover,
    attachments,
    files: payload.attachments,
    // A waiting change's links mean the pages picked for them, as its editor shows them.
    extensions: onDevice
      ? withPicks(
          payload.extensions,
          waiting.picks,
          library.reader.linkTableOf({ extensions: payload.extensions as never }),
        )
      : payload.extensions,
    onDevice,
    version,
    trustAt,
  };
}

/**
 * Whether what the server took away (`taken`) hides `data`, the page as
 * shown, asked for at `asked` (`stateGone`).
 */
function goneSince(
  taken: ReturnType<typeof takenAway>,
  data: Opened | undefined,
  asked: number | undefined,
): boolean {
  return data !== undefined && data.kind !== 'moved' && stateGone(taken, stateOf(data), asked);
}

/**
 * Whether `error` refuses the version a Page screen loads: gone, closed to
 * this person, or signed out (#1417, `followRefusals`).
 */
export const versionRefusal = (error: unknown): boolean =>
  refusal(error) || failureOf(error) === 'signedOut';

/** The refusals of the version query `queryKey` (#1417, `followRefusals`). */
function useOwnRefusals(queries: QueryClient, queryKey: readonly unknown[]): Refusals {
  const cache = queries.getQueryCache();
  const hash = hashKey(queryKey);
  const subscribe = useCallback((listener: () => void) => onRefusals(cache, listener), [cache]);
  return useSyncExternalStore(subscribe, () => refusalsOf(cache, hash));
}

/**
 * The page's actions offered while no version of it shows (#1298): Edit,
 * Open in browser, and the switch, which went with the pills (#1502).
 */
const WITHOUT_VERSION: ReadonlySet<string> = new Set([
  'edit',
  'in-browser',
  'view-draft',
  'view-published',
]);

/** The Published / Draft switch's actions, in the menu (#1502). */
const SWITCH: ReadonlySet<string> = new Set(['view-draft', 'view-published']);

/** A page with no link table. */
const NO_TABLE: ReadonlyMap<string, string> = new Map();

/**
 * A page, as the reader shows it (`reader.ts`), in a WebView with no script
 * but the reader's own (`useReaderScript`).
 * A link to another page opens it here; any other link opens in the
 * browser, and the WebView loads nothing else.
 */
function PageScreen({ route, navigation }: NativeStackScreenProps<PagesParams, 'Page'>) {
  const styles = useStyles();
  // The reader's page is drawn in the app's palette (#1263). A palette
  // chosen while it shows restyles it in place (below), so the page isn't
  // drawn afresh: where it was read and what was opened in it stay.
  const colors = useColors();
  const { palette } = colors;
  const paletteNow = useRef(palette);
  paletteNow.current = palette;
  // And a plugin's theme over it (#1270), restyled in place alike.
  const themeNow = useRef(themeStyle(colors));
  themeNow.current = themeStyle(colors);
  const tools = useTools();
  const { library, words, server, openInBrowser } = tools;
  const { spaceId, pageId, title, emoji, view, moved, thread, heading } = route.params;
  // Under its space, so the space's changes load it again (`useFollowing`).
  // What the page's loads found of it before its version, kept apart from
  // each version's load, as the web's page info is (#1298): never fetched
  // itself, only told by those loads.
  const basisKey = ['page', spaceId, pageId, 'basis'];
  const query = useQuery({
    queryKey: ['page', spaceId, pageId, view ?? null],
    // Checked under the keys trusted as it ends (#1348).
    queryFn: ({ signal, client }) =>
      checkedNow(
        () => tools.ctx.trust,
        (trustAt) =>
          openPage(
            tools,
            spaceId,
            pageId,
            view,
            signal,
            client.getQueryData<Opened>(['page', spaceId, pageId, view ?? null]),
            (found) =>
              client.setQueryData<PageBasis>(basisKey, (before) => newerBasis(before, found)),
            trustAt,
          ),
      ),
  });
  const { data: basis } = useQuery<PageBasis>({
    queryKey: basisKey,
    queryFn: skipToken,
    enabled: false,
  });
  // When this screen opened the page, on the clock loads are asked on
  // (`tick`): only what a load it started found counts, never an earlier
  // visit's, which access may have changed since unheard.
  const openedOn = useRef<{ pageId: PageId; at: number } | null>(null);
  if (openedOn.current?.pageId !== pageId) openedOn.current = { pageId, at: tick() };
  const since = openedOn.current.at;
  // A draft the server took away isn't drawn while the publication opens.
  useSyncExternalStore(onWithdrawn, withdrawnCount);
  // Drawn again as the connection comes and goes: what needs the server says so.
  useSyncExternalStore(tools.connection.subscribe, () => live(tools));
  // Asked in the screen itself, which goes with it, as Unpublish asks.
  const [asking, askHere, cancelAsking] = useConfirm(words);
  const queries = useQueryClient();
  // Withdrawn, unless the keeper since kept the page from a tree the server listed after.
  // What the server took away since the page shown was asked for isn't
  // drawn, the cached copy included, until a newer one has opened.
  const taken = takenAway(tools.ctx, pageId);
  const data = query.data;
  const gone = goneSince(taken, data, data?.kind === 'moved' ? undefined : data?.asked);
  const refusedHere = taken?.refused === true && query.data?.kind !== 'page';
  // Text checked before whom the phone trusts narrowed, as after a decline,
  // isn't shown until a load checks it again (#1348): not while that load
  // runs, nor if it fails, whatever the failure.
  // The queries load again as it narrows (`recheckOnNarrowing`).
  const trustNow = useTrustNow(tools.ctx);
  const unchecked = data?.kind === 'page' && !checkedUnder(data.trustAt, trustNow);
  // As the reader shows it (`shownData`): not a load the phone can no longer show, as offline before it was kept.
  const opened = gone || unchecked ? undefined : shownData(query);
  const pageSpace = opened?.kind === 'page' ? opened.spaceId : spaceId;
  // A Publish of this phone's for the page, followed from the queue itself,
  // apart from the page's load, which may be a read from before it changed.
  // The page's state on the view asked for, from what its loads found,
  // while no version of it shows: one still opening after a switch, or one
  // that failed to, keeps the switch, notes and actions, as the web keeps
  // its pills (#1298). Not once the server refused the page, nor when what
  // it took away since hides it.
  const basisState = useMemo(
    () => (basis ? (stateOn(basis, view)?.state ?? null) : null),
    [basis, view],
  );
  // The refusals of this screen's own version query (#1417), recorded as
  // each of its loads settles, from before the screen opened too
  // (`followRefusals`): one stands through a retry that merely fails, which
  // replaces the query's error, until a load opens it. Another screen's
  // refusal of another version of the page, which notes the shared basis,
  // never counts here.
  const own = useOwnRefusals(queries, ['page', spaceId, pageId, view ?? null]);
  const versionRefused = own.refused || (query.error !== null && versionRefusal(query.error));
  // Each refusal while one stands closes again what is open (#1417).
  const refusals = own.refused ? own.count : 0;
  // The page's state from its basis, while no version shows (#1298): not
  // once a load since this screen opened was refused, here or on another
  // screen of the page.
  const standing =
    basis &&
    basisState &&
    basis.asked > since &&
    !basis.refused &&
    !versionRefused &&
    !stateGone(taken, basisState, basis.asked)
      ? basisState
      : null;
  // The page's state as known, its version shown or not. While ticks made
  // here wait to be saved, a version not shown keeps none (`openedState`
  // below), as main: the draft waits for them, and so do its actions.
  const knownState = opened !== undefined ? stateOf(opened) : standing;
  const publishes = useQueuedPublish(
    tools.ctx,
    pageId,
    knownState !== null && knownState.viewer.role !== 'reader',
    // Read again with each load of the page, as well as on the queue's events.
    query.dataUpdatedAt,
  );
  // Opened here: kept, where the phone keeps only the pages opened on it.
  const shownPage = opened?.kind === 'page';
  useEffect(() => {
    if (shownPage) tools.pageOpened?.({ spaceId: pageSpace, pageId });
  }, [shownPage, pageSpace, pageId, tools]);
  // The space's pages, for its wikilinks: the tree the Pages tab loads.
  const tree = useQuery(treeOptions(tools, pageSpace));
  const resolved = useMemo(
    () =>
      opened?.kind === 'page'
        ? linkedPages(
            opened.read,
            { tree: tree.data ?? null, selfId: pageId, extensions: opened.extensions },
            library.reader,
          )
        : [],
    [opened, tree.data, pageId, library],
  );
  // What values' page links resolve against: the space's pages, then the page's own table.
  const pages = useMemo(
    () => (tree.data ? library.reader.linkablePages(tree.data) : null),
    [tree.data, library],
  );
  const table = useMemo(
    () =>
      opened?.kind === 'page'
        ? library.reader.linkTableOf({ extensions: opened.extensions as never })
        : NO_TABLE,
    [opened, library],
  );
  // Entries of the page's link table the tree doesn't list: a link only to
  // a page a move took where this person can open it, as the web links one.
  // Its body's links', and its values' too (#1316), as the web's
  // `useMovedLinks` looks for every entry the tree doesn't list.
  const absent = useMemo(
    () => [
      ...new Set([
        ...resolved.flatMap((each) => (each?.absent ? [each.pageId] : [])),
        ...library.reader.linksAway(pages, table, pageId),
      ]),
    ],
    [resolved, library, pages, table, pageId],
  );
  const movedPlaces = useMovedPlaces(tools, pageSpace, absent);
  const linked = useMemo(
    () =>
      resolved.map((each) => {
        if (!each?.absent) return each;
        const place = movedPlaces.get(each.pageId);
        return place ? { pageId: place.pageId, spaceId: place.spaceId, title: null } : each;
      }),
    [resolved, movedPlaces],
  );
  // The route's title, the tree's from when it was tapped, only while the
  // phone trusts what it did as the screen opened (#1348): after a
  // narrowing, only a version checked since names the page.
  // As the list that gave it read it, where it says (#1463).
  const openedUnder = useRef(trustNow);
  const titleAt = route.params.trustAt ?? openedUnder.current;
  const routeTitle = checkedUnder(titleAt, trustNow) ? title : '';
  const shownTitle =
    opened?.kind === 'page' ? opened.title.trim() || words.pages.untitled : routeTitle;
  const script = useReaderScript();
  // The read the page is drawn from: an older text's whose boxes alone
  // differ only where the reader's script shows them as they are now; else,
  // as without the script, read afresh.
  const shownRead = useMemo(
    () =>
      opened?.kind !== 'page'
        ? null
        : opened.boxesOnly && script === ''
          ? readPage(opened.source.markdown, opened.attachments, library.reader)
          : opened.read,
    [opened, script, library],
  );
  const showProperties = useShowProperties();
  // The version's state under its title (#1502), as the version opened.
  const shownState = useMemo(
    () => (opened?.kind === 'page' ? statePills(words, opened) : []),
    [opened, words],
  );
  // As the tree lists it now; the row's, until it has.
  const listed = tree.data?.pages.find((page) => page.id === pageId);
  const shownEmoji = listed ? listed.emoji : emoji;
  // The palette a version of the page is drawn in: the one shown when it
  // first was. The same version loaded again, as on coming back to the app,
  // then draws the same page, which the WebView doesn't load afresh; a
  // palette chosen since is put in place (`restyle`).
  const drawnMark = opened?.kind === 'page' ? opened.read.mark : null;
  const drawnPalette = useMemo(() => paletteNow.current, [drawnMark]);
  const drawnTheme = useMemo(() => themeNow.current, [drawnMark]);
  // Its state alike (#1502): a change, as a tick's Publish landing, goes in
  // place (`restyle`), so the page isn't drawn afresh and where it was read stays.
  const stateNow = useRef(shownState);
  stateNow.current = shownState;
  const drawnState = useMemo(() => stateNow.current, [drawnMark]);
  const document = useMemo(
    () =>
      opened?.kind === 'page' && shownRead
        ? pageDocument(
            shownRead,
            {
              spaceId: opened.spaceId,
              pageId,
              server,
              title: shown(shownTitle),
              // The version shown's own, as the web's badge: a publication
              // shows its emoji, though the tree lists the draft's.
              emoji: opened.cover.emoji ? shown(opened.cover.emoji) : null,
              cover: {
                ...coverShown(opened.cover, opened.images, opened.attachments),
                // An image beside the icon shows in its place, or the emoji where it isn't loaded.
                symbol: symbolMarkup(
                  opened.cover.icon ? null : (opened.cover.symbol?.name ?? null),
                  (name) => filled(words.symbols.badge, { name: symbolWords(name) }),
                ),
              },
              // Only those it shows: one it couldn't load stays listed.
              coverFiles: coverImages(opened.cover).filter((id) => opened.images.has(id)),
              linked,
              images: opened.images,
              attachments: opened.attachments,
              pages,
              table,
              moved: movedPlaces,
              showProperties,
              state: drawnState,
              palette: drawnPalette,
              theme: drawnTheme,
              words: {
                imageNotLoaded: words.pages.imageNotLoaded,
                properties: words.pages.properties,
                attachments: words.pages.attachments,
                untitled: words.pages.untitled,
                parts: words.reader,
                cover: { badgeEmoji: words.looks.badgeEmoji, badgeImage: words.looks.badgeImage },
                alerts: {
                  note: words.pages.alertNote,
                  tip: words.pages.alertTip,
                  important: words.pages.alertImportant,
                  warning: words.pages.alertWarning,
                  caution: words.pages.alertCaution,
                },
              },
            },
            library.reader,
          )
        : null,
    [
      opened,
      shownRead,
      server,
      shownTitle,
      shownEmoji,
      linked,
      pages,
      table,
      movedPlaces,
      showProperties,
      drawnState,
      words,
      library,
    ],
  );
  // Its diagrams, query tables and references to other pages, put in once worked out.
  const parts = useReaderParts(tools, {
    document,
    read: shownRead,
    spaceId: pageSpace,
    pageId,
    pages,
    table,
    tree: tree.data ?? (tree.isError ? undefined : null),
  });
  const body = useRef<ComponentRef<typeof WebView>>(null);
  // The heading the person is held at: the one a link named, to start (`reader-heading.ts`).
  const aim = useReaderHeading(body, pageId, heading ?? null);
  // Moved meanwhile, or in another space than the link named: the page
  // where it is takes this one's place.
  useEffect(() => {
    if (opened?.kind === 'moved') {
      const held = aim.held();
      // Its own route: another screen may be in front of it now.
      replaceOwn(navigation, route, 'Page', {
        spaceId: opened.spaceId,
        pageId: opened.pageId,
        // The title it opened with, and what the phone trusted as it was read (#1463).
        title: routeTitle,
        trustAt: titleAt,
        emoji,
        ...(view && { view }),
        // At the heading held now: the link's, or one chosen since; none once let go.
        ...(held && { heading: held }),
        // Where it is says it moved, as the web's page does (`useArrivedMoved`).
        moved: true,
      });
    }
  }, [opened, navigation, route, routeTitle, titleAt, emoji, view, aim]);
  const inBrowser = useCallback(
    () => void openInBrowser(pageAddress(server, pageSpace, pageId)).catch(() => {}),
    [openInBrowser, server, pageSpace, pageId],
  );
  // Where the page is, which the header says in place of its title (#1502).
  const place = useMemo(
    () => (tree.data ? placePath(tree.data, pageId, unnamedIn(words)) : []),
    [tree.data, pageId, words],
  );
  useEffect(() => {
    // Not the name of a draft, or a page, the server took away; nor, till
    // it is checked again, of one checked under keys trusted no more (#1348),
    // whose title the tree gave from the same version. Nor where it was.
    const hidden = gone || refusedHere || unchecked;
    navigation.setOptions({
      title: hidden ? '' : shown(shownTitle),
      ...pageHeaderOptions({
        path: hidden ? [] : place,
        words,
        back: navigation.canGoBack() ? () => navigation.goBack() : null,
      }),
    });
  }, [navigation, gone, refusedHere, unchecked, shownTitle, place, words]);
  // A question open when the screen turns to another page (from Search),
  // or the server takes this one away, goes unanswered; so does one open
  // as whom the phone trusts narrows, which names the page by a title
  // checked before (#1463).
  const pageOnScreen = useRef(pageId);
  pageOnScreen.current = pageId;
  // A version this screen's own loads found refused (#1298, #1417): what
  // was asked or opened on the page goes, as with access taken away, and
  // again with each refusal after (`refusals`). Not merely a load that
  // failed, which leaves them, as on main; nor another screen's refusal of
  // the page, as another visit's of its draft.
  const refusedNow = versionRefused;
  useEffect(
    () => cancelAsking(),
    [pageId, taken?.at, refusedNow, refusals, trustNow, cancelAsking],
  );
  // History and Discard changes, in sheets bound to the page and its access
  // as they open: either changing closes them (`usePageSheet`). Access as
  // it changes (`accessNow`), so a reader's History stays as pages load.
  // Whom the phone trusts too: each names the page, or shows its versions,
  // as checked before it narrowed (#1463).
  const sheet = usePageSheet([pageId, accessNow(taken), refusedNow, refusals, trustNow].join(':'));
  // Its comments, against the version shown (#1259), while one does.
  const commentsPage = useMemo(
    () =>
      opened?.kind === 'page'
        ? {
            spaceId: pageSpace,
            pageId,
            view: opened.audience,
            region: opened.version.region,
            version: { revisionId: opened.version.revisionId, audience: opened.audience },
            editor: opened.viewer.role !== 'reader',
            published: opened.heads.publishedHead !== null,
          }
        : null,
    [opened, pageSpace, pageId],
  );
  const comments = useReaderComments({
    tools,
    page: gone || refusedHere ? null : commentsPage,
    read: opened?.kind === 'page' ? opened.read.mark : null,
    live: () => live(tools),
    owner: opened?.kind === 'page' && opened.viewer.role === 'owner',
    commentable:
      opened?.kind === 'page' &&
      (opened.audience === 'published'
        ? opened.heads.publishedHead !== null
        : opened.viewer.role !== 'reader' && !opened.onDevice && !opened.waiting),
    view: body,
    onNewComments: () => navigation.push('Comments'),
    // A comment's wikilinks name the pages the reader's own links do (#1339).
    pages,
    onLink: (to) => {
      if (to.kind === 'outside') {
        void openInBrowser(to.url).catch(() => {});
        return;
      }
      // A heading of this page is gone to, without opening it again, as the reader's own links go.
      if (to.spaceId === pageSpace && to.pageId === pageId) {
        if (to.heading) aim.go(to.heading);
        return;
      }
      navigation.push('Page', {
        spaceId: to.spaceId as SpaceId,
        pageId: to.pageId as PageId,
        title: '',
        emoji: null,
        ...(to.heading && { heading: to.heading }),
      });
    },
  });
  // New comments opens the page with its thread, once: the route lets it go.
  const { openThread } = comments;
  const hasComments = comments.comments !== null;
  useEffect(() => {
    if (!thread || !hasComments) return;
    openThread(thread);
    navigation.setParams({ thread: undefined });
  }, [thread, hasComments, openThread, navigation]);

  /** Let go of a Publish waiting here, or one that stopped, as the person chose. */
  const letGo = (entry: queueOperations.QueuedPublish | null) => {
    if (!entry) return;
    void (async () => {
      await tools.ctx.keptContent?.queue.discard(entry);
    })()
      .catch(() => Alert.alert(words.pagePublish.generic))
      .finally(() => void queries.invalidateQueries({ queryKey: ['page', pageSpace] }));
  };
  // A Publish the person's ticks queued with their draft (`tickedPublishOf`),
  // said as what was ticked waiting to be sent (#1251).
  // The sheet a file of the page opens in, the page as shown now: none while
  // none is, as while what the server took away is shown again.
  const shownFiles = useMemo(
    () =>
      opened?.kind === 'page'
        ? {
            spaceId: opened.spaceId,
            pageId,
            audience: opened.audience,
            files: opened.files,
          }
        : null,
    [opened, pageId],
  );
  const fileSheet = useFileSheet(tools, shownFiles);

  // Drawn afresh after a link loaded itself (`onError`).
  const [drawn, setDrawn] = useState(0);
  const scrollTo = aim.go;
  const headerHeight = useHeaderHeight();
  // Find on page, and the page's contents, from the page's menu.
  const [finding, setFinding] = useState(false);
  const [found, setFound] = useState<Found | null>(null);
  const [contents, setContents] = useState(false);
  // What the find bar holds, shown there and found again when the page is
  // drawn afresh, a version switched to included.
  const [findText, setFindText] = useState('');
  const findTextNow = useRef('');
  findTextNow.current = findText;
  const findIn = (text: string | null) => {
    setFindText(text ?? '');
    findTextNow.current = text ?? '';
    body.current?.injectJavaScript(
      `window.wikistowFind && window.wikistowFind(${JSON.stringify(text)}); true;`,
    );
  };
  // Its plugins (#1270): given once the page's own script is there. Each
  // document loaded says so once, and is counted: what was given one is
  // never taken as given the next, whatever it holds.
  const [loads, setLoads] = useState(0);
  // Plugins are told the language the app shows (#1263).
  const shownLanguage = useShownLanguage();
  const readerShown = useMemo<ReaderShown | null>(
    () =>
      opened?.kind === 'page' && document
        ? {
            page: { spaceId: pageSpace, pageId },
            version: opened.audience,
            revision: opened.version.revisionId,
            // None, not an empty set, for a block that doesn't read, as the SDK says.
            properties: opened.read.box?.kind === 'text' ? null : opened.read.data,
            parts: document.plugins,
            language: shownLanguage,
          }
        : null,
    [opened, document, pageSpace, pageId, shownLanguage],
  );
  // Ticks not saved yet, as the ticks below last said, which the plugins go by.
  const [ticksUnsaved, setTicksUnsaved] = useState(false);
  const {
    heard: pluginHeard,
    given: pluginsIn,
    commands: pluginCommandList,
    runCommand: runPluginCommand,
    panels: pluginPanelList,
    openPanel: openPluginPanel,
  } = useReaderPlugins(tools.plugins, {
    view: body,
    shown: readerShown,
    doc: document && loads > 0 ? loads : null,
    open: (page) =>
      navigation.push('Page', {
        spaceId: page.spaceId as SpaceId,
        pageId: page.pageId as PageId,
        title: '',
        emoji: null,
        ...(page.version && { view: page.version }),
      }),
    // A plugin moved a page to the trash: every screen showing it goes, as
    // after the page's own Delete, wherever the stack is now.
    left: (page) => leavePage(navigation, page.pageId),
    // Only while it is the screen in front, as a command that ends late.
    openView: (view) => {
      if (!navigation.isFocused()) return false;
      navigation.push('PluginView', view);
      return true;
    },
    // As its commands wait, below: the page's places and panels wait too.
    ahead:
      ticksUnsaved ||
      (opened?.kind === 'page' &&
        ((opened.audience === 'draft' && opened.waiting) || opened.ticked !== null)),
  });
  const restyle = () => {
    // The state as it is now, which the page may have been drawn without.
    body.current?.injectJavaScript(stateScript(stateNow.current));
    body.current?.injectJavaScript(
      `(function(s,t){document.documentElement.setAttribute('data-theme',${JSON.stringify(paletteNow.current)});if(s)s.textContent=${JSON.stringify(tokensCss(paletteNow.current))};if(t)t.textContent=${JSON.stringify(colorsNow.current.theme?.css ?? '')};if(window.wikistowRestyle)window.wikistowRestyle();})(document.getElementById(${JSON.stringify(TOKENS_ID)}),document.getElementById(${JSON.stringify(THEME_ID)})); true;`,
    );
  };
  const colorsNow = useRef(colors);
  colorsNow.current = colors;
  const themeCss = colors.theme?.css ?? '';
  useEffect(() => {
    restyle();
    // Only when the palette or theme changes: a page drawn afresh takes it as it is drawn.
  }, [palette, themeCss]);
  // The state's pills, in place as they change.
  const stateKey = JSON.stringify(shownState);
  useEffect(() => {
    body.current?.injectJavaScript(stateScript(stateNow.current));
  }, [stateKey]);
  // Whether the page has a public link, which a tick would end (`readingRights`): null until known.
  const editorOnPublication =
    opened?.kind === 'page' && opened.audience === 'published' && opened.viewer.role !== 'reader';
  const links = useQuery({
    // Kept across loads offline, which can't ask, and asked again with each
    // load online, as a link made or ended elsewhere changes who may tick.
    // The page's actions' and its link sheet's own (`linksKey`), so a link
    // made or ended from the sheet counts here at once.
    queryKey: linksKey(pageSpace),
    queryFn: () => library.links.list(tools.ctx, pageSpace),
    enabled: editorOnPublication && live(tools),
  });
  const refetchLinks = links.refetch;
  const linksWanted = editorOnPublication && live(tools);
  useEffect(() => {
    if (linksWanted) void refetchLinks();
  }, [linksWanted, refetchLinks, query.dataUpdatedAt]);
  const publicLink = links.data ? links.data.some((link) => link.pageId === pageId) : null;
  // Tasks ticked while reading (#1251).
  const ticks = useReadingTicks({
    tools,
    spaceId: pageSpace,
    pageId,
    title: shownTitle,
    shown:
      opened?.kind === 'page' && shownRead
        ? {
            ...opened,
            markdown: opened.source.markdown,
            mark: shownRead.mark,
          }
        : null,
    waiting: publishes.waiting !== null,
    publicLink,
    view: body,
  });
  useEffect(() => setTicksUnsaved(ticks.unsaved), [ticks.unsaved]);
  // The page's state its switch, notes and actions go by (#1298): the
  // version shown's, else what its loads found, unless ticks made here wait
  // to be saved, which a draft that hasn't opened would go ahead of.
  const openedState = opened !== undefined ? stateOf(opened) : ticks.unsaved ? null : standing;
  // Its public link's marker (#1356), for everyone who sees the page, as the web's page shows it.
  const publicPages = usePublicPages(tools, pageSpace, openedState !== null);
  const publisher =
    openedState !== null &&
    openedState.viewer.role !== 'reader' &&
    openedState.viewer.canPublish &&
    openedState.heads.publishedHead !== null;
  const publicMarker = publicPages?.has(pageId)
    ? {
        label: words.pageLinks.marker,
        open: words.publicMarker.open,
        hint: words.publicMarker.hint,
        // Share public link…, as the page's menu opens it: it needs the
        // server, and a version shown, whose name the sheet says.
        onOpen:
          publisher && opened !== undefined
            ? () =>
                live(tools)
                  ? sheet.open('publicLink')
                  : Alert.alert(words.pageLinks.shareLink, words.pagePublish.needsConnection)
            : null,
      }
    : null;
  // An action asks nothing once a version this screen's loads found was
  // refused: one that read the queue first, meanwhile, asks nothing (#1298).
  // Nor once whom the phone trusts narrowed since it began, as the title it
  // names the page by was checked before (#1463): each action takes the
  // question of the screen as it was pressed.
  const standsNow = useRef(false);
  standsNow.current = !refusedNow;
  const askWhileStands = useMemo(
    () =>
      askedUnder(
        () => tools.ctx.trust,
        trustNow,
        (...args: Parameters<typeof askHere>) =>
          standsNow.current ? askHere(...args) : Promise.resolve(false),
      ),
    [askHere, trustNow, tools.ctx],
  );
  // The title actions and sheets go by: none for a page the server took
  // away, and the route's only to an editor while no version shows, as a
  // draft's title the tree gave may not be a reader's to see.
  const actionTitle =
    gone || refusedHere || unchecked
      ? ''
      : opened?.kind === 'page' || openedState?.viewer.role !== 'reader'
        ? shownTitle
        : '';
  const tickedWaits = openedState?.audience === 'published' && tickedPublishOf(publishes);
  // Undo, only where the page's own load found what was ticked waiting
  // (`ticksWaiting`, as Undo reads it again), of the draft the queue holds
  // now, with nothing else of the page's beside it (`ticksQueued`, #1385).
  const undoable = tickedWaits && opened?.kind === 'page' && undoOffered(publishes, opened.ticked);
  // The page as it opened, its version shown or not: the switch, notes and
  // actions stay when the version asked for is a newer app's (`newer`), to go back.
  const notesOf = openedState;
  const notes = useMemo(
    () =>
      notesOf
        ? pageNotes({
            ctx: tools.ctx,
            agentLabelName: library.agentLabelName,
            words,
            viewer: notesOf.viewer,
            heads: notesOf.heads,
            view: notesOf.audience,
            lastPublished: notesOf.lastPublished,
            agentEdit: notesOf.info.agentEdit,
            waiting: notesOf.waiting,
            publishWaiting: publishes.waiting !== null,
            tickedWaiting: tickedWaits,
            publishFailed: publishes.stopped?.failure ?? null,
            moved: moved
              ? { space: (tree.data?.space && openedName(tree.data.space.metadata)) || null }
              : null,
            name: (text) => isolated(shown(text)),
          })
        : null,
    [notesOf, publishes, tickedWaits, tools.ctx, library, words, moved, tree.data],
  );

  const { onMessage } = usePartsIn(body, parts, document?.html ?? null, drawn, {
    read: opened?.kind === 'page' ? opened.read.mark : null,
    ready: () => {
      setLoads((count) => count + 1);
      // One chosen while the page loaded.
      restyle();
      // A page drawn afresh has no highlights: what the find bar holds is found again.
      setFound(null);
      if (findTextNow.current) findIn(findTextNow.current);
      // Nor comments' passages.
      comments.drawn();
      // Then to the heading held, which a match found again doesn't move.
      aim.drawn();
      // Nor its boxes as they are now.
      ticks.ready();
    },
    found: setFound,
    said: (message) => {
      // A link tapped in a page given plugins (`follow`).
      if (message.type === 'link') {
        if (typeof message['href'] === 'string' && pluginsIn())
          follow({ url: message['href'] } as Parameters<typeof follow>[0], true);
        return;
      }
      if (aim.said(message)) return;
      if (!pluginHeard(message)) comments.said(message);
    },
    tick: ticks.tap,
  });
  const actions = usePageActions({
    tools,
    navigation,
    page: { spaceId: pageSpace, pageId },
    opened: openedState,
    // Not the name of a draft, or a page, the server took away.
    title: actionTitle,
    // Shown only as checked under what the phone trusts now (#1479).
    titleAt: trustNow,
    inBrowser,
    live: () => live(tools),
    ask: askWhileStands,
    onScreen: () => pageOnScreen.current,
    openSheet: sheet.open,
    comments: comments.comments,
    pluginCommands: {
      list: pluginCommandList,
      run: runPluginCommand,
      // What shows is ahead of the server: a draft waiting here shown, ticks
      // shown over the publication, or ticks not saved yet. A change waiting
      // that isn't shown, as a draft's under its publication, holds nothing.
      ahead:
        ticks.unsaved ||
        (opened?.kind === 'page' &&
          ((opened.audience === 'draft' && opened.waiting) || opened.ticked !== null)),
    },
    pluginPanels: { list: pluginPanelList, open: openPluginPanel },
  });
  const headings = document?.headings ?? [];
  // None on a draft that waits for what was ticked to be saved first, which
  // shows no page: not its contents nor Find either.
  // While no version shows, only Edit joins what the bar always has (Open
  // in browser), as the web keeps Edit beside its pills (#1298): every other
  // action works on the version on screen, its title and heads.
  const offered =
    opened !== undefined ? actions : actions.filter((each) => each && WITHOUT_VERSION.has(each.id));
  // While ticks are saved first, only the switch, as the pills it replaced
  // stayed then (#1502): every other action waits for the page.
  const pageActions = ticks.savingFirst
    ? offered.filter((each) => each && SWITCH.has(each.id))
    : [
        ...offered,
        // Only with the reader's own script, which goes to a heading and finds.
        !!script &&
          headings.length > 0 && {
            id: 'contents',
            label: words.reader.contents,
            icon: 'list-outline',
            place: 'menu' as const,
            order: ORDER.contents,
            run: () => setContents(true),
          },
        !!script &&
          document !== null && {
            id: 'find',
            label: words.reader.find,
            icon: 'search-outline',
            place: 'menu' as const,
            order: ORDER.find,
            run: () => setFinding(true),
          },
      ];
  /** Where a tap in the page goes: only the page itself loads in the WebView. */
  const follow = (
    request: Parameters<NonNullable<WebViewProps['onShouldStartLoadWithRequest']>>[0],
    /** Tapped in the page itself, as its plugins' script says (`link`). */
    tapped = false,
  ): boolean => {
    const { url } = request;
    // A plugin's frame loading its own document (#1270); nothing else of a
    // frame's goes anywhere. iOS says which frame asks; Android doesn't.
    if (request.isTopFrame === false) return url === 'about:srcdoc' || url === 'about:blank';
    if (url === 'about:blank' || url.startsWith('about:blank#') || url.startsWith('data:')) {
      return true;
    }
    // A page given plugins takes its own links' taps as messages, which only
    // its own script can send: Android hands a frame's navigations here as
    // the page's, and a plugin mustn't follow the page's links.
    if (pluginsIn() && !tapped) return false;
    // A note under the title says its hint (#1502), as its pill did.
    const note = noteLink(url, shownState);
    if (note?.kind === 'note' && note.hint !== null) {
      Alert.alert(note.label, note.hint);
      return false;
    }
    // A tag's search, a code block's Copy (`reader-links.ts`).
    if (
      followReaderLink(url, {
        tools,
        view: body,
        codes: document?.codes ?? [],
        file: fileSheet.open,
        search: (query) =>
          navigation.getParent()?.navigate('Search', { query, asked: Date.now() } as never),
      })
    ) {
      return false;
    }
    const link = pageLink(url);
    if (link) {
      let heading = link.heading ?? '';
      try {
        heading = decodeURIComponent(heading);
      } catch {
        // As written.
      }
      // A link to a heading of this page goes there, without opening it again.
      if (link.spaceId === pageSpace && link.pageId === pageId && heading) {
        scrollTo(heading);
        return false;
      }
      navigation.push('Page', {
        spaceId: link.spaceId as SpaceId,
        pageId: link.pageId as PageId,
        title: '',
        emoji: null,
        ...(link.draft && { view: 'draft' as const }),
        // Opened at the heading it names, as the web opens it.
        ...(heading && { heading }),
      });
      return false;
    }
    const away = document ? outsideLink(url, document.outside) : null;
    if (away) void openInBrowser(away).catch(() => {});
    return false;
  };

  // While what the server allows opens; then its failure, if it fails, with
  // Try again. Moved, while the page where it is takes this one's place.
  // While what the server allows opens, the bar stays, Open in browser with it.
  const reopening = (gone && query.isFetching) || query.data?.kind === 'moved';
  return (
    // The keyboard Find on page brings shrinks the page, so no match hides behind it.
    <KeyboardAvoidingView
      style={styles.grow}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={headerHeight}
    >
      {reopening ? (
        <Loading />
      ) : (
        <>
          {notes && (
            <PageNotices
              notes={notes}
              when={(iso) => whenOf(new Date(iso))}
              cancel={tickedWaits ? words.reading.undo : words.pagePublish.cancel}
              // None while the draft waits for ticks to be saved first, as the
              // web's page shows none: a flush under way may queue it again.
              // On the publication, a Publish ticks queued has Undo, which
              // takes back their draft with it, as the web's (#1385): only
              // where the queue holds them as Undo reads them (`ticksQueued`),
              // with nothing else of the page's beside them, else none, as
              // before; not while either is being sent, which may have
              // landed already, nor during an Undo, until the page shows
              // what it left.
              onCancelPublish={
                ticks.savingFirst
                  ? null
                  : tickedWaits
                    ? !undoable ||
                      ticks.undoing ||
                      publishes.waiting?.sending ||
                      publishes.change?.sending
                      ? null
                      : ticks.undo
                    : publishes.waiting
                      ? () => letGo(publishes.waiting)
                      : null
              }
              discard={words.edit.discard}
              publicLink={publicMarker}
              onDiscardFailed={
                publishes.stopped && !ticks.savingFirst ? () => letGo(publishes.stopped) : null
              }
            />
          )}
          {/* The reader draws the state under the title; while no version
              shows, opening, failed or a newer app's, it is said here,
              as the pills were (#1502). */}
          {(opened?.kind !== 'page' || ticks.savingFirst) && (
            <>
              {/* Its title, as the header said it before (#1502), where
                  no version draws it: opening, failed, or waiting for
                  ticks. What opened as nothing to read, or a newer app's,
                  draws its own below. Two lines at most, as the header
                  held it, so what is below stays in reach. */}
              {(opened === undefined || ticks.savingFirst) && actionTitle !== '' && (
                <Text
                  testID="page-title-above"
                  numberOfLines={2}
                  style={[styles.pageTitle, styles.titleAbove]}
                >
                  {shown(actionTitle)}
                </Text>
              )}
              {openedState && <StatePills pills={statePills(words, openedState)} padded />}
            </>
          )}
          <Loaded query={query} hidden={gone} unchecked={unchecked}>
            {(page) => (
              <View style={styles.grow}>
                <OfflineNote />
                {ticks.notices.length > 0 && (
                  <View testID="reading-notices" accessibilityLiveRegion="polite">
                    {ticks.notices.map((notice) => (
                      <Text key={notice} style={styles.onDevice}>
                        {notice}
                      </Text>
                    ))}
                  </View>
                )}
                {page.kind === 'page' && page.onDevice && (
                  <Text testID="page-on-device" style={styles.onDevice}>
                    {words.edit.notSentYet}
                  </Text>
                )}
                {finding && !ticks.savingFirst && page.kind === 'page' && (
                  <FindBar
                    found={found}
                    text={findText}
                    find={(text) => {
                      // Find takes the person to what it finds, not the heading.
                      aim.left();
                      findIn(text);
                    }}
                    step={(by) =>
                      body.current?.injectJavaScript(
                        `window.wikistowFindStep && window.wikistowFindStep(${by}); true;`,
                      )
                    }
                    close={() => {
                      findIn(null);
                      setFinding(false);
                      setFound(null);
                    }}
                    words={words}
                  />
                )}
                {ticks.savingFirst ? (
                  <Text testID="ticks-saving-first" style={styles.hint}>
                    {words.reading.savingFirst}
                  </Text>
                ) : page.kind === 'page' && document !== null && script === null ? (
                  <Loading />
                ) : page.kind === 'page' && document !== null && script !== null ? (
                  <WebView
                    key={drawn}
                    ref={body}
                    testID="page-body"
                    style={styles.reader}
                    source={{ html: document.html }}
                    // Every address goes through `follow`: the WebView opens one
                    // outside this list itself, before asking.
                    originWhitelist={['*']}
                    // Only for the reader's own script, which the app gives it: the
                    // page's policy lets nothing in it run.
                    javaScriptEnabled
                    injectedJavaScript={script}
                    // The palette as it is now, as when the reader's own script
                    // couldn't load and the page never says it is ready.
                    onLoadEnd={restyle}
                    onMessage={onMessage}
                    onShouldStartLoadWithRequest={follow}
                    // Android lets a link load itself when the app is slow to say
                    // where it goes (250 ms): it fails, for want of a scheme the
                    // WebView knows, and the page is drawn again, `follow` still
                    // opening what it named.
                    onError={({ nativeEvent }) => {
                      if (ownLink(nativeEvent.url)) setDrawn((count) => count + 1);
                    }}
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
                {/* Its comments' sheet, and Comment over a passage selected in it. */}
                {page.kind === 'page' && comments.shown}
              </View>
            )}
          </Loaded>
        </>
      )}
      {/* Under every state of the page, failed too: Open in browser always works. */}
      <PageBar
        actions={pageActions}
        words={words}
        // The page, its access, the publication shown and who could read it:
        // a menu choice made on one of these is dropped if it changes.
        scope={[
          pageId,
          taken?.at ?? 0,
          openedState?.heads.publishedHead ?? '',
          openedState?.info.permissionVersion ?? '',
        ].join(':')}
      />
      <PageSheets
        sheet={sheet}
        tools={tools}
        navigation={navigation}
        page={{ spaceId: pageSpace, pageId }}
        opened={openedState}
        live={() => live(tools)}
        when={(iso) => whenOf(new Date(iso))}
        // Not the name of a draft, or a page, the server took away.
        title={actionTitle}
      />
      {asking}
      {fileSheet.sheet}
      <ContentsSheet
        headings={headings}
        open={contents}
        close={() => setContents(false)}
        go={scrollTo}
        words={words}
      />
    </KeyboardAvoidingView>
  );
}

/**
 * Pull down to load again. What the scroll view gives it is passed on: on
 * Android the scroll view puts itself inside its refresh control, as the
 * control's child, and a control that dropped it would show no list at all.
 */
export function Refresh({
  refreshing,
  refresh,
  ...given
}: { refreshing: boolean; refresh: () => void } & Omit<
  RefreshControlProps,
  'refreshing' | 'onRefresh'
>) {
  const colors = useColors();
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

function PlaceItem({
  row,
  onPress,
  onLongPress,
  actionsLabel,
}: {
  row: PlaceRow;
  onPress: () => void;
  /** A space's Move up and Move down (#1243), also a screen reader's action on the row. */
  onLongPress?: () => void;
  actionsLabel?: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  return (
    <Pressable
      testID={`place-${row.key}`}
      accessibilityRole="button"
      accessibilityLabel={row.detail ? `${isolated(row.name)}, ${row.detail}` : row.name}
      // As the tree's rows: on iOS the press stays the press, and only the sheet is added.
      {...(onLongPress && {
        accessibilityActions:
          Platform.OS === 'ios'
            ? [{ name: 'longpress', label: actionsLabel }]
            : [{ name: 'activate' }, { name: 'longpress', label: actionsLabel }],
        onAccessibilityAction: ({ nativeEvent }: { nativeEvent: { actionName: string } }) =>
          nativeEvent.actionName === 'longpress' ? onLongPress() : onPress(),
        onLongPress,
      })}
      onPress={onPress}
      style={({ pressed }) => [styles.place, pressed && styles.pressed]}
    >
      <View style={styles.tile}>
        <Picture
          image={row.image}
          symbol={row.symbol}
          size={24}
          emoji={
            <Text style={styles.tileText} numberOfLines={1}>
              {row.badge}
            </Text>
          }
        />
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

function NodeItem({
  row,
  spaceId,
  marks,
  last,
  onPress,
  onLongPress,
  actionsLabel,
  publicLink = false,
  publicLabel = '',
}: {
  row: TreeRow;
  /** The space it is in, whose tree a page's image icon is read for (#1440). */
  spaceId: SpaceId;
  /** What its marks say (#1245). */
  marks: Words['treeExtras'];
  /** A page with a public link, which a globe marks (#1356), and what the globe says. */
  publicLink?: boolean;
  publicLabel?: string;
  last: boolean;
  onPress: () => void;
  /** Its sheet of actions (#1241), also a screen reader's action on the row. */
  onLongPress: () => void;
  actionsLabel: string;
}) {
  const colors = useColors();
  const styles = useStyles();
  // A page's own image, as the web's sidebar draws it (#1440).
  const pageImage = usePageIcon(
    useTools(),
    spaceId,
    row.kind === 'page' ? row.id : null,
    row.kind === 'page' ? row.icon : null,
  );
  return (
    <Pressable
      testID={`${row.kind}-${row.id}`}
      accessibilityRole="button"
      accessibilityLabel={[
        row.name,
        ...(publicLink ? [publicLabel] : []),
        ...(row.onDevice ? [marks.onDevice] : []),
        ...(row.unpublished ? [marks.unpublished] : []),
      ].join(', ')}
      // iOS reads an unlabelled `activate` out as an English action of its own:
      // there the row's press stays the press, and only the sheet is added.
      accessibilityActions={
        Platform.OS === 'ios'
          ? [{ name: 'longpress', label: actionsLabel }]
          : [{ name: 'activate' }, { name: 'longpress', label: actionsLabel }]
      }
      onAccessibilityAction={({ nativeEvent }) =>
        nativeEvent.actionName === 'longpress' ? onLongPress() : onPress()
      }
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.node,
        // Under a folder shown open around a match, as the web's tree indents it.
        // Only so far, so a page deep down still has room for its name.
        row.level > 0 && {
          paddingStart: space.medium + Math.min(row.level, MOST_INDENTS) * INDENT,
        },
        !last && styles.divided,
        pressed && styles.pressed,
      ]}
    >
      <View
        style={[
          styles.icon,
          row.kind === 'folder' && [
            styles.folderTile,
            { backgroundColor: colors.folder[row.tint] },
          ],
        ]}
      >
        {/* A page's image in a badge of the emoji's size; a folder's fills its tile. */}
        <View
          style={
            row.kind === 'folder'
              ? styles.tileFill
              : pageImage !== null
                ? styles.pageImage
                : undefined
          }
        >
          <Picture
            image={row.kind === 'folder' ? row.image : pageImage}
            symbol={row.symbol}
            size={22}
            emoji={
              row.emoji ? (
                <Text style={styles.emoji}>{row.emoji}</Text>
              ) : (
                <Ionicons name="document-text-outline" size={20} color={colors.muted} />
              )
            }
          />
        </View>
      </View>
      <Text style={[styles.name, styles.grow]} numberOfLines={2}>
        {row.name}
      </Text>
      {publicLink && <PublicMarker id={row.id} label={publicLabel} />}
      {/* Saved on this phone, not sent yet, as the web's `OnDeviceMarker`. */}
      {row.onDevice && (
        <Ionicons
          testID={`on-device-${row.id}`}
          name="cloud-upload-outline"
          size={16}
          color={colors.muted}
        />
      )}
      {row.unpublished && <View testID={`unpublished-${row.id}`} style={styles.draftDot} />}
      {row.kind === 'folder' && <Ionicons name="chevron-forward" size={18} color={colors.muted} />}
    </Pressable>
  );
}

/** How far each level under a folder shown open is indented, as the web's tree indents. */
const INDENT = 20;
/** The most levels indented: deeper ones line up with the last. */
const MOST_INDENTS = 4;

const useStyles = themed((colors) => ({
  headerButtons: { flexDirection: 'row', alignItems: 'center', gap: space.medium },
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
    overflow: 'hidden',
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tileText: { fontSize: 20, fontWeight: '700', color: colors.foreground },
  // A folder's tile, its emoji or image on its tint, as the web's tree draws one.
  folderTile: {
    height: 32,
    width: 32,
    borderRadius: 8,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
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
  filter: {
    paddingHorizontal: space.medium,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
    fontSize: 16,
    color: colors.foreground,
  },
  // The web's tree marker for unpublished changes (`--draft-dot`).
  draftDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.draftDot },
  icon: { width: 32, alignItems: 'center' },
  pageImage: { width: 24, height: 24, borderRadius: 4, overflow: 'hidden' },
  tileFill: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  emoji: { fontSize: 20 },
  pressed: { backgroundColor: colors.background },
  grow: { flex: 1 },
  name: { fontSize: 16, fontWeight: '600', color: colors.foreground },
  detail: { fontSize: 13, color: colors.muted },
  empty: { fontSize: 15, color: colors.muted, textAlign: 'center', padding: space.large },
  page: { padding: space.edge, gap: space.medium },
  reader: { flex: 1, backgroundColor: colors.background },
  pageTitle: { fontSize: 26, fontWeight: '800', color: colors.foreground },
  titleAbove: { paddingHorizontal: space.medium, paddingTop: space.medium },
  hint: { fontSize: 15, lineHeight: 21, color: colors.muted },
  onDevice: {
    paddingHorizontal: space.edge,
    paddingVertical: space.small,
    fontSize: 13,
    color: colors.muted,
  },
}));
