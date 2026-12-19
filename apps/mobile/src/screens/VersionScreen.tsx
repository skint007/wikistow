import { CommonActions } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AttachmentRef, ShownCover } from '@wikistow/client';
import type { PageId, RevisionId, SpaceId } from '@wikistow/contracts';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
} from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewProps } from 'react-native-webview';
import { coverShown } from '../cover';
import { shownImages } from '../page-images';
import { filled } from '../words';
import { doneOn, onRunning, runningChanges, runningOn, startOn } from '../page-running';
import { pageAddress, shown } from '../pages';
import {
  linkedPages,
  outsideLink,
  ownLink,
  pageDocument,
  pageLink,
  readPage,
  type Listed,
  type ReadPage,
} from '../reader';
import { restoreMessage, restoreVersion } from '../restoring';
import { space, themed, useColors } from '../theme';
import { openVersion, versionGone, type VersionShown } from '../version';
import { onWithdrawn, takenAway, withdrawnCount } from '../withdrawals';
import { useFileSheet } from './FileSheet';
import {
  live,
  Loaded,
  refusal,
  treeOptions,
  type PageInfoOf,
  type PagesParams,
  type PagesTools,
} from './PagesTab';
import { Problem } from './parts';
import { followReaderLink } from './reader-links';
import { usePartsIn, useReaderParts, useReaderScript } from './reader-parts';
import { useReaderHeading } from './reader-heading';
import { SmallButton, useMounted } from './sheet-parts';
import { useShowProperties } from './ShowPropertiesCard';

/** A version as the screen draws it: read for the reader, with its images. */
type VersionBody = {
  title: string;
  read: ReadPage;
  cover: ShownCover;
  images: Map<string, string>;
  attachments: Listed[];
  files: AttachmentRef[];
  extensions: Record<string, unknown>;
};

/** The published version `revisionId`, read for the reader; null where a newer app saved it. */
async function versionBody(
  { ctx, library }: PagesTools,
  ref: { spaceId: SpaceId; pageId: PageId },
  revisionId: RevisionId,
  signal: AbortSignal,
): Promise<VersionBody | null> {
  const revision = await library.openRevisionOf(ctx, ref, 'published', revisionId);
  if (revision.opened.kind !== 'current') return null;
  const { payload } = revision.opened;
  const attachments = payload.attachments.map(({ id, name, mediaType }) => ({
    id,
    name,
    mediaType,
  }));
  const read = readPage(payload.markdown, attachments, library.reader);
  const cover = library.reader.coverOf(payload);
  const images = await shownImages({
    attachments: payload.attachments,
    shown: read.images,
    cover,
    read: (attachment) => library.readAttachment(ctx, ref, 'published', attachment),
    signal,
  });
  return {
    title: payload.title,
    read,
    cover,
    images,
    attachments,
    files: payload.attachments,
    extensions: payload.extensions,
  };
}

/**
 * One older version of a page, as History's **View** opens it (#1336), the
 * web's `?rev=`: read-only, on a screen of its own pushed over the page, so
 * the page's own state never names it. It opens online only, once the
 * server's History lists it for this person, and shows exactly that
 * version or why it can't (`openVersion`). Back returns to the page;
 * **Latest version** goes back to it on what readers see; an editor can
 * **Restore as draft** here, as from History.
 */
export function VersionScreen({
  route,
  navigation,
  tools,
  pageInfo,
}: NativeStackScreenProps<PagesParams, 'Version'> & { tools: PagesTools; pageInfo: PageInfoOf }) {
  const styles = useStyles();
  const { palette } = useColors();
  const { ctx, library, words, server, openInBrowser } = tools;
  const said = words.pageHistory;
  const { spaceId, pageId, revisionId } = route.params;
  // Its own for each opening: never another screen's, maybe with other access.
  const queryKey = ['page', spaceId, pageId, 'version', revisionId, route.key];
  // What the server took away since the version was asked for hides it.
  useSyncExternalStore(onWithdrawn, withdrawnCount);
  useSyncExternalStore(tools.connection.subscribe, () => live(tools));
  const taken = takenAway(ctx, pageId);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal, client }) => {
      // What it shows now, the server's last word on it: a load that merely
      // failed since changes nothing. Read afresh once anything was taken away.
      const shown = client.getQueryData<VersionShown<VersionBody>>(queryKey);
      const before =
        shown?.kind === 'version' && versionGone(takenAway(ctx, pageId), shown) ? undefined : shown;
      return openVersion(
        { spaceId, revisionId },
        {
          live: () => live(tools),
          info: () => pageInfo(tools, spaceId, pageId, signal),
          history: () => library.loadHistory(ctx, { spaceId, pageId }),
          body: () => versionBody(tools, { spaceId, pageId }, revisionId, signal),
          offline: () => new library.NotKept(),
          refused: refusal,
        },
        before,
      );
    },
    gcTime: 0,
    retry: false,
  });
  const version = query.data?.kind === 'version' ? query.data : undefined;
  const gone = versionGone(taken, version);
  // Asked again once, before it shows again; a refusal then stays, with Try again.
  const { refetch } = query;
  useEffect(() => {
    if (gone) void refetch();
  }, [gone, refetch]);
  const opened = gone ? undefined : version;
  // Its number as the server's History lists it now, which a change of role renumbers.
  const seq = opened?.seq;
  useEffect(() => {
    if (seq !== undefined)
      navigation.setOptions({ title: filled(said.version, { n: String(seq) }) });
  }, [navigation, seq, said]);
  const body = opened?.body ?? null;

  const tree = useQuery(treeOptions(tools, spaceId));
  const pages = useMemo(
    () => (tree.data ? library.reader.linkablePages(tree.data) : null),
    [tree.data, library],
  );
  const table = useMemo(
    () => (body ? library.reader.linkTableOf({ extensions: body.extensions as never }) : new Map()),
    [body, library],
  );
  const linked = useMemo(
    () =>
      body
        ? linkedPages(
            body.read,
            { tree: tree.data ?? null, selfId: pageId, extensions: body.extensions },
            library.reader,
          )
        : [],
    [body, tree.data, pageId, library],
  );
  const script = useReaderScript();
  const showProperties = useShowProperties();
  const document = useMemo(
    () =>
      body
        ? pageDocument(
            body.read,
            {
              spaceId,
              pageId,
              server,
              title: shown(body.title.trim() || words.pages.untitled),
              emoji: body.cover.emoji ? shown(body.cover.emoji) : null,
              cover: coverShown(body.cover, body.images, body.attachments),
              linked,
              images: body.images,
              attachments: body.attachments,
              pages,
              table,
              showProperties,
              palette,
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
    [body, spaceId, pageId, server, words, linked, pages, table, showProperties, palette, library],
  );
  const parts = useReaderParts(tools, {
    document,
    read: body?.read ?? null,
    spaceId,
    pageId,
    pages,
    table,
    tree: tree.data ?? (tree.isError ? undefined : null),
  });
  const view = useRef<ComponentRef<typeof WebView>>(null);
  const aim = useReaderHeading(view, `${pageId}:${revisionId}`, null);
  const [drawn, setDrawn] = useState(0);
  const { onMessage } = usePartsIn(view, parts, document?.html ?? null, drawn, {
    read: body?.read.mark ?? null,
    ready: () => aim.drawn(),
    said: (message) => void aim.said(message),
  });
  const fileSheet = useFileSheet(
    tools,
    body ? { spaceId, pageId, audience: 'published', files: body.files } : null,
  );

  /** Back to the page under this screen, on `view`; the page afresh where that isn't it. */
  const toPage = (pageView: 'draft' | 'published') => {
    const state = navigation.getState();
    const below = state.routes[state.index - 1];
    if (below?.name === 'Page' && (below.params as PagesParams['Page']).pageId === pageId) {
      navigation.dispatch({ ...CommonActions.setParams({ view: pageView }), source: below.key });
      navigation.goBack();
    } else {
      navigation.replace('Page', { spaceId, pageId, title: '', emoji: null, view: pageView });
    }
  };

  // Restore as draft, as History's, holding the page's one-action guard.
  const queries = useQueryClient();
  const mounted = useMounted();
  // Each time the screen leaves the front, as for a page opened from it or
  // another tab: a restore started before then sends nothing more.
  const left = useRef(0);
  useEffect(() => navigation.addListener('blur', () => void (left.current += 1)), [navigation]);
  useSyncExternalStore(onRunning, runningChanges);
  const running = runningOn(ctx, pageId);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restore = () => {
    if (!startOn(ctx, pageId, 'restore')) return;
    // Stopped, nothing more sent, once the screen goes or access changes.
    const since = takenAway(ctx, pageId)?.at;
    const away = left.current;
    setRestoring(true);
    setError(null);
    void restoreVersion(
      ctx,
      library.restoring,
      { spaceId, pageId },
      revisionId,
      {
        connection: tools.connection,
        live: () => live(tools),
        waiting: async () => ((await ctx.keptContent?.queue.waitingNow(pageId)) ?? []).length > 0,
        stillOpen: () => {
          if (!mounted.current || left.current !== away || takenAway(ctx, pageId)?.at !== since)
            throw new library.restoring.RestoreStopped('Version closed');
        },
      },
      words,
    )
      .then(() => {
        // The draft restored shows, as the web's does: only from this
        // screen in front, never over a page opened from it meanwhile.
        if (mounted.current && left.current === away) toPage('draft');
      })
      .catch((caught: unknown) => {
        if (mounted.current) setError(restoreMessage(words, library.restoring, caught));
      })
      .finally(() => {
        doneOn(ctx, pageId);
        void queries.invalidateQueries({ queryKey: ['page', spaceId] });
        void queries.invalidateQueries({ queryKey: ['tree', spaceId] });
        void queries.invalidateQueries({ queryKey: ['history', spaceId, pageId] });
        if (mounted.current) setRestoring(false);
      });
  };

  /** Where a tap in the version goes: only the version itself loads in the WebView. */
  const follow: NonNullable<WebViewProps['onShouldStartLoadWithRequest']> = ({ url }) => {
    if (url === 'about:blank' || url.startsWith('about:blank#') || url.startsWith('data:')) {
      return true;
    }
    if (
      followReaderLink(url, {
        tools,
        view,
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
      // A heading of this version: there, without leaving it.
      if (link.spaceId === spaceId && link.pageId === pageId && heading) {
        aim.go(heading);
        return false;
      }
      navigation.push('Page', {
        spaceId: link.spaceId as SpaceId,
        pageId: link.pageId as PageId,
        title: '',
        emoji: null,
        ...(link.draft && { view: 'draft' as const }),
        ...(heading && { heading }),
      });
      return false;
    }
    const away = document ? outsideLink(url, document.outside) : null;
    if (away) void openInBrowser(away).catch(() => {});
    return false;
  };

  const inBrowser = () =>
    void openInBrowser(
      `${pageAddress(server, spaceId, pageId)}?rev=${encodeURIComponent(revisionId)}`,
    ).catch(() => {});

  if (gone && query.isFetching) {
    return (
      <View style={styles.middle}>
        <ActivityIndicator accessibilityLabel={words.pages.loading} />
      </View>
    );
  }
  return (
    <View style={styles.grow}>
      <Loaded query={query} hidden={gone}>
        {(shownVersion) =>
          shownVersion.kind === 'refused' ? (
            // The server's word that it isn't this person's to read now.
            <View style={styles.page} testID="version-refused">
              <Problem>{words.pages.failed}</Problem>
              <SmallButton
                testID="version-retry"
                label={words.account.retry}
                onPress={() => void refetch()}
              />
            </View>
          ) : (
            <View style={styles.grow}>
              <View style={styles.top}>
                <View style={styles.pills} testID="version-pills">
                  <View style={[styles.pill, styles.current]} accessible>
                    <Text style={styles.currentLabel}>{said.olderVersion}</Text>
                  </View>
                  {shownVersion.actions.latest && (
                    <Pressable
                      testID="version-latest"
                      accessibilityRole="button"
                      onPress={() => toPage('published')}
                      style={({ pressed }) => [styles.pill, pressed && styles.pressed]}
                    >
                      <Text style={styles.pillLabel}>{said.latestVersion} ›</Text>
                    </Pressable>
                  )}
                </View>
                {shownVersion.actions.restore && (
                  <View style={styles.row}>
                    <SmallButton
                      testID="version-restore"
                      label={restoring ? said.restoring : said.restore}
                      // Another action on the page runs: not now.
                      disabled={restoring || running !== null}
                      onPress={restore}
                    />
                  </View>
                )}
                {error && <Problem>{error}</Problem>}
              </View>
              {shownVersion.body === null ? (
                <View style={styles.page}>
                  <Text style={styles.hint}>{words.pages.newerFormat}</Text>
                  <SmallButton
                    testID="version-open-browser"
                    label={words.unlock.openBrowser}
                    onPress={inBrowser}
                  />
                </View>
              ) : document !== null && script !== null ? (
                <WebView
                  key={drawn}
                  ref={view}
                  testID="version-body"
                  style={styles.reader}
                  source={{ html: document.html }}
                  originWhitelist={['*']}
                  // Only for the reader's own script: the page's policy lets nothing in it run.
                  javaScriptEnabled
                  injectedJavaScript={script}
                  onMessage={onMessage}
                  onShouldStartLoadWithRequest={follow}
                  // As the page's: a link Android let load itself draws the version again.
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
                <View style={styles.middle}>
                  <ActivityIndicator accessibilityLabel={words.pages.loading} />
                </View>
              )}
            </View>
          )
        }
      </Loaded>
      {fileSheet.sheet}
    </View>
  );
}

const useStyles = themed((colors) => ({
  grow: { flex: 1 },
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  top: { paddingHorizontal: space.medium, paddingVertical: space.small, gap: space.small },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  pill: {
    minHeight: 32,
    justifyContent: 'center',
    borderRadius: 16,
    paddingHorizontal: 12,
    backgroundColor: colors.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  current: { backgroundColor: colors.foreground, borderColor: colors.foreground },
  currentLabel: { fontSize: 14, color: colors.background, fontWeight: '600' },
  pillLabel: { fontSize: 14, color: colors.muted },
  pressed: { opacity: 0.7 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: space.small },
  reader: { flex: 1, backgroundColor: colors.background },
  page: { padding: space.medium, gap: space.small },
  hint: { fontSize: 15, color: colors.muted },
}));
